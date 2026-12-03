// PDF support for "Juntar": read pages from existing PDFs (pdf.js, for thumbnails and
// JPEG export) and build the merged PDF (pdf-lib, copies original pages losslessly).
// Both libraries are local files and only load when a PDF is involved.

let pdfjsP = null;
let pdfLibP = null;

export function loadPdfJs() {
  if (!pdfjsP) {
    pdfjsP = import('./vendor/pdfjs/pdf.min.mjs').then((m) => {
      m.GlobalWorkerOptions.workerSrc = new URL('./vendor/pdfjs/pdf.worker.min.mjs', import.meta.url).href;
      return m;
    }).catch((e) => { pdfjsP = null; throw e; });
  }
  return pdfjsP;
}

export function loadPdfLib() {
  if (!pdfLibP) {
    pdfLibP = new Promise((resolve, reject) => {
      if (window.PDFLib) return resolve(window.PDFLib);
      const s = document.createElement('script');
      s.src = new URL('./vendor/pdf-lib.min.js', import.meta.url).href;
      s.onload = () => (window.PDFLib ? resolve(window.PDFLib) : reject(new Error('pdf-lib não carregou')));
      s.onerror = () => { pdfLibP = null; reject(new Error('Falha a carregar pdf-lib')); };
      document.head.appendChild(s);
    });
  }
  return pdfLibP;
}

export const isPdf = (file) => file.type === 'application/pdf' || /\.pdf$/i.test(file.name || '');

// Opens a PDF (Blob/File). Caller must call doc.destroy() when done.
export async function openPdf(blob) {
  const pdfjs = await loadPdfJs();
  const data = new Uint8Array(await blob.arrayBuffer());
  try {
    return await pdfjs.getDocument({ data, isEvalSupported: false }).promise;
  } catch (e) {
    if (e && e.name === 'PasswordException') throw new Error('PDF protegido por palavra-passe: não é possível abrir.');
    throw e;
  }
}

// Renders page `index` (0-based) so its longest side is `maxSide` px. Returns a canvas
// plus the page size in PDF points.
export async function renderPdfPage(doc, index, maxSide) {
  const page = await doc.getPage(index + 1);
  const base = page.getViewport({ scale: 1 });
  const scale = maxSide / Math.max(base.width, base.height);
  const vp = page.getViewport({ scale });
  const canvas = document.createElement('canvas');
  canvas.width = Math.round(vp.width);
  canvas.height = Math.round(vp.height);
  const ctx = canvas.getContext('2d');
  ctx.fillStyle = '#fff';
  ctx.fillRect(0, 0, canvas.width, canvas.height);
  await page.render({ canvasContext: ctx, viewport: vp }).promise;
  page.cleanup();
  return { canvas, ptW: base.width, ptH: base.height };
}

/**
 * items, in order:
 *   { type: 'image', data: Uint8Array (JPEG), pageW, pageH, x, y, w, h }  (points; x/y from top-left)
 *   { type: 'pdf', key, bytes: Uint8Array, index }                        (copied as-is)
 */
export async function buildMergedPdf(items) {
  const { PDFDocument } = await loadPdfLib();
  const out = await PDFDocument.create();
  const sources = new Map();
  for (const it of items) {
    if (it.type === 'pdf') {
      let src = sources.get(it.key);
      if (!src) {
        src = await PDFDocument.load(it.bytes, { ignoreEncryption: true });
        sources.set(it.key, src);
      }
      const [copied] = await out.copyPages(src, [it.index]);
      out.addPage(copied);
    } else {
      const img = await out.embedJpg(it.data);
      const page = out.addPage([it.pageW, it.pageH]);
      page.drawImage(img, { x: it.x, y: it.pageH - it.y - it.h, width: it.w, height: it.h });
    }
  }
  out.setProducer('SCAN');
  out.setCreator('SCAN');
  return new Blob([await out.save()], { type: 'application/pdf' });
}

// Splits a PDF into several, losslessly. parts: [[0,1,2],[3],[4,5]] (0-based page indexes).
export async function splitPdf(bytes, parts) {
  const { PDFDocument } = await loadPdfLib();
  const src = await PDFDocument.load(bytes, { ignoreEncryption: true });
  const out = [];
  for (const part of parts) {
    const doc = await PDFDocument.create();
    const pages = await doc.copyPages(src, part);
    pages.forEach((p) => doc.addPage(p));
    doc.setProducer('SCAN');
    doc.setCreator('SCAN');
    out.push(new Blob([await doc.save()], { type: 'application/pdf' }));
  }
  return out;
}
