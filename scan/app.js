import {
  loadCV, fileToCanvas, blobToCanvas, canvasToBlob, detectQuad, fullQuad, orderQuad, processPage, CARD_MM,
} from './scan.js';
import { buildPdf, MM } from './pdf.js';
import * as store from './store.js';

const $ = (s) => document.querySelector(s);
const A4 = { w: 210, h: 297 };
const CC_GAP = 10; // mm between front and back
const CC_X = (A4.w - CARD_MM.w) / 2;
const CC_Y1 = (A4.h - (CARD_MM.h * 2 + CC_GAP)) / 2;
const CC_Y2 = CC_Y1 + CARD_MM.h + CC_GAP;

const FILTERS = [
  ['doc', 'Documento'],
  ['auto', 'Melhorado'],
  ['gray', 'Cinzento'],
  ['bw', 'P&B'],
  ['original', 'Original'],
];
const SIDE_LABEL = { front: 'Frente', back: 'Verso' };

const state = { mode: 'doc', pages: [], front: null, back: null };
let pendingTarget = 'doc';

// ---------------- helpers ----------------

const uid = () => (crypto.randomUUID ? crypto.randomUUID() : `${Date.now()}-${Math.random().toString(36).slice(2)}`);
// lets the busy overlay paint before heavy work (timeout fallback: rAF pauses in hidden tabs)
const nextFrame = () => new Promise((r) => {
  let done = false;
  const go = () => { if (!done) { done = true; setTimeout(r, 0); } };
  requestAnimationFrame(go);
  setTimeout(go, 60);
});
const isTouch = matchMedia('(pointer: coarse)').matches;

const urls = new Map();
function urlFor(p) {
  if (!urls.has(p.id)) urls.set(p.id, URL.createObjectURL(p.out));
  return urls.get(p.id);
}
function dropUrl(id) {
  const u = urls.get(id);
  if (u) { URL.revokeObjectURL(u); urls.delete(id); }
}

function busy(text) {
  const b = $('#busy');
  if (text === false) { b.hidden = true; return; }
  $('#busy-text').textContent = text || '';
  b.hidden = false;
}

let toastTimer;
function toast(msg) {
  const t = $('#toast');
  t.textContent = msg;
  t.hidden = false;
  clearTimeout(toastTimer);
  toastTimer = setTimeout(() => { t.hidden = true; }, 3200);
}

function stamp() {
  const d = new Date();
  const p = (n) => String(n).padStart(2, '0');
  return `${d.getFullYear()}-${p(d.getMonth() + 1)}-${p(d.getDate())}_${p(d.getHours())}${p(d.getMinutes())}`;
}

const safe = async (fn) => { try { return await fn(); } catch (e) { console.warn(e); return undefined; } };

// ---------------- modal ----------------

function openModal(build) {
  const m = $('#modal');
  m.innerHTML = '<div class="modal-box"></div>';
  m.hidden = false;
  const box = m.firstChild;
  const close = () => { m.hidden = true; m.innerHTML = ''; m.onclick = null; };
  m.onclick = (e) => { if (e.target === m) close(); };
  build(box, close);
  return close;
}

function addButton(box, label, cls, onClick) {
  const b = document.createElement('button');
  b.className = `opt ${cls || ''}`;
  b.textContent = label;
  b.onclick = onClick;
  box.appendChild(b);
  return b;
}

// options: [{label, action, danger, primary}] — action runs synchronously inside the
// click handler, which keeps the user gesture (needed to open the camera / share sheet).
function choose(title, options, subtitle) {
  openModal((box, close) => {
    const h = document.createElement('h3');
    h.textContent = title;
    box.appendChild(h);
    if (subtitle) {
      const p = document.createElement('p');
      p.textContent = subtitle;
      box.appendChild(p);
    }
    for (const o of options.filter(Boolean)) {
      addButton(box, o.label, o.danger ? 'danger' : o.primary ? 'primary' : '', () => { close(); o.action(); });
    }
    addButton(box, 'Cancelar', 'cancel', close);
  });
}

// ---------------- persistence ----------------

const saveOrder = () => safe(() => store.setMeta('order', state.pages.map((p) => p.id)));

async function restore() {
  const all = (await safe(() => store.allPages())) || [];
  const order = (await safe(() => store.getMeta('order'))) || [];
  const mode = await safe(() => store.getMeta('mode'));
  const byId = new Map(all.map((p) => [p.id, p]));
  state.pages = order.map((id) => byId.get(id)).filter((p) => p && p.kind === 'doc');
  for (const p of all) if (p.kind === 'doc' && !order.includes(p.id)) state.pages.push(p);
  state.front = all.find((p) => p.kind === 'front') || null;
  state.back = all.find((p) => p.kind === 'back') || null;
  if (mode === 'doc' || mode === 'cc') state.mode = mode;
}

// ---------------- rendering ----------------

function render() {
  $('#home-view').hidden = state.mode !== 'doc';
  $('#cc-view').hidden = state.mode !== 'cc';
  renderPages();
  renderCC();
}

// mode: 'doc' = home, 'cc' = Cartão de Cidadão screen. Uses history so the
// Android back button / swipe-back returns to the home screen.
function showView(mode, push = true) {
  if (mode === state.mode) return;
  state.mode = mode;
  safe(() => store.setMeta('mode', mode));
  if (push && mode === 'cc') history.pushState({ view: 'cc' }, '', '#cc');
  render();
  window.scrollTo(0, 0);
}

function renderPages() {
  const el = $('#pages');
  el.innerHTML = '';
  const n = state.pages.length;
  $('#doc-section').hidden = n === 0;
  $('#doc-count').textContent = n;
  state.pages.forEach((p, i) => {
    const b = document.createElement('button');
    b.className = 'page';
    const img = document.createElement('img');
    img.alt = `Página ${i + 1}`;
    img.src = urlFor(p);
    const n = document.createElement('span');
    n.className = 'num';
    n.textContent = i + 1;
    b.append(img, n);
    b.onclick = () => pageMenu(p);
    el.appendChild(b);
  });
}

function renderCC() {
  for (const side of ['front', 'back']) {
    const slot = $(`#slot-${side}`);
    const p = state[side];
    slot.classList.toggle('filled', !!p);
    slot.innerHTML = '';
    if (p) {
      const img = document.createElement('img');
      img.alt = SIDE_LABEL[side];
      img.src = urlFor(p);
      slot.appendChild(img);
    } else {
      slot.innerHTML = `<b>${SIDE_LABEL[side]}</b><small>Tocar para adicionar</small>`;
    }
    const st = $(`#state-${side}`);
    st.textContent = p ? 'Adicionado' : 'Por adicionar';
    st.classList.toggle('ok', !!p);
  }
  const has = !!(state.front || state.back);
  $('#cc-export').disabled = !has;
  $('#cc-clear').disabled = !has;
}

function layoutA4() {
  const pct = (v, total) => `${(v / total) * 100}%`;
  for (const [side, y] of [['front', CC_Y1], ['back', CC_Y2]]) {
    const s = $(`#slot-${side}`).style;
    s.left = pct(CC_X, A4.w);
    s.width = pct(CARD_MM.w, A4.w);
    s.top = pct(y, A4.h);
    s.height = pct(CARD_MM.h, A4.h);
  }
}

// ---------------- adding images ----------------

function pick(kind, target) {
  pendingTarget = target;
  (kind === 'camera' ? $('#in-camera') : $('#in-import')).click();
}

async function onFiles(e) {
  const files = [...e.target.files];
  const fromCamera = e.target.id === 'in-camera';
  e.target.value = '';
  if (files.length) await addFiles(files, pendingTarget, fromCamera);
}

async function getCV() {
  busy('A preparar a deteção…');
  try {
    // returns { cv }: the OpenCV module is "thenable", returning it bare from an
    // async function would make the promise never settle
    return await loadCV();
  } catch (err) {
    toast('Não foi possível carregar o motor de imagem. Abre a app uma vez com internet.');
    throw err;
  } finally {
    busy(false);
  }
}

async function addFiles(files, target, fromCamera) {
  let cv;
  try { ({ cv } = await getCV()); } catch (_) { return; }
  try {
    if (target === 'doc') {
      if (files.length === 1) {
        busy('A detetar cantos…');
        await nextFrame();
        const src = await fileToCanvas(files[0]);
        const quad = detectQuad(cv, src) || fullQuad(src);
        busy(false);
        const res = await openEditor(cv, { src, quad, filter: 'doc', rotation: 0, card: false, allowAnother: fromCamera });
        if (res) await savePage(cv, { kind: 'doc', src, ...res });
      } else {
        for (let i = 0; i < files.length; i++) {
          busy(`A processar ${i + 1} de ${files.length}…`);
          await nextFrame();
          const src = await fileToCanvas(files[i]);
          const quad = detectQuad(cv, src) || fullQuad(src);
          await savePage(cv, { kind: 'doc', src, quad, filter: 'doc', rotation: 0 });
        }
        toast(`${files.length} páginas adicionadas. Toca numa para ajustar.`);
      }
    } else {
      // Cartão de Cidadão: one file → chosen side (with editor); two files → front + back
      const sides = files.length >= 2 ? ['front', 'back'] : [target];
      for (let i = 0; i < sides.length; i++) {
        busy('A detetar o cartão…');
        await nextFrame();
        const src = await fileToCanvas(files[i]);
        const quad = detectQuad(cv, src) || fullQuad(src);
        if (sides.length === 1) {
          busy(false);
          const res = await openEditor(cv, { src, quad, filter: 'auto', rotation: 0, card: true, side: sides[i] });
          if (res) await savePage(cv, { kind: sides[i], src, ...res });
        } else {
          await savePage(cv, { kind: sides[i], src, quad, filter: 'auto', rotation: 0 });
        }
      }
    }
  } catch (err) {
    console.error(err);
    toast(`Erro: ${err.message || err}`);
  } finally {
    busy(false);
  }
}

async function savePage(cv, { kind, src, srcBlob, quad, filter, rotation, id }) {
  busy('A guardar…');
  await nextFrame();
  const card = kind !== 'doc';
  const outCanvas = processPage(cv, src, { quad, filter, rotation, card });
  const out = await canvasToBlob(outCanvas, 0.92);
  const page = {
    id: id || uid(),
    kind,
    src: srcBlob || (await canvasToBlob(src, 0.9)),
    quad, filter, rotation,
    out, w: outCanvas.width, h: outCanvas.height,
  };
  dropUrl(page.id);
  if (kind === 'doc') {
    const i = state.pages.findIndex((p) => p.id === page.id);
    if (i >= 0) state.pages[i] = page; else state.pages.push(page);
    saveOrder();
  } else {
    const old = state[kind];
    if (old && old.id !== page.id) { dropUrl(old.id); safe(() => store.deletePage(old.id)); }
    state[kind] = page;
  }
  const ok = await safe(() => store.putPage(page).then(() => true));
  if (!ok) console.warn('Não foi possível guardar localmente');
  busy(false);
  render();
  return page;
}

async function editPage(p) {
  let cv;
  try { ({ cv } = await getCV()); } catch (_) { return; }
  busy('A abrir…');
  const src = await blobToCanvas(p.src);
  busy(false);
  const res = await openEditor(cv, {
    src, quad: p.quad, filter: p.filter, rotation: p.rotation, card: p.kind !== 'doc', side: p.kind,
  });
  if (res) await savePage(cv, { kind: p.kind, src, srcBlob: p.src, id: p.id, ...res });
}

function removePage(p) {
  dropUrl(p.id);
  safe(() => store.deletePage(p.id));
  if (p.kind === 'doc') {
    state.pages = state.pages.filter((x) => x.id !== p.id);
    saveOrder();
  } else {
    state[p.kind] = null;
  }
  render();
}

function movePage(p, delta) {
  const i = state.pages.indexOf(p);
  const j = i + delta;
  if (i < 0 || j < 0 || j >= state.pages.length) return;
  [state.pages[i], state.pages[j]] = [state.pages[j], state.pages[i]];
  saveOrder();
  render();
}

function pageMenu(p) {
  const i = state.pages.indexOf(p);
  const n = state.pages.length;
  choose(`Página ${i + 1} de ${n}`, [
    { label: 'Editar (cantos e filtro)', action: () => editPage(p) },
    i > 0 && { label: '← Mover para antes', action: () => movePage(p, -1) },
    i < n - 1 && { label: 'Mover para depois →', action: () => movePage(p, 1) },
    i > 0 && { label: 'Mover para o início', action: () => { state.pages.splice(i, 1); state.pages.unshift(p); saveOrder(); render(); } },
    { label: 'Apagar página', danger: true, action: () => removePage(p) },
  ]);
}

function slotMenu(side) {
  const p = state[side];
  const label = SIDE_LABEL[side];
  if (!p) {
    choose(label, [
      { label: 'Tirar foto', action: () => pick('camera', side) },
      { label: 'Importar imagem', action: () => pick('import', side) },
    ]);
  } else {
    choose(label, [
      { label: 'Editar (cantos e filtro)', action: () => editPage(p) },
      { label: 'Substituir com foto', action: () => pick('camera', side) },
      { label: 'Substituir com imagem', action: () => pick('import', side) },
      { label: 'Remover', danger: true, action: () => removePage(p) },
    ]);
  }
}


// ---------------- editor ----------------

function drawRegion(ctx, src, sx, sy, sw, sh, dw, dh) {
  const x0 = Math.max(0, sx), y0 = Math.max(0, sy);
  const x1 = Math.min(src.width, sx + sw), y1 = Math.min(src.height, sy + sh);
  if (x1 <= x0 || y1 <= y0) return;
  const kx = dw / sw, ky = dh / sh;
  ctx.drawImage(src, x0, y0, x1 - x0, y1 - y0, (x0 - sx) * kx, (y0 - sy) * ky, (x1 - x0) * kx, (y1 - y0) * ky);
}

function openEditor(cv, { src, quad, filter, rotation, card, allowAnother, side }) {
  return new Promise((resolve) => {
    const ed = $('#editor');
    const stage = $('#ed-stage');
    const frame = $('#ed-frame');
    const cnv = $('#ed-canvas');
    const svg = $('#ed-svg');
    const loupe = $('#ed-loupe');
    const result = $('#ed-result');
    const spin = $('#ed-spin');
    const W = src.width, H = src.height;
    const NS = 'http://www.w3.org/2000/svg';

    let q = quad.map((p) => ({ ...p }));
    let f = filter;
    let rot = rotation || 0;
    let step = 'crop';
    let scale = 1;
    let active = -1;
    let off = { x: 0, y: 0 };
    let previewToken = 0;

    ed.hidden = false;
    document.body.classList.add('noscroll');
    svg.setAttribute('viewBox', `0 0 ${W} ${H}`);

    // --- crop view ---
    function layout() {
      const r = stage.getBoundingClientRect();
      const pad = 26;
      scale = Math.min((r.width - 2 * pad) / W, (r.height - 2 * pad) / H);
      frame.style.width = `${W * scale}px`;
      frame.style.height = `${H * scale}px`;
      const dpr = window.devicePixelRatio || 1;
      cnv.width = Math.max(1, Math.round(W * scale * dpr));
      cnv.height = Math.max(1, Math.round(H * scale * dpr));
      const ctx = cnv.getContext('2d');
      ctx.imageSmoothingQuality = 'high';
      ctx.drawImage(src, 0, 0, cnv.width, cnv.height);
      drawQuad();
    }

    function drawQuad() {
      const pts = q.map((p) => `${p.x},${p.y}`).join(' ');
      const rr = 11 / scale;
      svg.innerHTML =
        `<path class="mask" d="M0 0H${W}V${H}H0Z M${q.map((p) => `${p.x} ${p.y}`).join(' L')} Z"/>` +
        `<polygon class="edge" points="${pts}"/>` +
        q.map((p, i) => `<circle class="handle${i === active ? ' active' : ''}" cx="${p.x}" cy="${p.y}" r="${rr}"/>`).join('');
    }

    function toSrc(e) {
      const r = svg.getBoundingClientRect();
      return { x: (e.clientX - r.left) / scale, y: (e.clientY - r.top) / scale };
    }

    function drawLoupe() {
      if (active < 0) return;
      const c = q[active];
      const L = 120, z = 3;
      const dpr = window.devicePixelRatio || 1;
      loupe.width = L * dpr;
      loupe.height = L * dpr;
      const ctx = loupe.getContext('2d');
      ctx.fillStyle = '#111';
      ctx.fillRect(0, 0, loupe.width, loupe.height);
      const R = L / (2 * scale * z);
      drawRegion(ctx, src, c.x - R, c.y - R, 2 * R, 2 * R, loupe.width, loupe.height);
      ctx.save();
      ctx.scale(dpr, dpr);
      ctx.translate(L / 2, L / 2);
      ctx.scale(scale * z, scale * z);
      ctx.translate(-c.x, -c.y);
      ctx.beginPath();
      q.forEach((p, i) => (i ? ctx.lineTo(p.x, p.y) : ctx.moveTo(p.x, p.y)));
      ctx.closePath();
      ctx.lineWidth = 2 / (scale * z);
      ctx.strokeStyle = '#3b82f6';
      ctx.stroke();
      ctx.restore();
      ctx.save();
      ctx.scale(dpr, dpr);
      ctx.strokeStyle = '#fff';
      ctx.lineWidth = 1;
      ctx.beginPath();
      ctx.moveTo(L / 2 - 8, L / 2); ctx.lineTo(L / 2 + 8, L / 2);
      ctx.moveTo(L / 2, L / 2 - 8); ctx.lineTo(L / 2, L / 2 + 8);
      ctx.stroke();
      ctx.restore();
      // position: above the finger, or below when near the top
      const st = stage.getBoundingClientRect();
      const fr = frame.getBoundingClientRect();
      const px = fr.left - st.left + c.x * scale;
      const py = fr.top - st.top + c.y * scale;
      let lx = px - L / 2;
      let ly = py - L - 46;
      if (ly < 6) ly = py + 46;
      lx = Math.max(6, Math.min(st.width - L - 6, lx));
      loupe.style.left = `${lx}px`;
      loupe.style.top = `${ly}px`;
      loupe.hidden = false;
    }

    function onDown(e) {
      if (step !== 'crop') return;
      const p = toSrc(e);
      let best = -1, bd = Infinity;
      q.forEach((c, i) => {
        const d = Math.hypot(c.x - p.x, c.y - p.y) * scale;
        if (d < bd) { bd = d; best = i; }
      });
      if (bd > 48) return;
      active = best;
      off = { x: q[best].x - p.x, y: q[best].y - p.y };
      stage.setPointerCapture(e.pointerId);
      e.preventDefault();
      drawQuad();
      drawLoupe();
    }
    function onMove(e) {
      if (active < 0) return;
      const p = toSrc(e);
      q[active] = {
        x: Math.max(0, Math.min(W, p.x + off.x)),
        y: Math.max(0, Math.min(H, p.y + off.y)),
      };
      drawQuad();
      drawLoupe();
    }
    function onUp() {
      if (active < 0) return;
      active = -1;
      loupe.hidden = true;
      drawQuad();
    }

    // --- filter view ---
    function renderFilters() {
      const box = $('#ed-filters');
      box.innerHTML = '';
      for (const [key, label] of FILTERS) {
        const b = document.createElement('button');
        b.className = `chip${key === f ? ' active' : ''}`;
        b.textContent = label;
        b.onclick = () => { f = key; renderFilters(); preview(); };
        box.appendChild(b);
      }
    }

    async function preview() {
      const token = ++previewToken;
      spin.hidden = false;
      await nextFrame();
      if (token !== previewToken) return;
      try {
        const out = processPage(cv, src, { quad: q, filter: f, rotation: rot, card }, 1400);
        if (token !== previewToken) return;
        result.width = out.width;
        result.height = out.height;
        result.getContext('2d').drawImage(out, 0, 0);
        result.hidden = false;
      } catch (err) {
        console.error(err);
        toast('Não foi possível processar. Ajusta os cantos.');
      } finally {
        if (token === previewToken) spin.hidden = true;
      }
    }

    function setStep(s) {
      step = s;
      const crop = s === 'crop';
      frame.hidden = !crop;
      result.hidden = true;
      loupe.hidden = true;
      $('#ed-tools-crop').hidden = !crop;
      $('#ed-tools-filter').hidden = crop;
      $('#ed-left').textContent = crop ? 'Cancelar' : 'Voltar';
      $('#ed-right').textContent = crop ? 'Seguinte' : 'Guardar';
      const prefix = card ? `${SIDE_LABEL[side] || 'Cartão'} · ` : '';
      $('#ed-title').textContent = prefix + (crop ? 'Ajustar cantos' : 'Filtro');
      $('#ed-rotl').hidden = card;
      $('#ed-rotr').textContent = card ? 'Rodar 180°' : 'Rodar ⟳';
      $('#ed-another').hidden = crop || !allowAnother;
      if (crop) { spin.hidden = true; layout(); } else { renderFilters(); preview(); }
    }

    function finish(value) {
      ed.hidden = true;
      document.body.classList.remove('noscroll');
      stage.removeEventListener('pointerdown', onDown);
      stage.removeEventListener('pointermove', onMove);
      stage.removeEventListener('pointerup', onUp);
      stage.removeEventListener('pointercancel', onUp);
      window.removeEventListener('resize', onResize);
      window.removeEventListener('keydown', onKey);
      for (const id of ['ed-left', 'ed-right', 'ed-auto', 'ed-full', 'ed-rotl', 'ed-rotr', 'ed-another']) $(`#${id}`).onclick = null;
      svg.innerHTML = '';
      previewToken++;
      resolve(value);
    }

    const onResize = () => { if (step === 'crop') layout(); };
    const onKey = (e) => {
      if (e.key === 'Escape') $('#ed-left').click();
      else if (e.key === 'Enter') $('#ed-right').click();
    };

    stage.addEventListener('pointerdown', onDown);
    stage.addEventListener('pointermove', onMove);
    stage.addEventListener('pointerup', onUp);
    stage.addEventListener('pointercancel', onUp);
    window.addEventListener('resize', onResize);
    window.addEventListener('keydown', onKey);

    $('#ed-left').onclick = () => (step === 'crop' ? finish(null) : setStep('crop'));
    $('#ed-right').onclick = () => {
      if (step === 'crop') { q = orderQuad(q); setStep('filter'); } else finish({ quad: q, filter: f, rotation: rot });
    };
    $('#ed-auto').onclick = () => {
      const d = detectQuad(cv, src);
      if (d) { q = d; drawQuad(); } else toast('Não encontrei os cantos. Ajusta-os à mão.');
    };
    $('#ed-full').onclick = () => { q = fullQuad(src); drawQuad(); };
    $('#ed-rotl').onclick = () => { rot = (rot + 3) % 4; preview(); };
    $('#ed-rotr').onclick = () => { rot = (rot + (card ? 2 : 1)) % 4; preview(); };
    $('#ed-another').onclick = () => {
      // open the camera inside the tap (user gesture), then save this page
      pendingTarget = 'doc';
      $('#in-camera').click();
      finish({ quad: q, filter: f, rotation: rot });
    };

    setStep('crop');
  });
}

// ---------------- export ----------------

async function jpegData(page, quality) {
  if (quality === 'high') {
    return { data: new Uint8Array(await page.out.arrayBuffer()), pxW: page.w, pxH: page.h };
  }
  const maxSide = page.kind === 'doc' ? 1700 : 1000;
  const c = await blobToCanvas(page.out, maxSide);
  const b = await canvasToBlob(c, 0.72);
  return { data: new Uint8Array(await b.arrayBuffer()), pxW: c.width, pxH: c.height };
}

async function buildDocPdf({ pageSize, quality }) {
  const pages = [];
  for (const p of state.pages) {
    const img = await jpegData(p, quality);
    let pw, ph, x, y, w, h;
    if (pageSize === 'a4') {
      const land = img.pxW > img.pxH;
      pw = land ? A4.h : A4.w;
      ph = land ? A4.w : A4.h;
      const s = Math.min(pw / img.pxW, ph / img.pxH);
      w = img.pxW * s; h = img.pxH * s;
      x = (pw - w) / 2; y = (ph - h) / 2;
    } else {
      if (img.pxW <= img.pxH) { pw = A4.w; ph = (A4.w * img.pxH) / img.pxW; } else { ph = A4.w; pw = (A4.w * img.pxW) / img.pxH; }
      x = 0; y = 0; w = pw; h = ph;
    }
    pages.push({ w: pw * MM, h: ph * MM, images: [{ ...img, x: x * MM, y: y * MM, w: w * MM, h: h * MM }] });
  }
  return buildPdf(pages);
}

async function buildCcPdf({ quality }) {
  const images = [];
  for (const [side, y] of [['front', CC_Y1], ['back', CC_Y2]]) {
    const p = state[side];
    if (!p) continue;
    const img = await jpegData(p, quality);
    images.push({ ...img, x: CC_X * MM, y: y * MM, w: CARD_MM.w * MM, h: CARD_MM.h * MM });
  }
  return buildPdf([{ w: A4.w * MM, h: A4.h * MM, images }]);
}

async function buildCcJpeg({ quality }) {
  const dpi = quality === 'high' ? 300 : 200;
  const px = (mm) => Math.round((mm / 25.4) * dpi);
  const c = document.createElement('canvas');
  c.width = px(A4.w);
  c.height = px(A4.h);
  const ctx = c.getContext('2d');
  ctx.fillStyle = '#fff';
  ctx.fillRect(0, 0, c.width, c.height);
  ctx.imageSmoothingQuality = 'high';
  for (const [side, y] of [['front', CC_Y1], ['back', CC_Y2]]) {
    const p = state[side];
    if (!p) continue;
    const img = await blobToCanvas(p.out);
    ctx.drawImage(img, px(CC_X), px(y), px(CARD_MM.w), px(CARD_MM.h));
  }
  return canvasToBlob(c, quality === 'high' ? 0.92 : 0.78);
}

async function doExport(opts) {
  busy('A gerar…');
  await nextFrame();
  try {
    const files = [];
    const t = stamp();
    if (state.mode === 'doc') {
      if (opts.format === 'pdf') {
        files.push(new File([await buildDocPdf(opts)], `scan_${t}.pdf`, { type: 'application/pdf' }));
      } else {
        for (let i = 0; i < state.pages.length; i++) {
          const { data } = await jpegData(state.pages[i], opts.quality);
          const name = state.pages.length > 1 ? `scan_${t}_${String(i + 1).padStart(2, '0')}.jpg` : `scan_${t}.jpg`;
          files.push(new File([data], name, { type: 'image/jpeg' }));
        }
      }
    } else if (opts.format === 'pdf') {
      files.push(new File([await buildCcPdf(opts)], `cartao-cidadao_${t}.pdf`, { type: 'application/pdf' }));
    } else {
      files.push(new File([await buildCcJpeg(opts)], `cartao-cidadao_${t}.jpg`, { type: 'image/jpeg' }));
    }
    busy(false);
    showResult(files);
  } catch (err) {
    console.error(err);
    busy(false);
    toast(`Erro ao exportar: ${err.message || err}`);
  }
}

function download(file) {
  const a = document.createElement('a');
  const url = URL.createObjectURL(file);
  a.href = url;
  a.download = file.name;
  document.body.appendChild(a);
  a.click();
  a.remove();
  setTimeout(() => URL.revokeObjectURL(url), 60000);
}

function fmtSize(bytes) {
  return bytes > 1024 * 1024 ? `${(bytes / 1024 / 1024).toFixed(1).replace('.', ',')} MB` : `${Math.round(bytes / 1024)} KB`;
}

function showResult(files) {
  const total = files.reduce((s, f) => s + f.size, 0);
  const canShare = !!(navigator.canShare && navigator.canShare({ files }));
  const title = files.length === 1 ? files[0].name : `${files.length} imagens`;
  openModal((box, close) => {
    box.innerHTML = `<h3></h3><p>${fmtSize(total)}</p>`;
    box.querySelector('h3').textContent = title;
    const share = () => navigator.share({ files }).catch((e) => { if (e.name !== 'AbortError') toast('Não foi possível partilhar.'); });
    const dl = async () => {
      for (const f of files) { download(f); if (files.length > 1) await new Promise((r) => setTimeout(r, 350)); }
    };
    if (canShare && isTouch) {
      addButton(box, 'Partilhar / Guardar…', 'primary', () => { share(); close(); });
      addButton(box, 'Descarregar', '', () => { dl(); close(); });
    } else {
      addButton(box, files.length > 1 ? 'Descarregar todas' : 'Descarregar', 'primary', () => { dl(); close(); });
      if (canShare) addButton(box, 'Partilhar…', '', () => { share(); close(); });
    }
    addButton(box, 'Fechar', 'cancel', close);
  });
}

function segField(box, label, name, options, value) {
  const l = document.createElement('label');
  l.className = 'field';
  l.textContent = label;
  box.appendChild(l);
  const seg = document.createElement('div');
  seg.className = 'seg';
  seg.dataset.name = name;
  for (const [v, text] of options) {
    const b = document.createElement('button');
    b.textContent = text;
    b.dataset.value = v;
    b.classList.toggle('active', v === value);
    b.onclick = () => { seg.querySelectorAll('button').forEach((x) => x.classList.toggle('active', x === b)); seg.dispatchEvent(new Event('change')); };
    seg.appendChild(b);
  }
  box.appendChild(seg);
  return seg;
}
const segValue = (seg) => seg.querySelector('.active').dataset.value;

function openExport() {
  const doc = state.mode === 'doc';
  if (doc && !state.pages.length) return toast('Adiciona pelo menos uma página.');
  if (!doc && !state.front && !state.back) return toast('Adiciona a frente e o verso.');
  const saved = JSON.parse(localStorageGet('exportOpts') || '{}');
  openModal((box, close) => {
    const h = document.createElement('h3');
    h.textContent = doc ? `Exportar ${state.pages.length} página${state.pages.length > 1 ? 's' : ''}` : 'Exportar Cartão de Cidadão';
    box.appendChild(h);
    if (!doc && !(state.front && state.back)) {
      const p = document.createElement('p');
      p.textContent = `Atenção: falta ${state.front ? 'o verso' : 'a frente'}.`;
      box.appendChild(p);
    }
    const fmt = segField(box, 'Formato', 'format', [['pdf', 'PDF'], ['jpg', 'JPEG']], saved.format || 'pdf');
    let size = null;
    if (doc) {
      size = segField(box, 'Página do PDF', 'pageSize', [['a4', 'A4'], ['fit', 'Tamanho da imagem']], saved.pageSize || 'a4');
      const sync = () => { size.style.opacity = segValue(fmt) === 'pdf' ? 1 : 0.4; };
      fmt.addEventListener('change', sync);
      sync();
    }
    const q = segField(box, 'Qualidade', 'quality', [['high', 'Alta'], ['compact', 'Compacta']], saved.quality || 'high');
    const sp = document.createElement('div');
    sp.style.height = '6px';
    box.appendChild(sp);
    addButton(box, 'Exportar', 'primary', () => {
      const opts = { format: segValue(fmt), quality: segValue(q), pageSize: size ? segValue(size) : 'a4' };
      localStorageSet('exportOpts', JSON.stringify(opts));
      close();
      doExport(opts);
    });
    addButton(box, 'Cancelar', 'cancel', close);
  });
}

function localStorageGet(k) { try { return localStorage.getItem(k); } catch (_) { return null; } }
function localStorageSet(k, v) { try { localStorage.setItem(k, v); } catch (_) { /* ignore */ } }

function clearAll() {
  const doc = state.mode === 'doc';
  choose(doc ? 'Apagar todas as páginas?' : 'Apagar frente e verso?', [
    {
      label: 'Apagar tudo',
      danger: true,
      action: () => {
        if (doc) { [...state.pages].forEach(removePage); } else { ['front', 'back'].forEach((s) => state[s] && removePage(state[s])); }
      },
    },
  ], 'Esta ação não pode ser desfeita.');
}

// ---------------- init ----------------

// ---------------- install guide ----------------

const isStandalone = () =>
  matchMedia('(display-mode: standalone)').matches || window.navigator.standalone === true;

function detectOS() {
  const ua = navigator.userAgent;
  if (/Android/.test(ua)) return 'android';
  const iPadOS = navigator.platform === 'MacIntel' && navigator.maxTouchPoints > 1;
  if (/iPhone|iPad|iPod/.test(ua) || iPadOS) return 'ios';
  if (/Mac/.test(ua)) return 'mac';
  return 'pc';
}

function setupInstall() {
  const tabs = document.querySelectorAll('.os-tabs button');
  const select = (os) => {
    tabs.forEach((b) => b.classList.toggle('active', b.dataset.os === os));
    document.querySelectorAll('.steps').forEach((ol) => { ol.hidden = ol.dataset.os !== os; });
  };
  tabs.forEach((b) => { b.onclick = () => select(b.dataset.os); });
  select(detectOS());
  if (isStandalone()) $('#installed-note').hidden = false;

  // Chrome / Edge / Android: offer a one-tap install button when the browser allows it
  let deferred = null;
  window.addEventListener('beforeinstallprompt', (e) => {
    e.preventDefault();
    deferred = e;
    $('#install-btn').hidden = false;
  });
  $('#install-btn').onclick = async () => {
    if (!deferred) return;
    deferred.prompt();
    await deferred.userChoice.catch(() => null);
    deferred = null;
    $('#install-btn').hidden = true;
  };
  window.addEventListener('appinstalled', () => {
    $('#install-btn').hidden = true;
    toast('App instalada ✓');
  });
}

// ---------------- init ----------------

async function init() {
  layoutA4();
  setupInstall();

  // home
  $('#tile-scan').onclick = () => pick('camera', 'doc');
  $('#tile-import').onclick = () => pick('import', 'doc');
  $('#tile-cc').onclick = () => showView('cc');
  $('#doc-add-cam').onclick = () => pick('camera', 'doc');
  $('#doc-add-file').onclick = () => pick('import', 'doc');
  $('#doc-export').onclick = openExport;
  $('#doc-clear').onclick = clearAll;

  // Cartão de Cidadão
  $('#cc-back').onclick = () => (history.state?.view === 'cc' ? history.back() : showView('doc', false));
  $('#cc-export').onclick = openExport;
  $('#cc-clear').onclick = clearAll;
  $('#slot-front').onclick = () => slotMenu('front');
  $('#slot-back').onclick = () => slotMenu('back');
  document.querySelectorAll('.side-btns button').forEach((b) => {
    b.onclick = () => pick(b.dataset.kind, b.dataset.side);
  });
  window.addEventListener('popstate', () => {
    if (!$('#editor').hidden) return;
    showView(history.state?.view === 'cc' ? 'cc' : 'doc', false);
  });

  $('#in-camera').onchange = onFiles;
  $('#in-import').onchange = onFiles;
  $('#version').textContent = 'v2';

  // drag & drop on desktop
  window.addEventListener('dragover', (e) => e.preventDefault());
  window.addEventListener('drop', (e) => {
    e.preventDefault();
    const files = [...(e.dataTransfer?.files || [])].filter((f) => f.type.startsWith('image/'));
    if (!files.length) return;
    const target = state.mode === 'doc' ? 'doc' : (!state.front ? 'front' : !state.back ? 'back' : 'front');
    addFiles(files, target, false);
  });

  await restore();
  const wantCC = state.mode === 'cc' || location.hash === '#cc';
  state.mode = 'doc';
  history.replaceState({ view: 'doc' }, '', location.pathname + location.search);
  if (wantCC) showView('cc'); else render();

  if ('serviceWorker' in navigator && location.protocol !== 'file:') {
    navigator.serviceWorker.register('sw.js').catch((e) => console.warn('SW', e));
  }
  // warm up OpenCV in the background so the first scan is fast
  setTimeout(() => loadCV().catch(() => {}), 400);
}

init();

// exposed for debugging
window.__scan = { state, loadCV, detectQuad, processPage, buildDocPdf, buildCcPdf };
