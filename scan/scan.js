// Image processing: loading, corner detection, perspective correction, filters.
// Everything runs locally in the browser (OpenCV.js compiled to WebAssembly).

let cvPromise = null;

// Resolves to { cv }. Wrapped in an object because the emscripten Module is
// "thenable" and resolving a promise with it directly can loop forever.
export function loadCV() {
  if (cvPromise) return cvPromise;
  cvPromise = new Promise((resolve, reject) => {
    const s = document.createElement('script');
    s.src = 'vendor/opencv.js';
    s.async = true;
    s.onload = () => {
      const c = window.cv;
      if (!c) return reject(new Error('OpenCV não carregou'));
      if (c instanceof Promise) {
        c.then((m) => { window.cv = m; resolve({ cv: m }); }, reject);
        return;
      }
      if (c.Mat) return resolve({ cv: c });
      c.onRuntimeInitialized = () => resolve({ cv: window.cv });
    };
    s.onerror = () => { cvPromise = null; reject(new Error('Falha a carregar OpenCV')); };
    document.head.appendChild(s);
  });
  return cvPromise;
}

// ---------- image loading ----------

async function decodeToCanvas(blob, maxSide) {
  const url = URL.createObjectURL(blob);
  try {
    const img = new Image();
    img.decoding = 'async';
    img.src = url;
    await img.decode();
    const w0 = img.naturalWidth, h0 = img.naturalHeight;
    const s = Math.min(1, maxSide / Math.max(w0, h0));
    const c = document.createElement('canvas');
    c.width = Math.max(1, Math.round(w0 * s));
    c.height = Math.max(1, Math.round(h0 * s));
    const ctx = c.getContext('2d');
    ctx.imageSmoothingQuality = 'high';
    ctx.drawImage(img, 0, 0, c.width, c.height);
    return c;
  } finally {
    URL.revokeObjectURL(url);
  }
}

// Photos are normalised to at most 3000 px (keeps memory sane on iPhone).
export const fileToCanvas = (file) => decodeToCanvas(file, 3000);
export const blobToCanvas = (blob, maxSide = 10000) => decodeToCanvas(blob, maxSide);

export function canvasToBlob(canvas, quality = 0.92, type = 'image/jpeg') {
  return new Promise((resolve, reject) =>
    canvas.toBlob((b) => (b ? resolve(b) : reject(new Error('Falha a gerar imagem'))), type, quality));
}

// ---------- geometry ----------

const dist = (a, b) => Math.hypot(a.x - b.x, a.y - b.y);

// Order 4 points as top-left, top-right, bottom-right, bottom-left.
export function orderQuad(pts) {
  const cx = pts.reduce((s, p) => s + p.x, 0) / 4;
  const cy = pts.reduce((s, p) => s + p.y, 0) / 4;
  const sorted = [...pts].sort((a, b) => Math.atan2(a.y - cy, a.x - cx) - Math.atan2(b.y - cy, b.x - cx));
  // sorted clockwise starting near the left (screen coords, y down). Rotate so TL (min x+y) is first.
  let start = 0;
  sorted.forEach((p, i) => { if (p.x + p.y < sorted[start].x + sorted[start].y) start = i; });
  return [0, 1, 2, 3].map((i) => sorted[(start + i) % 4]);
}

export function fullQuad(canvas) {
  const W = canvas.width, H = canvas.height;
  return [{ x: 0, y: 0 }, { x: W, y: 0 }, { x: W, y: H }, { x: 0, y: H }];
}

// ---------- corner detection ----------

function matToPts(m) {
  const pts = [];
  for (let i = 0; i < m.rows; i++) pts.push({ x: m.data32S[i * 2], y: m.data32S[i * 2 + 1] });
  return pts;
}

function median(mat) {
  const hist = new Uint32Array(256);
  const d = mat.data;
  for (let i = 0; i < d.length; i++) hist[d[i]]++;
  let acc = 0;
  const half = d.length / 2;
  for (let v = 0; v < 256; v++) { acc += hist[v]; if (acc >= half) return v; }
  return 128;
}

export function detectQuad(cv, canvas) {
  const W = canvas.width, H = canvas.height;
  const scale = Math.min(1, 640 / Math.max(W, H));
  const small = document.createElement('canvas');
  small.width = Math.round(W * scale);
  small.height = Math.round(H * scale);
  small.getContext('2d').drawImage(canvas, 0, 0, small.width, small.height);

  const area = small.width * small.height;
  const mats = [];
  const keep = (m) => { mats.push(m); return m; };
  let best = null;

  const consider = (bin) => {
    const contours = new cv.MatVector();
    const hier = new cv.Mat();
    cv.findContours(bin, contours, hier, cv.RETR_LIST, cv.CHAIN_APPROX_SIMPLE);
    for (let i = 0; i < contours.size(); i++) {
      const cnt = contours.get(i);
      const a = cv.contourArea(cnt);
      if (a >= area * 0.1 && a <= area * 0.985) {
        const hull = new cv.Mat();
        cv.convexHull(cnt, hull, false, true);
        const peri = cv.arcLength(hull, true);
        for (const eps of [0.02, 0.03, 0.045, 0.065, 0.09]) {
          const ap = new cv.Mat();
          cv.approxPolyDP(hull, ap, eps * peri, true);
          if (ap.rows === 4) {
            const pa = Math.abs(cv.contourArea(ap));
            if (!best || pa > best.area) best = { area: pa, pts: matToPts(ap) };
            ap.delete();
            break;
          }
          ap.delete();
        }
        hull.delete();
      }
      cnt.delete();
    }
    contours.delete();
    hier.delete();
  };

  try {
    const src = keep(cv.imread(small));
    const gray = keep(new cv.Mat());
    cv.cvtColor(src, gray, cv.COLOR_RGBA2GRAY);
    const blur = keep(new cv.Mat());
    cv.GaussianBlur(gray, blur, new cv.Size(5, 5), 0);
    // closing removes the text inside the page so only the page outline remains
    const k9 = keep(cv.getStructuringElement(cv.MORPH_RECT, new cv.Size(9, 9)));
    const closed = keep(new cv.Mat());
    cv.morphologyEx(blur, closed, cv.MORPH_CLOSE, k9);

    // 1) Canny edges with thresholds from the median
    const med = median(closed);
    const edges = keep(new cv.Mat());
    cv.Canny(closed, edges, Math.max(10, 0.5 * med), Math.min(255, Math.max(40, 1.2 * med)));
    const k3 = keep(cv.getStructuringElement(cv.MORPH_RECT, new cv.Size(3, 3)));
    cv.dilate(edges, edges, k3);
    consider(edges);

    // 2) Otsu threshold (page lighter than background, and the inverse)
    const th = keep(new cv.Mat());
    cv.threshold(closed, th, 0, 255, cv.THRESH_BINARY + cv.THRESH_OTSU);
    consider(th);
    const inv = keep(new cv.Mat());
    cv.bitwise_not(th, inv);
    consider(inv);

    // 3) Saturation channel (helps with coloured cards on neutral backgrounds)
    const hsv = keep(new cv.Mat());
    const rgb = keep(new cv.Mat());
    cv.cvtColor(src, rgb, cv.COLOR_RGBA2RGB);
    cv.cvtColor(rgb, hsv, cv.COLOR_RGB2HSV);
    const ch = keep(new cv.MatVector());
    cv.split(hsv, ch);
    const sat = keep(ch.get(1));
    cv.GaussianBlur(sat, sat, new cv.Size(5, 5), 0);
    const sth = keep(new cv.Mat());
    cv.threshold(sat, sth, 0, 255, cv.THRESH_BINARY + cv.THRESH_OTSU);
    consider(sth);
  } finally {
    mats.forEach((m) => { try { m.delete(); } catch (_) {} });
  }

  if (!best) return null;
  return orderQuad(best.pts.map((p) => ({ x: p.x / scale, y: p.y / scale })));
}

// ---------- perspective + filters ----------

export const CARD_MM = { w: 85.6, h: 53.98 };
const CARD_PX_W = 1600;
const CARD_PX_H = Math.round(CARD_PX_W * CARD_MM.h / CARD_MM.w);

function warp(cv, srcMat, quad, card, maxSide) {
  const [tl, tr, br, bl] = quad;
  let w = Math.max(dist(tl, tr), dist(bl, br));
  let h = Math.max(dist(tl, bl), dist(tr, br));
  if (card) {
    const landscape = w >= h;
    w = landscape ? CARD_PX_W : CARD_PX_H;
    h = landscape ? CARD_PX_H : CARD_PX_W;
  } else {
    const s = Math.min(1, maxSide / Math.max(w, h));
    w *= s; h *= s;
  }
  w = Math.max(1, Math.round(w));
  h = Math.max(1, Math.round(h));
  const from = cv.matFromArray(4, 1, cv.CV_32FC2, [tl.x, tl.y, tr.x, tr.y, br.x, br.y, bl.x, bl.y]);
  const to = cv.matFromArray(4, 1, cv.CV_32FC2, [0, 0, w, 0, w, h, 0, h]);
  const M = cv.getPerspectiveTransform(from, to);
  const dst = new cv.Mat();
  cv.warpPerspective(srcMat, dst, M, new cv.Size(w, h), cv.INTER_CUBIC, cv.BORDER_REPLICATE, new cv.Scalar());
  from.delete(); to.delete(); M.delete();
  return dst;
}

const odd = (n) => { n = Math.round(n); return n % 2 ? n : n + 1; };
const clamp = (v, a, b) => Math.max(a, Math.min(b, v));

// Estimate the paper background (text removed) of an 8-bit single-channel image.
function background(cv, ch) {
  const small = new cv.Mat();
  cv.resize(ch, small, new cv.Size(0, 0), 0.25, 0.25, cv.INTER_AREA);
  const k = cv.getStructuringElement(cv.MORPH_RECT, new cv.Size(5, 5));
  cv.dilate(small, small, k);
  const ks = odd(clamp(Math.min(small.rows, small.cols) / 25, 9, 51));
  cv.medianBlur(small, small, ks);
  const bg = new cv.Mat();
  cv.resize(small, bg, new cv.Size(ch.cols, ch.rows), 0, 0, cv.INTER_LINEAR);
  small.delete(); k.delete();
  return bg;
}

// Divide by the background: paper becomes white, shadows/uneven light disappear.
function flatten(cv, ch) {
  const bg = background(cv, ch);
  const out = new cv.Mat();
  cv.divide(ch, bg, out, 255, -1);
  bg.delete();
  return out;
}

function autoLevels(cv, rgba) {
  const out = rgba.clone();
  const d = out.data;
  const hist = new Uint32Array(256);
  for (let i = 0; i < d.length; i += 4) hist[(d[i] * 77 + d[i + 1] * 150 + d[i + 2] * 29) >> 8]++;
  const n = d.length / 4;
  let lo = 0, hi = 255, acc = 0;
  for (let v = 0; v < 256; v++) { acc += hist[v]; if (acc > n * 0.005) { lo = v; break; } }
  acc = 0;
  for (let v = 255; v >= 0; v--) { acc += hist[v]; if (acc > n * 0.005) { hi = v; break; } }
  if (hi - lo < 30) { lo = 0; hi = 255; }
  const lut = new Uint8ClampedArray(256);
  for (let v = 0; v < 256; v++) lut[v] = ((v - lo) * 255) / (hi - lo);
  for (let i = 0; i < d.length; i += 4) { d[i] = lut[d[i]]; d[i + 1] = lut[d[i + 1]]; d[i + 2] = lut[d[i + 2]]; }
  // light unsharp mask
  const blur = new cv.Mat();
  cv.GaussianBlur(out, blur, new cv.Size(0, 0), 1.4);
  cv.addWeighted(out, 1.5, blur, -0.5, 0, out);
  blur.delete();
  return out;
}

function applyFilter(cv, rgba, filter) {
  if (filter === 'original') return rgba.clone();
  if (filter === 'auto') return autoLevels(cv, rgba);

  if (filter === 'doc') {
    const chans = new cv.MatVector();
    cv.split(rgba, chans);
    const parts = new cv.MatVector();
    const made = [];
    for (let i = 0; i < 3; i++) {
      const c = chans.get(i);
      const f = flatten(cv, c);
      c.delete();
      made.push(f);
      parts.push_back(f);
    }
    const a = chans.get(3);
    parts.push_back(a);
    const out = new cv.Mat();
    cv.merge(parts, out);
    out.convertTo(out, -1, 1.15, -30);
    made.forEach((m) => m.delete());
    a.delete(); chans.delete(); parts.delete();
    return out;
  }

  const gray = new cv.Mat();
  cv.cvtColor(rgba, gray, cv.COLOR_RGBA2GRAY);
  const flat = flatten(cv, gray);
  gray.delete();
  if (filter === 'gray') {
    flat.convertTo(flat, -1, 1.2, -40);
    return flat;
  }
  // 'bw'
  const out = new cv.Mat();
  const block = odd(clamp(Math.min(flat.rows, flat.cols) / 40, 11, 61));
  cv.adaptiveThreshold(flat, out, 255, cv.ADAPTIVE_THRESH_MEAN_C, cv.THRESH_BINARY, block, 12);
  flat.delete();
  return out;
}

function roundCorners(canvas) {
  const r = (3.18 / CARD_MM.w) * Math.max(canvas.width, canvas.height);
  const tmp = document.createElement('canvas');
  tmp.width = canvas.width; tmp.height = canvas.height;
  const t = tmp.getContext('2d');
  t.fillStyle = '#fff';
  t.fillRect(0, 0, tmp.width, tmp.height);
  t.save();
  t.beginPath();
  if (t.roundRect) t.roundRect(0, 0, tmp.width, tmp.height, r);
  else t.rect(0, 0, tmp.width, tmp.height);
  t.clip();
  t.drawImage(canvas, 0, 0);
  t.restore();
  return tmp;
}

// Full pipeline: warp -> rotate -> filter. Returns a canvas.
export function processPage(cv, srcCanvas, { quad, filter, rotation = 0, card = false }, maxSide = 2480) {
  const src = cv.imread(srcCanvas);
  let m = warp(cv, src, quad, card, maxSide);
  src.delete();
  const rotate = (code) => { const r = new cv.Mat(); cv.rotate(m, r, code); m.delete(); m = r; };
  if (card && m.rows > m.cols) rotate(cv.ROTATE_90_CLOCKWISE);
  const k = ((rotation % 4) + 4) % 4;
  if (k === 1) rotate(cv.ROTATE_90_CLOCKWISE);
  else if (k === 2) rotate(cv.ROTATE_180);
  else if (k === 3) rotate(cv.ROTATE_90_COUNTERCLOCKWISE);
  const f = applyFilter(cv, m, filter);
  m.delete();
  let canvas = document.createElement('canvas');
  cv.imshow(canvas, f);
  f.delete();
  if (card) canvas = roundCorners(canvas);
  return canvas;
}
