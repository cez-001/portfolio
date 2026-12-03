// Compression that keeps resolution whenever possible.
//
// Images: re-encode as JPEG at the lowest quality whose difference from the original
// stays invisible (luma PSNR >= 40 dB, measured at full resolution). Resolution is only
// reduced when a target weight cannot be reached otherwise.
//
// PDFs: nothing is rasterised. Only the images *inside* the PDF (photos, scans) are
// re-encoded with the same rule; text, vectors and fonts are left untouched.

import { loadPdfLib } from './pdftools.js';

const PSNR_INVISIBLE = 40;      // dB; above this JPEG artefacts are not noticeable
const Q_MIN_AUTO = 0.5;
const Q_MAX = 0.92;
const Q_FLOOR_TARGET = 0.6;     // lowest quality used before touching resolution
const SCALES = [0.85, 0.72, 0.6, 0.5, 0.4, 0.3];

// ---------- canvas helpers ----------

function canvasOf(w, h) {
  const c = document.createElement('canvas');
  c.width = Math.max(1, Math.round(w));
  c.height = Math.max(1, Math.round(h));
  return c;
}

function drawFlat(src, scale = 1) {
  const w = src.width * scale, h = src.height * scale;
  const c = canvasOf(w, h);
  const x = c.getContext('2d');
  x.fillStyle = '#fff'; // transparent areas become white (JPEG has no alpha)
  x.fillRect(0, 0, c.width, c.height);
  x.imageSmoothingQuality = 'high';
  x.drawImage(src, 0, 0, c.width, c.height);
  return c;
}

const toJpeg = (canvas, q) => new Promise((res, rej) =>
  canvas.toBlob((b) => (b ? res(b) : rej(new Error('Falha a codificar JPEG'))), 'image/jpeg', q));

// Luma of a few full-resolution patches spread over the image (enough to judge JPEG
// artefacts, much faster than reading every pixel).
function patchesFor(w, h) {
  const size = Math.min(640, Math.floor(w / 2), Math.floor(h / 2));
  if (size < 64) return [{ x: 0, y: 0, w, h }];
  return [[0.25, 0.25], [0.75, 0.25], [0.25, 0.75], [0.75, 0.75]].map(([fx, fy]) => ({
    x: Math.max(0, Math.round(w * fx - size / 2)), y: Math.max(0, Math.round(h * fy - size / 2)), w: size, h: size,
  }));
}

async function lumaOf(source, patches) {
  let n = 0;
  for (const p of patches) n += p.w * p.h;
  const y = new Uint8Array(n);
  let j = 0;
  for (const p of patches) {
    const c = canvasOf(p.w, p.h);
    const x = c.getContext('2d', { willReadFrequently: true });
    x.drawImage(source, p.x, p.y, p.w, p.h, 0, 0, p.w, p.h);
    const d = x.getImageData(0, 0, p.w, p.h).data;
    for (let i = 0; i < d.length; i += 4) y[j++] = (d[i] * 77 + d[i + 1] * 150 + d[i + 2] * 29) >> 8;
  }
  return y;
}

function psnr(a, b) {
  let se = 0;
  for (let i = 0; i < a.length; i++) { const e = a[i] - b[i]; se += e * e; }
  const mse = se / a.length;
  return mse === 0 ? 99 : 10 * Math.log10((255 * 255) / mse);
}

// Lowest quality that still looks identical. Returns { blob, q }.
async function invisibleJpeg(canvas) {
  const patches = patchesFor(canvas.width, canvas.height);
  const ref = await lumaOf(canvas, patches);
  const score = async (blob) => {
    const bmp = await createImageBitmap(blob);
    const y = await lumaOf(bmp, patches);
    bmp.close && bmp.close();
    return psnr(ref, y);
  };
  let lo = Q_MIN_AUTO, hi = Q_MAX;
  let best = await toJpeg(canvas, hi);
  let bestQ = hi;
  if ((await score(best)) < PSNR_INVISIBLE) return { blob: best, q: hi }; // very detailed image: keep high quality
  for (let it = 0; it < 6; it++) {
    const mid = (lo + hi) / 2;
    const b = await toJpeg(canvas, mid);
    if ((await score(b)) >= PSNR_INVISIBLE) { best = b; bestQ = mid; hi = mid; } else lo = mid;
  }
  return { blob: best, q: bestQ };
}

// Highest quality (>= floor) under `target` bytes at full resolution, else smaller scales.
async function jpegUnder(source, target) {
  for (const s of [1, ...SCALES]) {
    const c = drawFlat(source, s);
    let lo = Q_FLOOR_TARGET, hi = Q_MAX;
    const low = await toJpeg(c, lo);
    if (low.size > target) continue;
    let best = low;
    for (let it = 0; it < 6; it++) {
      const mid = (lo + hi) / 2;
      const b = await toJpeg(c, mid);
      if (b.size <= target) { best = b; lo = mid; } else hi = mid;
    }
    return { blob: best, scale: s };
  }
  const c = drawFlat(source, SCALES[SCALES.length - 1]);
  return { blob: await toJpeg(c, Q_FLOOR_TARGET), scale: SCALES[SCALES.length - 1], missed: true };
}

const baseName = (name) => name.replace(/\.[^.]+$/, '');
const fmt = (b) => (b > 1048576 ? `${(b / 1048576).toFixed(1).replace('.', ',')} MB` : `${Math.round(b / 1024)} KB`);

// ---------- images ----------

export async function compressImageFile(file, { mode, mb }) {
  const bmp = await createImageBitmap(file);
  const src = drawFlat(bmp);
  bmp.close && bmp.close();
  const name = `${baseName(file.name)}_comprimido.jpg`;
  const asFile = (b) => new File([b], name, { type: 'image/jpeg' });

  if (mode === 'size') {
    const target = mb * 1048576;
    if (file.size <= target) return { file, note: 'já estava abaixo do limite' };
    const r = await jpegUnder(src, target);
    const notes = [];
    if (r.scale < 1) notes.push(`resolução reduzida para ${Math.round(r.scale * 100)}%`);
    else notes.push('mesma resolução');
    if (r.missed) notes.push(`não deu para chegar a ${fmt(target)}`);
    return { file: asFile(r.blob), note: notes.join(', ') };
  }
  const { blob } = await invisibleJpeg(src);
  if (blob.size >= file.size * 0.97) return { file, note: 'já estava otimizado' };
  return { file: asFile(blob), note: 'mesma resolução' };
}

// ---------- PDFs ----------

function nameOf(obj) { return obj && obj.asString ? obj.asString() : obj ? String(obj) : ''; }

// Finds images inside the PDF that can be re-encoded safely.
function findImages(PDFLib, doc) {
  const { PDFName, PDFRawStream, PDFArray, PDFNumber, PDFDict } = PDFLib;
  const ctx = doc.context;
  const N = (k) => PDFName.of(k);
  const out = [];
  for (const [ref, obj] of ctx.enumerateIndirectObjects()) {
    if (!(obj instanceof PDFRawStream)) continue;
    const d = obj.dict;
    if (nameOf(d.get(N('Subtype'))) !== '/Image') continue;
    if (d.get(N('ImageMask')) || d.get(N('Decode'))) continue;
    const num = (k) => { const v = ctx.lookup(d.get(N(k))); return v instanceof PDFNumber ? v.asNumber() : 0; };
    const w = num('Width'), h = num('Height');
    if (num('BitsPerComponent') !== 8 || w * h < 120 * 120 || obj.contents.length < 12000) continue;

    // colour space: RGB or gray only (CMYK / indexed are left alone)
    let cs = ctx.lookup(d.get(N('ColorSpace')));
    let comps = 0;
    if (cs instanceof PDFArray && nameOf(cs.get(0)) === '/ICCBased') {
      const icc = ctx.lookup(cs.get(1));
      const n = icc && icc.dict ? ctx.lookup(icc.dict.get(N('N'))) : null;
      comps = n instanceof PDFNumber ? n.asNumber() : 0;
    } else {
      const c = nameOf(cs);
      comps = c === '/DeviceRGB' ? 3 : c === '/DeviceGray' ? 1 : 0;
    }
    if (comps !== 3 && comps !== 1) continue;

    let f = ctx.lookup(d.get(N('Filter')));
    const filters = f instanceof PDFArray ? f.asArray().map(nameOf) : f ? [nameOf(f)] : [];
    let kind = null;
    if (filters.length === 1 && filters[0] === '/DCTDecode') kind = 'jpeg';
    else if (filters.length === 1 && filters[0] === '/FlateDecode') {
      const p = ctx.lookup(d.get(N('DecodeParms')));
      const pred = p instanceof PDFDict ? ctx.lookup(p.get(N('Predictor'))) : null;
      if (!pred || (pred instanceof PDFNumber && pred.asNumber() === 1)) kind = 'raw';
    }
    if (!kind) continue;
    out.push({ ref, obj, w, h, comps, kind, size: obj.contents.length });
  }
  return out;
}

async function imageCanvas(PDFLib, img) {
  if (img.kind === 'jpeg') {
    const bmp = await createImageBitmap(new Blob([img.obj.contents], { type: 'image/jpeg' }));
    const c = drawFlat(bmp);
    bmp.close && bmp.close();
    return c;
  }
  const raw = PDFLib.decodePDFRawStream(img.obj).decode();
  if (raw.length < img.w * img.h * img.comps) throw new Error('imagem inesperada');
  const c = canvasOf(img.w, img.h);
  const x = c.getContext('2d');
  const id = x.createImageData(img.w, img.h);
  const px = id.data;
  for (let i = 0, j = 0; i < img.w * img.h; i++, j += img.comps) {
    const k = i * 4;
    if (img.comps === 3) { px[k] = raw[j]; px[k + 1] = raw[j + 1]; px[k + 2] = raw[j + 2]; }
    else { px[k] = px[k + 1] = px[k + 2] = raw[j]; }
    px[k + 3] = 255;
  }
  x.putImageData(id, 0, 0);
  return c;
}

function replaceImage(PDFLib, doc, img, bytes, w, h) {
  const { PDFName, PDFNumber, PDFRawStream } = PDFLib;
  const ctx = doc.context;
  const dict = img.obj.dict.clone(ctx);
  dict.set(PDFName.of('Filter'), PDFName.of('DCTDecode'));
  dict.delete(PDFName.of('DecodeParms'));
  dict.set(PDFName.of('ColorSpace'), PDFName.of('DeviceRGB'));
  dict.set(PDFName.of('BitsPerComponent'), PDFNumber.of(8));
  dict.set(PDFName.of('Width'), PDFNumber.of(w));
  dict.set(PDFName.of('Height'), PDFNumber.of(h));
  ctx.assign(img.ref, PDFRawStream.of(dict, bytes));
}

export async function compressPdfFile(file, { mode, mb }, progress = () => {}) {
  const PDFLib = await loadPdfLib();
  const bytes = new Uint8Array(await file.arrayBuffer());
  const doc = await PDFLib.PDFDocument.load(bytes, { ignoreEncryption: true });
  const name = `${baseName(file.name)}_comprimido.pdf`;
  const asFile = (b) => new File([b], name, { type: 'application/pdf' });
  const images = findImages(PDFLib, doc);
  const save = async () => new Blob([await doc.save({ useObjectStreams: true })], { type: 'application/pdf' });

  if (!images.length) {
    const blob = await save(); // only structural clean-up is possible
    return blob.size < file.size * 0.97
      ? { file: asFile(blob), note: 'sem imagens: só a estrutura foi otimizada' }
      : { file, note: 'sem imagens para comprimir (só texto/vetores)' };
  }

  if (mode !== 'size') {
    let changed = 0;
    for (let i = 0; i < images.length; i++) {
      progress(`Imagem ${i + 1} de ${images.length}…`);
      const img = images[i];
      try {
        const c = await imageCanvas(PDFLib, img);
        const { blob } = await invisibleJpeg(c);
        if (blob.size < img.size * 0.9) {
          replaceImage(PDFLib, doc, img, new Uint8Array(await blob.arrayBuffer()), c.width, c.height);
          changed++;
        }
        c.width = 0; c.height = 0;
      } catch (e) { console.warn('imagem ignorada', e); }
    }
    const blob = await save();
    if (!changed || blob.size >= file.size * 0.97) return { file, note: 'já estava otimizado' };
    return { file: asFile(blob), note: 'mesma resolução, texto intacto' };
  }

  // target weight: one global quality for all images (resolution only if needed)
  const target = mb * 1048576;
  if (file.size <= target) return { file, note: 'já estava abaixo do limite' };
  const imgBytes = images.reduce((t, im) => t + im.size, 0);
  const budget = target - (file.size - imgBytes) - 4096;
  if (budget <= 0) return { file, note: `o texto e a estrutura já ocupam mais de ${fmt(target)}` };

  const encodeAll = async (q, s) => {
    const out = [];
    let total = 0;
    for (let i = 0; i < images.length; i++) {
      progress(`Imagem ${i + 1} de ${images.length} (qualidade ${Math.round(q * 100)}${s < 1 ? `, ${Math.round(s * 100)}%` : ''})…`);
      const c = await imageCanvas(PDFLib, images[i]);
      const cc = s < 1 ? drawFlat(c, s) : c;
      const b = await toJpeg(cc, q);
      out.push({ bytes: new Uint8Array(await b.arrayBuffer()), w: cc.width, h: cc.height });
      total += b.size;
      c.width = 0; c.height = 0;
      if (total > budget) return null; // already over: stop early
    }
    return out;
  };

  let result = null, usedScale = 1;
  for (const s of [1, ...SCALES]) {
    let lo = Q_FLOOR_TARGET, hi = Q_MAX;
    let best = await encodeAll(lo, s);
    if (!best) continue;
    for (let it = 0; it < 4; it++) {
      const mid = (lo + hi) / 2;
      const r = await encodeAll(mid, s);
      if (r) { best = r; lo = mid; } else hi = mid;
    }
    result = best; usedScale = s;
    break;
  }
  const missed = !result;
  if (!result) {
    usedScale = SCALES[SCALES.length - 1];
    result = [];
    for (let i = 0; i < images.length; i++) {
      progress(`Imagem ${i + 1} de ${images.length}…`);
      const c = await imageCanvas(PDFLib, images[i]);
      const cc = drawFlat(c, usedScale);
      const b = await toJpeg(cc, Q_FLOOR_TARGET);
      result.push({ bytes: new Uint8Array(await b.arrayBuffer()), w: cc.width, h: cc.height });
    }
  }
  images.forEach((img, i) => replaceImage(PDFLib, doc, img, result[i].bytes, result[i].w, result[i].h));
  const blob = await save();
  const notes = [usedScale < 1 ? `imagens a ${Math.round(usedScale * 100)}% da resolução` : 'mesma resolução', 'texto intacto'];
  if (missed || blob.size > target) notes.push(`não deu para chegar a ${fmt(target)}`);
  return { file: asFile(blob), note: notes.join(', ') };
}
