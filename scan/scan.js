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

// Reject degenerate shapes: every interior angle must look like a (perspective) corner.
function plausibleQuad(pts) {
  const q = orderQuad(pts);
  for (let i = 0; i < 4; i++) {
    const a = q[(i + 3) % 4], b = q[i], c = q[(i + 1) % 4];
    const v1x = a.x - b.x, v1y = a.y - b.y, v2x = c.x - b.x, v2y = c.y - b.y;
    const cos = (v1x * v2x + v1y * v2y) / (Math.hypot(v1x, v1y) * Math.hypot(v2x, v2y) || 1);
    const deg = (Math.acos(Math.max(-1, Math.min(1, cos))) * 180) / Math.PI;
    if (deg < 35 || deg > 145) return false;
  }
  return true;
}

function detectAt(cv, canvas, maxSide) {
  const W = canvas.width, H = canvas.height;
  const scale = Math.min(1, maxSide / Math.max(W, H));
  const small = document.createElement('canvas');
  small.width = Math.round(W * scale);
  small.height = Math.round(H * scale);
  small.getContext('2d').drawImage(canvas, 0, 0, small.width, small.height);
  const sw = small.width, sh = small.height;

  const area = sw * sh;
  const mats = [];
  const keep = (m) => { mats.push(m); return m; };
  const cands = [];
  let best = null;

  const consider = (bin) => {
    const contours = new cv.MatVector();
    const hier = new cv.Mat();
    cv.findContours(bin, contours, hier, cv.RETR_LIST, cv.CHAIN_APPROX_SIMPLE);
    for (let i = 0; i < contours.size(); i++) {
      const cnt = contours.get(i);
      const a = cv.contourArea(cnt);
      if (a >= area * 0.1 && a <= area * 0.97) {
        const hull = new cv.Mat();
        cv.convexHull(cnt, hull, false, true);
        const peri = cv.arcLength(hull, true);
        for (const eps of [0.02, 0.03, 0.045, 0.065, 0.09]) {
          const ap = new cv.Mat();
          cv.approxPolyDP(hull, ap, eps * peri, true);
          if (ap.rows === 4) {
            const pts = matToPts(ap);
            const pa = Math.abs(cv.contourArea(ap));
            if (plausibleQuad(pts)) cands.push({ area: pa, pts });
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
  // edge maps get a 1px frame so a page cut off by the photo border still closes
  const frame = (m) => { cv.rectangle(m, new cv.Point(0, 0), new cv.Point(sw - 1, sh - 1), new cv.Scalar(255), 1); return m; };

  try {
    const src = keep(cv.imread(small));
    const k9 = keep(cv.getStructuringElement(cv.MORPH_RECT, new cv.Size(9, 9)));
    const k3 = keep(cv.getStructuringElement(cv.MORPH_RECT, new cv.Size(3, 3)));
    // blur + closing removes the text inside the page so only the outline remains
    const prep = (m) => {
      const out = keep(new cv.Mat());
      cv.GaussianBlur(m, out, new cv.Size(5, 5), 0);
      cv.morphologyEx(out, out, cv.MORPH_CLOSE, k9);
      return out;
    };
    const canny = (m, lo, hi) => {
      const e = keep(new cv.Mat());
      cv.Canny(m, e, lo, hi);
      cv.dilate(e, e, k3);
      return frame(e);
    };

    const gray = keep(new cv.Mat());
    cv.cvtColor(src, gray, cv.COLOR_RGBA2GRAY);
    const closed = prep(gray);
    const med = median(closed);

    // 1) Canny on luminance: adaptive thresholds, then low thresholds for low-contrast scenes
    consider(canny(closed, Math.max(10, 0.5 * med), Math.min(255, Math.max(40, 1.2 * med))));
    consider(canny(closed, 15, 45));

    // 2) Canny on each colour channel, combined (white paper on a light but coloured surface)
    const rgb = keep(new cv.Mat());
    cv.cvtColor(src, rgb, cv.COLOR_RGBA2RGB);
    const chans = keep(new cv.MatVector());
    cv.split(rgb, chans);
    const comb = keep(cv.Mat.zeros(sh, sw, cv.CV_8UC1));
    for (let c = 0; c < 3; c++) {
      const ch = keep(chans.get(c));
      const pc = prep(ch);
      const m = median(pc);
      const e = keep(new cv.Mat());
      cv.Canny(pc, e, Math.max(10, 0.4 * m), Math.min(255, Math.max(30, m)));
      cv.bitwise_or(comb, e, comb);
    }
    cv.dilate(comb, comb, k3);
    consider(frame(comb));

    // 3) Otsu threshold (page lighter than background, and the inverse)
    const th = keep(new cv.Mat());
    cv.threshold(closed, th, 0, 255, cv.THRESH_BINARY + cv.THRESH_OTSU);
    consider(th);
    const inv = keep(new cv.Mat());
    cv.bitwise_not(th, inv);
    consider(inv);

    // 4) Saturation (coloured cards on neutral backgrounds, white paper on coloured ones)
    const hsv = keep(new cv.Mat());
    cv.cvtColor(rgb, hsv, cv.COLOR_RGB2HSV);
    const hs = keep(new cv.MatVector());
    cv.split(hsv, hs);
    const sat = keep(hs.get(1));
    cv.GaussianBlur(sat, sat, new cv.Size(5, 5), 0);
    const sth = keep(new cv.Mat());
    cv.threshold(sat, sth, 0, 255, cv.THRESH_BINARY + cv.THRESH_OTSU);
    consider(sth);
    const sinv = keep(new cv.Mat());
    cv.bitwise_not(sth, sinv);
    consider(sinv);
    best = pickBest(cv, cands, gray, sw, sh);
  } finally {
    mats.forEach((m) => { try { m.delete(); } catch (_) {} });
  }

  if (!best) return null;
  return orderQuad(best.pts.map((p) => ({ x: p.x / scale, y: p.y / scale })));
}

// Scores candidate quads: a page is a big region that differs clearly from what is
// just outside it. Shapes that run along two or more image borders are the photo
// frame itself (or the background around the page), not a page.
function pickBest(cv, cands, gray, sw, sh) {
  const m = 0.02 * Math.max(sw, sh);
  const near = (p) => ({ l: p.x < m, r: p.x > sw - m, t: p.y < m, b: p.y > sh - m });
  const ring = Math.max(5, Math.round(0.035 * Math.min(sw, sh)));
  const kRing = cv.getStructuringElement(cv.MORPH_RECT, new cv.Size(ring * 2 + 1, ring * 2 + 1));
  let best = null;
  const seen = new Set();
  for (const c of cands) {
    const q = orderQuad(c.pts);
    const key = q.map((p) => `${Math.round(p.x / 6)},${Math.round(p.y / 6)}`).join('|');
    if (seen.has(key)) continue;
    seen.add(key);
    let borderEdges = 0;
    for (let i = 0; i < 4; i++) {
      const a = near(q[i]), b = near(q[(i + 1) % 4]);
      if ((a.l && b.l) || (a.r && b.r) || (a.t && b.t) || (a.b && b.b)) borderEdges++;
    }
    if (borderEdges >= 2) continue;
    const mask = cv.Mat.zeros(sh, sw, cv.CV_8UC1);
    const poly = cv.matFromArray(4, 1, cv.CV_32SC2, q.flatMap((p) => [Math.round(p.x), Math.round(p.y)]));
    const polys = new cv.MatVector();
    polys.push_back(poly);
    cv.fillPoly(mask, polys, new cv.Scalar(255));
    const outer = new cv.Mat();
    cv.dilate(mask, outer, kRing);
    cv.subtract(outer, mask, outer);
    const inside = cv.mean(gray, mask)[0];
    const outside = cv.countNonZero(outer) ? cv.mean(gray, outer)[0] : inside;
    mask.delete(); outer.delete(); poly.delete(); polys.delete();
    const contrast = Math.abs(inside - outside);
    const score = (c.area / (sw * sh)) * (0.25 + contrast / 40);
    if (contrast >= 8 && (!best || score > best.score)) best = { score, pts: q };
  }
  kRing.delete();
  return best;
}

export function detectQuad(cv, canvas) {
  return detectAt(cv, canvas, 640) || detectAt(cv, canvas, 1000);
}

// ---------- perspective + filters ----------

export const CARD_MM = { w: 85.6, h: 53.98 };
const CARD_PX_W = 1600;
const CARD_PX_H = Math.round(CARD_PX_W * CARD_MM.h / CARD_MM.w);

// For cards the output is always landscape at real proportions. Rotation is done by
// changing which photo corner maps to the top-left, so every 90° step stays landscape.
function warp(cv, srcMat, quad, card, maxSide, rotation = 0) {
  let [tl, tr, br, bl] = quad;
  let w = Math.max(dist(tl, tr), dist(bl, br));
  let h = Math.max(dist(tl, bl), dist(tr, br));
  if (card) {
    const base = w >= h ? 0 : 3; // card photographed upright: turn so the long side is horizontal
    const k = (((base - rotation) % 4) + 4) % 4;
    [tl, tr, br, bl] = [0, 1, 2, 3].map((i) => quad[(i + k) % 4]);
    w = CARD_PX_W;
    h = CARD_PX_H;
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

// Three looks: 'auto' (Melhorado), 'gray' (P&B) and 'original'.
// Documents: paper flattened to white (shadows removed) = the "scanned" look.
// Cards: auto levels only, so the card's own colours survive.
export const FILTER_KEYS = ['auto', 'gray', 'original'];
export function normalizeFilter(f) {
  if (f === 'doc') return 'auto';
  if (f === 'bw') return 'gray';
  return FILTER_KEYS.includes(f) ? f : 'auto';
}

function flattenColor(cv, rgba) {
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

function applyFilter(cv, rgba, filter, card) {
  filter = normalizeFilter(filter);
  if (filter === 'original') return rgba.clone();
  if (filter === 'auto') return card ? autoLevels(cv, rgba) : flattenColor(cv, rgba);
  // 'gray'
  if (card) {
    const lv = autoLevels(cv, rgba);
    const g = new cv.Mat();
    cv.cvtColor(lv, g, cv.COLOR_RGBA2GRAY);
    lv.delete();
    return g;
  }
  const gray = new cv.Mat();
  cv.cvtColor(rgba, gray, cv.COLOR_RGBA2GRAY);
  const flat = flatten(cv, gray);
  gray.delete();
  flat.convertTo(flat, -1, 1.2, -40);
  return flat;
}

// contrast: -50..50 (0 = unchanged). Applied to colour channels only (alpha untouched).
function applyContrast(mat, contrast) {
  const c = Math.max(-50, Math.min(50, Number(contrast) || 0));
  if (!c) return;
  const a = c > 0 ? 1 + c / 40 : 1 + c / 70;
  const lut = new Uint8ClampedArray(256);
  for (let v = 0; v < 256; v++) lut[v] = (v - 128) * a + 128;
  const d = mat.data;
  const ch = mat.channels();
  if (ch === 1) { for (let i = 0; i < d.length; i++) d[i] = lut[d[i]]; return; }
  for (let i = 0; i < d.length; i += ch) { d[i] = lut[d[i]]; d[i + 1] = lut[d[i + 1]]; d[i + 2] = lut[d[i + 2]]; }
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

// Full pipeline: warp -> rotate -> filter -> contrast. Returns a canvas.
export function processPage(cv, srcCanvas, { quad, filter, rotation = 0, card = false, contrast = 0 }, maxSide = 2480) {
  const src = cv.imread(srcCanvas);
  let m = warp(cv, src, quad, card, maxSide, rotation);
  src.delete();
  if (!card) {
    const rotate = (code) => { const r = new cv.Mat(); cv.rotate(m, r, code); m.delete(); m = r; };
    const k = ((rotation % 4) + 4) % 4;
    if (k === 1) rotate(cv.ROTATE_90_CLOCKWISE);
    else if (k === 2) rotate(cv.ROTATE_180);
    else if (k === 3) rotate(cv.ROTATE_90_COUNTERCLOCKWISE);
  }
  const f = applyFilter(cv, m, filter, card);
  m.delete();
  applyContrast(f, contrast);
  let canvas = document.createElement('canvas');
  cv.imshow(canvas, f);
  f.delete();
  if (card) canvas = roundCorners(canvas);
  return canvas;
}
