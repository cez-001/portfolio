// Text recognition (OCR) for scanned pages, with Tesseract.js running locally
// (WebAssembly, Portuguese model). Loaded only when a page has no text.

let libP = null;

function loadLib() {
  if (!libP) {
    libP = new Promise((resolve, reject) => {
      if (window.Tesseract) return resolve(window.Tesseract);
      const s = document.createElement('script');
      s.src = new URL('./vendor/tesseract/tesseract.min.js', import.meta.url).href;
      s.onload = () => (window.Tesseract ? resolve(window.Tesseract) : reject(new Error('OCR não carregou')));
      s.onerror = () => { libP = null; reject(new Error('Falha a carregar o OCR')); };
      document.head.appendChild(s);
    });
  }
  return libP;
}

const abs = (p) => new URL(p, import.meta.url).href;

// Returns { recognize(canvas) → lines[{ text, conf, x0, y0, x1, y1 }] (pixels), done() }
export async function startOcr(progress = () => {}) {
  const Tesseract = await loadLib();
  progress('A preparar o reconhecimento de texto…');
  const worker = await Tesseract.createWorker('por', 1, {
    workerPath: abs('./vendor/tesseract/worker.min.js'),
    corePath: abs('./vendor/tesseract/core'),
    langPath: abs('./vendor/tesseract/lang'),
    workerBlobURL: false,
    gzip: true,
    cacheMethod: 'none', // the service worker already keeps these files offline
  });
  await worker.setParameters({ preserve_interword_spaces: '1' });
  return {
    async recognize(canvas) {
      const { data } = await worker.recognize(canvas, {}, { blocks: true, text: false });
      const lines = [];
      for (const b of data.blocks || []) for (const p of b.paragraphs || []) for (const l of p.lines || []) {
        const text = (l.text || '').replace(/\s+/g, ' ').trim();
        if (!text) continue;
        lines.push({ text, conf: l.confidence, ...l.bbox });
      }
      return lines;
    },
    done: () => worker.terminate().catch(() => {}),
  };
}
