// "Converter": PDF → ePub, Word (.docx) or images. Everything runs on the device.
//
// For ePub and Word the PDF is read with pdf.js and its structure is rebuilt:
// lines → paragraphs (by spacing, indentation and sentence ends), larger type →
// headings, embedded pictures kept in place. Pages with no real text (scans) are
// kept as page images. Layouts with several columns or tables are not rebuilt.

import { loadPdfJs, openPdf, renderPdfPage } from './pdftools.js';
import { makeZip } from './zip.js';
import { startOcr } from './ocr.js';

const IMG_MAX = 1600;        // longest side of pictures inside ePub/Word
const PAGE_IMG_MAX = 1800;   // longest side of whole-page images (scans)
const MIN_PAGE_CHARS = 25;   // fewer characters than this = treat page as an image
const OCR_MAX = 2480;        // longest side for text recognition (~210 dpi on A4)

const esc = (s) => String(s)
  .replace(/[\u0000-\u0008\u000B\u000C\u000E-\u001F]/g, '')
  .replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;');

const baseName = (name) => (name || 'documento').replace(/\.pdf$/i, '');

function canvasBytes(canvas, type = 'image/jpeg', quality = 0.86) {
  return new Promise((resolve, reject) => canvas.toBlob(async (b) => {
    if (!b) return reject(new Error('Falha a gerar imagem'));
    resolve(new Uint8Array(await b.arrayBuffer()));
  }, type, quality));
}

const median = (arr) => {
  if (!arr.length) return 0;
  const s = [...arr].sort((a, b) => a - b);
  return s[Math.floor(s.length / 2)];
};
const percentile = (arr, p) => {
  if (!arr.length) return 0;
  const s = [...arr].sort((a, b) => a - b);
  return s[Math.min(s.length - 1, Math.max(0, Math.round((s.length - 1) * p)))];
};

// ---------------- reading the PDF ----------------

function shrink(canvas, max) {
  const s = max / Math.max(canvas.width, canvas.height);
  if (s >= 1) return canvas;
  const c = document.createElement('canvas');
  c.width = Math.round(canvas.width * s);
  c.height = Math.round(canvas.height * s);
  c.getContext('2d').drawImage(canvas, 0, 0, c.width, c.height);
  canvas.width = canvas.height = 0;
  return c;
}

// OCR lines (pixels, y down) → the same line records as PDF text (points, y up).
// A line box is taller than the type (ascenders + descenders): ×0.8 approximates the size.
function ocrToLines(raw, canvas, pg) {
  const s = pg.ptW / canvas.width;
  const lines = raw
    .filter((l) => l.conf >= 45 && /[A-Za-zÀ-ÿ0-9]{2}/.test(l.text))
    .map((l) => {
      const size = (l.y1 - l.y0) * s * 0.8;
      const y = pg.bottom + (canvas.height - l.y1) * s + size * 0.2;
      // list bullets are often read as *, +, » or e
      const text = l.text.replace(/^[*+»«·•°eo]\s+(?=\S)/, (m) => (/^[eo]\s/.test(m) && !/^[eo]\s+[A-ZÀ-Ý]/.test(l.text) ? m : '• '));
      return { y, top: y + size, size, x0: l.x0 * s, x1: l.x1 * s, text };
    })
    .sort((a, b) => b.y - a.y);
  // box heights wobble from line to line: lines close to the usual size are body text
  const med = median(lines.map((l) => l.size));
  for (const l of lines) if (Math.abs(l.size - med) < med * 0.15) { l.size = med; l.top = l.y + med; }
  return lines;
}

// [a b c d e f] matrices, canvas order
const mul = (m, n) => [
  m[0] * n[0] + m[2] * n[1], m[1] * n[0] + m[3] * n[1],
  m[0] * n[2] + m[2] * n[3], m[1] * n[2] + m[3] * n[3],
  m[0] * n[4] + m[2] * n[5] + m[4], m[1] * n[4] + m[3] * n[5] + m[5],
];

function objGet(page, id) {
  const pool = id.startsWith('g_') ? page.commonObjs : page.objs;
  return new Promise((resolve) => {
    const t = setTimeout(() => resolve(null), 4000);
    try { pool.get(id, (o) => { clearTimeout(t); resolve(o); }); } catch (_) { clearTimeout(t); resolve(null); }
  });
}

// pdf.js image object → canvas (white background, scaled down)
function imageToCanvas(img) {
  if (!img || !img.width || !img.height) return null;
  const s = Math.min(1, IMG_MAX / Math.max(img.width, img.height));
  const c = document.createElement('canvas');
  c.width = Math.max(1, Math.round(img.width * s));
  c.height = Math.max(1, Math.round(img.height * s));
  const ctx = c.getContext('2d');
  ctx.fillStyle = '#fff';
  ctx.fillRect(0, 0, c.width, c.height);
  if (img.bitmap) {
    ctx.drawImage(img.bitmap, 0, 0, c.width, c.height);
    return c;
  }
  if (!img.data) return null;
  const full = document.createElement('canvas');
  full.width = img.width; full.height = img.height;
  const id = full.getContext('2d').createImageData(img.width, img.height);
  const src = img.data, dst = id.data, n = img.width * img.height;
  if (img.kind === 3) dst.set(src.subarray(0, n * 4));
  else if (img.kind === 2) for (let i = 0, j = 0; i < n; i++, j += 3) { dst[i * 4] = src[j]; dst[i * 4 + 1] = src[j + 1]; dst[i * 4 + 2] = src[j + 2]; dst[i * 4 + 3] = 255; }
  else if (img.kind === 1) { // 1 bit per pixel, rows padded to bytes
    const rowBytes = (img.width + 7) >> 3;
    for (let y = 0; y < img.height; y++) for (let x = 0; x < img.width; x++) {
      const v = (src[y * rowBytes + (x >> 3)] >> (7 - (x & 7))) & 1 ? 255 : 0;
      const i = (y * img.width + x) * 4;
      dst[i] = dst[i + 1] = dst[i + 2] = v; dst[i + 3] = 255;
    }
  } else return null;
  full.getContext('2d').putImageData(id, 0, 0);
  ctx.drawImage(full, 0, 0, c.width, c.height);
  return c;
}

// Pictures drawn on a page, with their position (PDF points, y up).
async function pageImages(pdfjs, page) {
  const OPS = pdfjs.OPS;
  const ops = await page.getOperatorList();
  const out = [];
  let ctm = [1, 0, 0, 1, 0, 0];
  const stack = [];
  for (let i = 0; i < ops.fnArray.length; i++) {
    const fn = ops.fnArray[i], args = ops.argsArray[i];
    if (fn === OPS.save) stack.push(ctm);
    else if (fn === OPS.restore) ctm = stack.pop() || [1, 0, 0, 1, 0, 0];
    else if (fn === OPS.transform) ctm = mul(ctm, args);
    else if (fn === OPS.paintFormXObjectBegin) { stack.push(ctm); if (args[0]) ctm = mul(ctm, args[0]); }
    else if (fn === OPS.paintFormXObjectEnd) ctm = stack.pop() || [1, 0, 0, 1, 0, 0];
    else if (fn === OPS.paintImageXObject || fn === OPS.paintInlineImageXObject) {
      const w = Math.hypot(ctm[0], ctm[1]), h = Math.hypot(ctm[2], ctm[3]);
      if (w < 50 || h < 50) continue; // icons, bullets, rules
      const ys = [ctm[5], ctm[3] + ctm[5], ctm[1] + ctm[5], ctm[1] + ctm[3] + ctm[5]];
      out.push({ top: Math.max(...ys), w, h, ref: fn === OPS.paintInlineImageXObject ? args[0] : String(args[0]) });
    }
  }
  const res = [];
  for (const im of out) {
    const obj = typeof im.ref === 'string' ? await objGet(page, im.ref) : im.ref;
    const canvas = imageToCanvas(obj);
    if (!canvas || canvas.width * canvas.height < 100 * 100) continue;
    res.push({ top: im.top, ptW: im.w, ptH: im.h, canvas, key: `${obj.width}x${obj.height}` });
  }
  return res;
}

// Text items → lines {y (baseline), top, x0, x1, size, text}
function textLines(items) {
  const its = items
    .filter((it) => it.str && it.str.trim())
    .map((it) => {
      const t = it.transform;
      const size = Math.hypot(t[2], t[3]) || it.height || 10;
      return { x: t[4], y: t[5], w: it.width || 0, size, str: it.str };
    })
    .sort((a, b) => (b.y - a.y) || (a.x - b.x));
  const lines = [];
  for (const it of its) {
    const l = lines.length && lines[lines.length - 1];
    if (l && Math.abs(l.y - it.y) <= Math.max(l.size, it.size) * 0.45) l.items.push(it);
    else lines.push({ y: it.y, size: it.size, items: [it] });
  }
  return lines.map((l) => {
    l.items.sort((a, b) => a.x - b.x);
    let text = '', end = null, size = 0;
    for (const it of l.items) {
      if (end !== null && it.x - end > it.size * 0.18 && !/\s$/.test(text) && !/^\s/.test(it.str)) text += ' ';
      text += it.str;
      end = it.x + it.w;
      size = Math.max(size, it.size);
    }
    return {
      y: l.y, top: l.y + size, size,
      x0: l.items[0].x, x1: end,
      text: text.replace(/\s+/g, ' ').trim(),
    };
  }).filter((l) => l.text);
}

/**
 * Reads the PDF and rebuilds it as blocks:
 *   { t: 'h', lvl: 1..3, text } | { t: 'p', text } | { t: 'img', data, w, h, page: bool }
 */
export async function analyzePdf(file, progress = () => {}, { ocr = true } = {}) {
  const pdfjs = await loadPdfJs();
  const doc = await openPdf(file);
  try {
    const n = doc.numPages;
    let meta = {};
    try { meta = (await doc.getMetadata()).info || {}; } catch (_) { /* ignore */ }

    // 1. per page: lines, pictures, page size
    const pages = [];
    let ocrEngine = null, ocrFailed = null;
    for (let i = 0; i < n; i++) {
      progress(`A ler página ${i + 1} de ${n}…`);
      const page = await doc.getPage(i + 1);
      const vp = page.getViewport({ scale: 1 });
      const [x0, y0, x1, y1] = page.view;
      const tc = await page.getTextContent();
      const lines = textLines(tc.items);
      const chars = lines.reduce((s, l) => s + l.text.replace(/\s/g, '').length, 0);
      const pg = { i, lines, chars, images: [], bottom: Math.min(y0, y1), height: Math.abs(y1 - y0), ptW: vp.width, ptH: vp.height };
      if (chars < MIN_PAGE_CHARS) {
        pg.scan = true;
        const { canvas } = await renderPdfPage(doc, i, ocr ? OCR_MAX : PAGE_IMG_MAX);
        if (ocr && !ocrFailed) {
          try {
            if (!ocrEngine) ocrEngine = await startOcr(progress);
            progress(`A reconhecer texto (OCR) · página ${i + 1} de ${n}…`);
            const ocrLines = ocrToLines(await ocrEngine.recognize(canvas), canvas, pg);
            const ocrChars = ocrLines.reduce((s, l) => s + l.text.replace(/\s/g, '').length, 0);
            if (ocrChars >= MIN_PAGE_CHARS) {
              pg.scan = false; pg.ocr = true; pg.lines = ocrLines; pg.chars = ocrChars;
            }
          } catch (e) {
            console.warn('OCR', e);
            ocrFailed = e;
          }
        }
        if (pg.scan) pg.pageImage = shrink(canvas, PAGE_IMG_MAX);
      } else {
        try { pg.images = await pageImages(pdfjs, page); } catch (e) { console.warn('imagens', e); }
      }
      page.cleanup();
      pages.push(pg);
    }
    if (ocrEngine) ocrEngine.done();

    // 2. statistics over the whole text
    const textPages = pages.filter((p) => !p.scan);
    const sizeChars = new Map();
    for (const p of textPages) for (const l of p.lines) {
      const k = Math.round(l.size * 2) / 2;
      sizeChars.set(k, (sizeChars.get(k) || 0) + l.text.length);
    }
    const body = [...sizeChars.entries()].sort((a, b) => b[1] - a[1])[0]?.[0] || 10;
    const headMin = body * 1.18;
    const headSizes = [...sizeChars.keys()].filter((s) => s >= headMin).sort((a, b) => b - a);
    // heading sizes within ~12% of each other are the same level (OCR sizes wobble)
    const levels = [];
    for (const s of headSizes) if (!levels.length || s < levels[levels.length - 1] * 0.88) levels.push(s);
    const levelOf = (size) => {
      const k = levels.findIndex((top) => size >= top * 0.88);
      return Math.min(3, (k < 0 ? levels.length - 1 : k) + 1);
    };

    const gaps = [];
    for (const p of textPages) for (let k = 1; k < p.lines.length; k++) {
      const a = p.lines[k - 1], b = p.lines[k];
      const g = a.y - b.y;
      if (Math.abs(a.size - body) < 0.6 && Math.abs(b.size - body) < 0.6 && g > 0 && g < body * 3) gaps.push(g);
    }
    const lineGap = median(gaps) || body * 1.25;

    // running headers / footers and page numbers
    const edgeKey = (p, l) => {
      const rel = (l.y - p.bottom) / p.height;
      return rel > 0.85 || rel < 0.15 ? l.text.replace(/\d+/g, '#').toLowerCase() : null;
    };
    const edgeCount = new Map();
    for (const p of textPages) for (const k of new Set(p.lines.map((l) => edgeKey(p, l)).filter(Boolean))) edgeCount.set(k, (edgeCount.get(k) || 0) + 1);
    const pageNo = /^(p[aá]g(ina)?\.?\s*)?[-–(]?\s*\d+\s*([/de]+\s*\d+)?\s*[-–)]?$/i;
    const isEdgeNoise = (p, l) => {
      const k = edgeKey(p, l);
      if (!k) return false;
      const rel = (l.y - p.bottom) / p.height;
      if (pageNo.test(l.text) && (rel > 0.92 || rel < 0.08)) return true;
      // the same line (numbers aside) near the edge of several pages: running header/footer
      const c = edgeCount.get(k) || 0;
      return c >= 2 && c >= textPages.length * 0.4;
    };

    // repeated small pictures (logos on every page) are decoration
    const imgKeyCount = new Map();
    for (const p of textPages) for (const k of new Set(p.images.map((im) => im.key))) imgKeyCount.set(k, (imgKeyCount.get(k) || 0) + 1);

    // 3. lines → blocks
    const blocks = [];
    let cur = null, prev = null;
    const flush = () => { if (cur) blocks.push(cur); cur = null; };
    const endsSentence = (s) => /[.!?:;…»"”)\]]$/.test(s);
    const bullet = /^([•·▪◦‣●■□–—-]|\(?\d{1,3}[.)]|[a-z][.)])\s/;
    let imgN = 0;

    for (const p of pages) {
      if (p.scan) {
        flush(); prev = null;
        blocks.push({ t: 'img', canvas: p.pageImage, page: true });
        continue;
      }
      const bodyLines = p.lines.filter((l) => Math.abs(l.size - body) < 0.6);
      const left = percentile(bodyLines.map((l) => l.x0), 0.1);
      const right = percentile(bodyLines.map((l) => l.x1), 0.9);
      const entries = [
        ...p.lines.filter((l) => !isEdgeNoise(p, l)).map((l) => ({ kind: 'line', top: l.top, l })),
        ...p.images
          .filter((im) => !((imgKeyCount.get(im.key) || 0) >= 3 && im.ptW < 250))
          .map((im) => ({ kind: 'img', top: im.top, im })),
      ].sort((a, b) => b.top - a.top);

      let firstOnPage = true;
      for (const e of entries) {
        if (e.kind === 'img') {
          flush(); prev = null; imgN++;
          blocks.push({ t: 'img', canvas: e.im.canvas });
          continue;
        }
        const l = e.l;
        const isHead = l.size >= headMin && l.text.length < 180;
        if (isHead) {
          const lvl = levelOf(l.size);
          const join = cur && cur.t === 'h' && cur.lvl === lvl && prev && !firstOnPage && prev.y - l.y < l.size * 2.2;
          if (join) cur.text += ` ${l.text}`;
          else { flush(); cur = { t: 'h', lvl, text: l.text }; }
        } else {
          let brk = !cur || cur.t !== 'p';
          if (!brk && firstOnPage) brk = endsSentence(cur.text) && /^[A-ZÀ-Ý0-9"“«]/.test(l.text);
          else if (!brk && prev) {
            const gap = prev.y - l.y;
            if (gap > lineGap * 1.45 || gap < 0) brk = true;
            else if (l.x0 - left > body * 0.9 && l.x0 - left < body * 8) brk = true;          // indented first line
            else if (prev.x1 < right - body * 4 && endsSentence(prev.text)) brk = true;       // short last line
          }
          if (bullet.test(l.text)) brk = true;
          if (brk) { flush(); cur = { t: 'p', text: l.text }; }
          else if (/[A-Za-zÀ-ÿ]-$/.test(cur.text) && /^[a-zà-ÿ]/.test(l.text)) cur.text = cur.text.slice(0, -1) + l.text;
          else cur.text += ` ${l.text}`;
        }
        prev = l;
        firstOnPage = false;
      }
    }
    flush();

    const scanned = pages.filter((p) => p.scan).length;
    const ocrPages = pages.filter((p) => p.ocr).length;
    const title = (meta.Title && String(meta.Title).trim()) || baseName(file.name);
    // cover: the first page as an image
    const { canvas: cover } = await renderPdfPage(doc, 0, 1200);
    return {
      name: baseName(file.name), title, author: meta.Author ? String(meta.Author).trim() : '',
      blocks, pages: n, scanned, ocrPages, ocrFailed: !!ocrFailed, images: imgN, cover,
    };
  } finally {
    doc.destroy();
  }
}

// ---------------- ePub ----------------

async function encodeImages(blocks, progress, prefix = 'img') {
  const imgs = blocks.filter((b) => b.t === 'img');
  let k = 0;
  for (const b of imgs) {
    k++;
    progress(`A preparar imagens (${k}/${imgs.length})…`);
    b.data = await canvasBytes(b.canvas, 'image/jpeg', b.page ? 0.82 : 0.86);
    b.w = b.canvas.width; b.h = b.canvas.height;
    b.file = `${prefix}${String(k).padStart(3, '0')}.jpg`;
  }
}

export async function buildEpub(an, progress = () => {}) {
  const blocks = an.blocks;
  await encodeImages(blocks, progress);
  progress('A montar o ePub…');
  const lang = (navigator.language || 'pt').split('-')[0];
  const uid = crypto.randomUUID ? crypto.randomUUID() : `${Date.now()}`;
  const modified = new Date().toISOString().replace(/\.\d+Z$/, 'Z');

  // chapters: start at level-1 headings (or level-2 if there are none), else by size
  const topLvl = [1, 2, 3].find((v) => blocks.filter((b) => b.t === 'h' && b.lvl === v).length >= 2);
  const chapters = [];
  let ch = [];
  for (const b of blocks) {
    const breakHere = (topLvl && b.t === 'h' && b.lvl === topLvl) || (!topLvl && ch.length >= 120);
    if (breakHere && ch.length) { chapters.push(ch); ch = []; }
    ch.push(b);
  }
  if (ch.length) chapters.push(ch);

  const toc = [];
  let hid = 0;
  const chapterFiles = chapters.map((c, ci) => {
    const file = `text/ch${String(ci + 1).padStart(3, '0')}.xhtml`;
    const body = c.map((b) => {
      if (b.t === 'h') {
        const id = `h${++hid}`;
        if (b.lvl <= 2) toc.push({ file, id, text: b.text, lvl: b.lvl });
        return `<h${b.lvl} id="${id}">${esc(b.text)}</h${b.lvl}>`;
      }
      if (b.t === 'img') return `<div class="${b.page ? 'page' : 'fig'}"><img src="../images/${b.file}" alt=""/></div>`;
      return `<p>${esc(b.text)}</p>`;
    }).join('\n');
    return { file, xhtml: xhtmlDoc(an.title, lang, '../style.css', body) };
  });
  if (!toc.length) chapterFiles.forEach((c, i) => toc.push({ file: c.file, id: null, text: chapters.length > 1 ? `Parte ${i + 1}` : an.title, lvl: 1 }));

  const coverData = await canvasBytes(an.cover, 'image/jpeg', 0.78);
  const coverXhtml = xhtmlDoc(an.title, lang, 'style.css', '<div class="cover"><img src="images/cover.jpg" alt=""/></div>');

  const navList = toc.map((t) => `<li><a href="${t.file}${t.id ? `#${t.id}` : ''}">${esc(t.text)}</a></li>`).join('\n');
  const nav = xhtmlDoc(an.title, lang, 'style.css',
    `<nav epub:type="toc" id="toc"><h1>Índice</h1><ol>\n${navList}\n</ol></nav>`);

  const ncx = `<?xml version="1.0" encoding="utf-8"?>
<ncx xmlns="http://www.daisy.org/z3986/2005/ncx/" version="2005-1">
<head><meta name="dtb:uid" content="urn:uuid:${uid}"/></head>
<docTitle><text>${esc(an.title)}</text></docTitle>
<navMap>
${toc.map((t, i) => `<navPoint id="np${i + 1}" playOrder="${i + 1}"><navLabel><text>${esc(t.text)}</text></navLabel><content src="${t.file}${t.id ? `#${t.id}` : ''}"/></navPoint>`).join('\n')}
</navMap>
</ncx>`;

  const images = blocks.filter((b) => b.t === 'img');
  const opf = `<?xml version="1.0" encoding="utf-8"?>
<package xmlns="http://www.idpf.org/2007/opf" version="3.0" unique-identifier="uid" xml:lang="${lang}">
<metadata xmlns:dc="http://purl.org/dc/elements/1.1/">
<dc:identifier id="uid">urn:uuid:${uid}</dc:identifier>
<dc:title>${esc(an.title)}</dc:title>
<dc:language>${lang}</dc:language>
${an.author ? `<dc:creator>${esc(an.author)}</dc:creator>\n` : ''}<meta property="dcterms:modified">${modified}</meta>
<meta name="cover" content="cover-img"/>
</metadata>
<manifest>
<item id="nav" href="nav.xhtml" media-type="application/xhtml+xml" properties="nav"/>
<item id="ncx" href="toc.ncx" media-type="application/x-dtbncx+xml"/>
<item id="css" href="style.css" media-type="text/css"/>
<item id="cover-img" href="images/cover.jpg" media-type="image/jpeg" properties="cover-image"/>
<item id="cover" href="cover.xhtml" media-type="application/xhtml+xml"/>
${chapterFiles.map((c, i) => `<item id="ch${i + 1}" href="${c.file}" media-type="application/xhtml+xml"/>`).join('\n')}
${images.map((b, i) => `<item id="im${i + 1}" href="images/${b.file}" media-type="image/jpeg"/>`).join('\n')}
</manifest>
<spine toc="ncx">
<itemref idref="cover"/>
${chapterFiles.map((c, i) => `<itemref idref="ch${i + 1}"/>`).join('\n')}
</spine>
</package>`;

  const css = `body { margin: 0 4%; line-height: 1.5; font-family: serif; }
p { margin: 0 0 .8em; text-align: justify; hyphens: auto; -webkit-hyphens: auto; }
h1, h2, h3 { font-family: sans-serif; line-height: 1.2; margin: 1.4em 0 .6em; page-break-after: avoid; }
h1 { font-size: 1.6em; } h2 { font-size: 1.3em; } h3 { font-size: 1.1em; }
.fig { margin: 1em 0; text-align: center; }
.fig img { max-width: 100%; height: auto; }
.page { margin: 0; text-align: center; page-break-after: always; }
.page img { max-width: 100%; max-height: 98vh; height: auto; }
.cover { margin: 0; text-align: center; }
.cover img { max-width: 100%; max-height: 100vh; }
nav ol { list-style: none; padding: 0; } nav li { margin: .4em 0; }`;

  const container = `<?xml version="1.0" encoding="utf-8"?>
<container version="1.0" xmlns="urn:oasis:names:tc:opendocument:xmlns:container">
<rootfiles><rootfile full-path="OEBPS/content.opf" media-type="application/oebps-package+xml"/></rootfiles>
</container>`;

  const blob = await makeZip([
    { name: 'mimetype', data: 'application/epub+zip', store: true },
    { name: 'META-INF/container.xml', data: container },
    { name: 'OEBPS/content.opf', data: opf },
    { name: 'OEBPS/nav.xhtml', data: nav },
    { name: 'OEBPS/toc.ncx', data: ncx },
    { name: 'OEBPS/style.css', data: css },
    { name: 'OEBPS/cover.xhtml', data: coverXhtml },
    { name: 'OEBPS/images/cover.jpg', data: coverData },
    ...chapterFiles.map((c) => ({ name: `OEBPS/${c.file}`, data: c.xhtml })),
    ...images.map((b) => ({ name: `OEBPS/images/${b.file}`, data: b.data })),
  ], 'application/epub+zip');
  return new File([blob], `${an.name}.epub`, { type: 'application/epub+zip' });
}

function xhtmlDoc(title, lang, css, body) {
  return `<?xml version="1.0" encoding="utf-8"?>
<!DOCTYPE html>
<html xmlns="http://www.w3.org/1999/xhtml" xmlns:epub="http://www.idpf.org/2007/ops" lang="${lang}" xml:lang="${lang}">
<head><meta charset="utf-8"/><title>${esc(title)}</title><link rel="stylesheet" type="text/css" href="${css}"/></head>
<body>
${body}
</body>
</html>`;
}

// ---------------- Word (.docx) ----------------

export async function buildDocx(an, progress = () => {}) {
  const blocks = an.blocks;
  await encodeImages(blocks, progress, 'image');
  progress('A montar o documento Word…');
  const EMU = 914400; // per inch
  const maxW = 6.27 * EMU, maxH = 9.2 * EMU; // A4 with 2.5 cm margins
  const rels = [];
  let rid = 10, pid = 0;
  const body = blocks.map((b) => {
    if (b.t === 'h') return `<w:p><w:pPr><w:pStyle w:val="Heading${b.lvl}"/></w:pPr>${run(b.text)}</w:p>`;
    if (b.t === 'p') return `<w:p>${run(b.text)}</w:p>`;
    const r = `rId${++rid}`;
    rels.push(`<Relationship Id="${r}" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/image" Target="media/${b.file}"/>`);
    // size: 150 dpi, capped to the text area
    let cx = (b.w / 150) * EMU, cy = (b.h / 150) * EMU;
    const s = Math.min(1, maxW / cx, maxH / cy, b.page ? Infinity : 1);
    cx = Math.round(cx * s); cy = Math.round(cy * s);
    if (b.page) { const f = Math.min(maxW / cx, maxH / cy); cx = Math.round(cx * f); cy = Math.round(cy * f); }
    pid++;
    return `<w:p><w:pPr><w:jc w:val="center"/></w:pPr><w:r><w:drawing><wp:inline distT="0" distB="0" distL="0" distR="0"><wp:extent cx="${cx}" cy="${cy}"/><wp:docPr id="${pid}" name="Imagem ${pid}"/><a:graphic xmlns:a="http://schemas.openxmlformats.org/drawingml/2006/main"><a:graphicData uri="http://schemas.openxmlformats.org/drawingml/2006/picture"><pic:pic xmlns:pic="http://schemas.openxmlformats.org/drawingml/2006/picture"><pic:nvPicPr><pic:cNvPr id="${pid}" name="${b.file}"/><pic:cNvPicPr/></pic:nvPicPr><pic:blipFill><a:blip r:embed="${r}"/><a:stretch><a:fillRect/></a:stretch></pic:blipFill><pic:spPr><a:xfrm><a:off x="0" y="0"/><a:ext cx="${cx}" cy="${cy}"/></a:xfrm><a:prstGeom prst="rect"><a:avLst/></a:prstGeom></pic:spPr></pic:pic></a:graphicData></a:graphic></wp:inline></w:drawing></w:r></w:p>`;
  }).join('');

  const document = `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<w:document xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main" xmlns:r="http://schemas.openxmlformats.org/officeDocument/2006/relationships" xmlns:wp="http://schemas.openxmlformats.org/drawingml/2006/wordprocessingDrawing">
<w:body>${body}<w:sectPr><w:pgSz w:w="11906" w:h="16838"/><w:pgMar w:top="1418" w:right="1418" w:bottom="1418" w:left="1418" w:header="709" w:footer="709" w:gutter="0"/></w:sectPr></w:body>
</w:document>`;

  const heading = (n, size, before) => `<w:style w:type="paragraph" w:styleId="Heading${n}"><w:name w:val="heading ${n}"/><w:basedOn w:val="Normal"/><w:next w:val="Normal"/><w:uiPriority w:val="9"/><w:qFormat/><w:pPr><w:keepNext/><w:spacing w:before="${before}" w:after="120"/><w:outlineLvl w:val="${n - 1}"/></w:pPr><w:rPr><w:rFonts w:asciiTheme="majorHAnsi" w:hAnsiTheme="majorHAnsi"/><w:b/><w:sz w:val="${size}"/></w:rPr></w:style>`;
  const styles = `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<w:styles xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main">
<w:docDefaults><w:rPrDefault><w:rPr><w:rFonts w:ascii="Calibri" w:hAnsi="Calibri" w:eastAsia="Calibri" w:cs="Calibri"/><w:sz w:val="22"/><w:lang w:val="pt-PT"/></w:rPr></w:rPrDefault><w:pPrDefault><w:pPr><w:spacing w:after="160" w:line="276" w:lineRule="auto"/></w:pPr></w:pPrDefault></w:docDefaults>
<w:style w:type="paragraph" w:default="1" w:styleId="Normal"><w:name w:val="Normal"/><w:qFormat/></w:style>
${heading(1, 32, 360)}${heading(2, 26, 280)}${heading(3, 23, 240)}
</w:styles>`;

  const docRels = `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships">
<Relationship Id="rId1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/styles" Target="styles.xml"/>
${rels.join('\n')}
</Relationships>`;

  const now = new Date().toISOString().replace(/\.\d+Z$/, 'Z');
  const core = `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<cp:coreProperties xmlns:cp="http://schemas.openxmlformats.org/package/2006/metadata/core-properties" xmlns:dc="http://purl.org/dc/elements/1.1/" xmlns:dcterms="http://purl.org/dc/terms/" xmlns:xsi="http://www.w3.org/2001/XMLSchema-instance">
<dc:title>${esc(an.title)}</dc:title>${an.author ? `<dc:creator>${esc(an.author)}</dc:creator>` : ''}
<dcterms:created xsi:type="dcterms:W3CDTF">${now}</dcterms:created><dcterms:modified xsi:type="dcterms:W3CDTF">${now}</dcterms:modified>
</cp:coreProperties>`;

  const types = `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types">
<Default Extension="rels" ContentType="application/vnd.openxmlformats-package.relationships+xml"/>
<Default Extension="xml" ContentType="application/xml"/>
<Default Extension="jpg" ContentType="image/jpeg"/>
<Override PartName="/word/document.xml" ContentType="application/vnd.openxmlformats-officedocument.wordprocessingml.document.main+xml"/>
<Override PartName="/word/styles.xml" ContentType="application/vnd.openxmlformats-officedocument.wordprocessingml.styles+xml"/>
<Override PartName="/docProps/core.xml" ContentType="application/vnd.openxmlformats-package.core-properties+xml"/>
</Types>`;

  const rootRels = `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships">
<Relationship Id="rId1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/officeDocument" Target="word/document.xml"/>
<Relationship Id="rId2" Type="http://schemas.openxmlformats.org/package/2006/relationships/metadata/core-properties" Target="docProps/core.xml"/>
</Relationships>`;

  const mime = 'application/vnd.openxmlformats-officedocument.wordprocessingml.document';
  const blob = await makeZip([
    { name: '[Content_Types].xml', data: types },
    { name: '_rels/.rels', data: rootRels },
    { name: 'docProps/core.xml', data: core },
    { name: 'word/document.xml', data: document },
    { name: 'word/styles.xml', data: styles },
    { name: 'word/_rels/document.xml.rels', data: docRels },
    ...blocks.filter((b) => b.t === 'img').map((b) => ({ name: `word/media/${b.file}`, data: b.data })),
  ], mime);
  return new File([blob], `${an.name}.docx`, { type: mime });
}

const run = (text) => `<w:r><w:t xml:space="preserve">${esc(text)}</w:t></w:r>`;

// ---------------- images ----------------

// One image per page. ~200 dpi for A4 (2480 px on the long side).
export async function pdfToImages(file, fmt = 'jpg', progress = () => {}) {
  const doc = await openPdf(file);
  try {
    const n = doc.numPages;
    const out = [];
    const type = fmt === 'png' ? 'image/png' : 'image/jpeg';
    const pad = String(n).length;
    for (let i = 0; i < n; i++) {
      progress(`A converter página ${i + 1} de ${n}…`);
      const { canvas } = await renderPdfPage(doc, i, 2480);
      const data = await canvasBytes(canvas, type, 0.9);
      canvas.width = canvas.height = 0;
      const suffix = n > 1 ? `-p${String(i + 1).padStart(Math.max(2, pad), '0')}` : '';
      out.push(new File([data], `${baseName(file.name)}${suffix}.${fmt}`, { type }));
    }
    return out;
  } finally {
    doc.destroy();
  }
}

export async function zipFiles(files, name) {
  const blob = await makeZip(files.map((f) => ({ name: f.name, data: f })));
  return new File([blob], name, { type: 'application/zip' });
}
