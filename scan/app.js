import {
  loadCV, fileToCanvas, blobToCanvas, canvasToBlob, detectQuad, fullQuad, orderQuad, processPage,
  normalizeFilter, CARD_MM,
} from './scan.js';
import { buildPdf, MM } from './pdf.js';
import { isPdf, openPdf, renderPdfPage, buildMergedPdf, splitPdf } from './pdftools.js';
import { compressImageFile, compressPdfFile } from './compress.js';
import { analyzePdf, buildEpub, buildDocx, pdfToImages, zipFiles } from './convert.js';
import * as store from './store.js';

const $ = (s) => document.querySelector(s);
const A4 = { w: 210, h: 297 };
const CC_GAP = 10; // mm between front and back
const CC_X = (A4.w - CARD_MM.w) / 2;
const CC_Y1 = (A4.h - (CARD_MM.h * 2 + CC_GAP)) / 2;
const CC_Y2 = CC_Y1 + CARD_MM.h + CC_GAP;

const FILTERS = [
  ['auto', 'Melhorado'],
  ['gray', 'P&B'],
  ['original', 'Original'],
];
const SIDE_LABEL = { front: 'Frente', back: 'Verso' };

// pages: the document (scans, images and PDF pages, in order). front/back: the CC sides.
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
const isPdfPage = (p) => p.type === 'pdf';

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
  toastTimer = setTimeout(() => { t.hidden = true; }, 3400);
}

function stamp() {
  const d = new Date();
  const p = (n) => String(n).padStart(2, '0');
  return `${d.getFullYear()}-${p(d.getMonth() + 1)}-${p(d.getDate())}_${p(d.getHours())}${p(d.getMinutes())}`;
}

const safe = async (fn) => { try { return await fn(); } catch (e) { console.warn(e); return undefined; } };
const errMsg = (e) => (e && e.message) || String(e);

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
      addButton(box, o.label, o.danger ? 'danger' : o.primary ? 'primary' : o.color ? `c-${o.color}` : '', () => { close(); o.action(); });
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
  $('#split-view').hidden = state.mode !== 'split';
  renderPages();
  renderCC();
  fitTileText();
}

// mode: 'doc' = home, 'cc' = Cartão de Cidadão screen. Uses history so the
// Android back button / swipe-back returns to the home screen.
function showView(mode, push = true) {
  if (mode === state.mode) return;
  state.mode = mode;
  if (mode !== 'split') safe(() => store.setMeta('mode', mode));
  if (push && mode !== 'doc') history.pushState({ view: mode }, '', `#${mode}`);
  render();
  window.scrollTo(0, 0);
  if (mode === 'doc') fitTagline();
}

function renderPages() {
  const el = $('#pages');
  el.innerHTML = '';
  const n = state.pages.length;
  $('#doc-section').hidden = n === 0;
  document.body.classList.toggle('has-doc', n > 0);
  $('#doc-count').innerHTML = `<b>${n}</b> ${n === 1 ? 'página' : 'páginas'}`;
  state.pages.forEach((p, i) => {
    const b = document.createElement('div');
    b.className = 'page';
    b.dataset.id = p.id;
    b.tabIndex = 0;
    b.setAttribute('role', 'button');
    b.onkeydown = (e) => { if (e.key === 'Enter' || e.key === ' ') { e.preventDefault(); pageMenu(p); } };
    const img = document.createElement('img');
    img.alt = `Página ${i + 1}`;
    img.draggable = false;
    img.src = urlFor(p);
    const num = document.createElement('span');
    num.className = 'num';
    num.textContent = i + 1;
    b.append(img, num);
    if (isPdfPage(p)) {
      const tag = document.createElement('span');
      tag.className = 'tag';
      tag.textContent = 'PDF';
      b.appendChild(tag);
    }
    const del = document.createElement('button');
    del.className = 'del';
    del.setAttribute('aria-label', `Apagar página ${i + 1}`);
    del.innerHTML = '<svg viewBox="0 0 24 24" aria-hidden="true"><path d="M6 6l12 12M18 6L6 18" stroke="currentColor" stroke-width="3.2" stroke-linecap="round"/></svg>';
    del.onpointerdown = (e) => e.stopPropagation(); // never starts a drag
    del.onclick = (e) => { e.stopPropagation(); confirmDelete(p); };
    b.appendChild(del);
    b.onclick = () => { if (!dragJustEnded) pageMenu(p); };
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
  $('#cc-to-doc').disabled = !has;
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

// The tagline sits under "SCAN." and is sized to exactly its width, on one line.
// Privacy note: the title is sized to the width of the two lines under it, each kept on
// one line. When there is no room for that (phones), the lines simply wrap.
function fitCallout() {
  const box = $('.callout-text');
  if (!box || $('#home-view').hidden) return;
  const title = box.querySelector('b');
  const lines = [...box.querySelectorAll('p')];
  box.classList.add('fit');
  title.style.fontSize = '20px';
  const lineW = Math.max(...lines.map((p) => p.getBoundingClientRect().width));
  const callout = box.parentElement;
  const icon = callout.querySelector('.callout-icon');
  const avail = callout.clientWidth - (icon ? icon.offsetWidth + 14 : 0);
  const tw = title.getBoundingClientRect().width;
  if (lineW <= avail + 1 && tw) {
    title.style.fontSize = `${Math.max(14, Math.min(22, (20 * lineW) / tw))}px`;
  } else {
    box.classList.remove('fit');
    title.style.fontSize = '';
  }
}

function fitTagline() {
  fitCallout();
  const logo = $('#logo-text');
  const tag = $('#tagline');
  if (!logo || !tag || $('#home-view').hidden) return;
  tag.style.fontSize = '16px';
  const lw = logo.getBoundingClientRect().width;
  const tw = tag.scrollWidth;
  if (!lw || !tw) return;
  tag.style.fontSize = `${Math.max(7, Math.min(22, (16 * lw) / tw))}px`;
}

// ---------------- adding files ----------------

// kind: 'camera' | 'import' (scan photos) | 'merge' (PDFs and images, added as they are)
function pick(kind, target) {
  pendingTarget = target;
  ({ camera: $('#in-camera'), import: $('#in-import'), merge: $('#in-merge'), split: $('#in-split'), compress: $('#in-compress'), convert: $('#in-convert') })[kind].click();
}

async function onFiles(e) {
  const files = [...e.target.files];
  const id = e.target.id;
  e.target.value = '';
  if (!files.length) return;
  if (id === 'in-merge') await mergeFiles(files);
  else if (id === 'in-split') await openSplit(files[0]);
  else if (id === 'in-compress') compressFlow(files);
  else if (id === 'in-convert') convertFlow(files[0]);
  else await addFiles(files, pendingTarget, id === 'in-camera');
}

async function getCV() {
  busy('A preparar…');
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

function safeDetect(cv, src) {
  try { return detectQuad(cv, src); } catch (e) { console.error(e); return null; }
}

async function addFiles(files, target, fromCamera) {
  const pdfs = files.filter(isPdf);
  if (pdfs.length) {
    // a PDF chosen in "Importar" goes to the document as-is
    await mergeFiles(pdfs);
    files = files.filter((f) => !isPdf(f));
    if (!files.length) return;
  }
  let cv;
  try { ({ cv } = await getCV()); } catch (_) { return; }
  try {
    if (target === 'doc') {
      if (files.length === 1) {
        busy('A detetar cantos…');
        await nextFrame();
        const src = await fileToCanvas(files[0]);
        const found = safeDetect(cv, src);
        busy(false);
        const res = await openEditor(cv, {
          src, quad: found || fullQuad(src), detected: !!found, filter: 'auto', rotation: 0, contrast: 0, card: false, allowAnother: fromCamera,
        });
        if (res) await savePage(cv, { kind: 'doc', src, ...res });
      } else {
        for (let i = 0; i < files.length; i++) {
          busy(`A processar ${i + 1} de ${files.length}…`);
          await nextFrame();
          const src = await fileToCanvas(files[i]);
          const quad = safeDetect(cv, src) || fullQuad(src);
          await savePage(cv, { kind: 'doc', src, quad, filter: 'auto', rotation: 0, contrast: 0 });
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
        const found = safeDetect(cv, src);
        if (sides.length === 1) {
          busy(false);
          const res = await openEditor(cv, {
            src, quad: found || fullQuad(src), detected: !!found, filter: 'auto', rotation: 0, contrast: 0, card: true, side: sides[i],
          });
          if (res) await savePage(cv, { kind: sides[i], src, ...res });
        } else {
          await savePage(cv, { kind: sides[i], src, quad: found || fullQuad(src), filter: 'auto', rotation: 0, contrast: 0 });
        }
      }
    }
  } catch (err) {
    console.error(err);
    toast(`Erro: ${errMsg(err)}`);
  } finally {
    busy(false);
  }
}

// "Juntar": PDFs keep their original pages; images are added as they are (editable later).
async function mergeFiles(files) {
  let added = 0;
  try {
    for (const file of files) {
      if (isPdf(file)) {
        added += await addPdf(file);
      } else {
        const { cv } = await getCV();
        busy('A juntar…');
        await nextFrame();
        const src = await fileToCanvas(file);
        await savePage(cv, { kind: 'doc', src, quad: fullQuad(src), filter: 'original', rotation: 0, contrast: 0, silent: true });
        added++;
      }
    }
  } catch (err) {
    console.error(err);
    toast(`Erro: ${errMsg(err)}`);
  } finally {
    busy(false);
    render();
  }
  if (added) toast(`${added} página${added > 1 ? 's' : ''} juntada${added > 1 ? 's' : ''} ao documento.`);
  if (state.mode !== 'doc') showView('doc', false);
}

async function addPdf(file) {
  busy('A abrir o PDF…');
  await nextFrame();
  const doc = await openPdf(file);
  const fileId = uid();
  await safe(() => store.putFile(fileId, file));
  let n = 0;
  try {
    for (let i = 0; i < doc.numPages; i++) {
      busy(`A ler página ${i + 1} de ${doc.numPages}…`);
      const { canvas, ptW, ptH } = await renderPdfPage(doc, i, 700);
      const out = await canvasToBlob(canvas, 0.85);
      const page = { id: uid(), kind: 'doc', type: 'pdf', fileId, pageIndex: i, name: file.name, out, w: ptW, h: ptH };
      state.pages.push(page);
      await safe(() => store.putPage(page));
      n++;
    }
  } finally {
    doc.destroy();
    saveOrder();
  }
  return n;
}

async function savePage(cv, { kind, src, srcBlob, quad, filter, rotation, contrast = 0, id, silent, maxSide = 2480 }) {
  busy('A guardar…');
  await nextFrame();
  const card = kind !== 'doc';
  filter = normalizeFilter(filter);
  const outCanvas = processPage(cv, src, { quad, filter, rotation, card, contrast }, maxSide);
  const out = await canvasToBlob(outCanvas, 0.92);
  const page = {
    id: id || uid(),
    kind,
    type: 'image',
    src: srcBlob || (await canvasToBlob(src, 0.9)),
    quad, filter, rotation, contrast,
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
  if (!silent) { busy(false); render(); }
  return page;
}

async function editPage(p) {
  let cv;
  try { ({ cv } = await getCV()); } catch (_) { return; }
  busy('A abrir…');
  const src = await blobToCanvas(p.src);
  busy(false);
  const res = await openEditor(cv, {
    src, quad: p.quad, detected: true, filter: normalizeFilter(p.filter), rotation: p.rotation || 0,
    contrast: p.contrast || 0, card: p.kind !== 'doc', side: p.kind,
  });
  if (res) await savePage(cv, { kind: p.kind, src, srcBlob: p.src, id: p.id, ...res });
}

function removePage(p) {
  dropUrl(p.id);
  safe(() => store.deletePage(p.id));
  if (p.kind === 'doc') {
    state.pages = state.pages.filter((x) => x.id !== p.id);
    saveOrder();
    // drop the stored PDF once none of its pages is left
    if (isPdfPage(p) && !state.pages.some((x) => x.fileId === p.fileId)) safe(() => store.deleteFile(p.fileId));
  } else {
    state[p.kind] = null;
  }
  render();
}

function confirmDelete(p) {
  const i = state.pages.indexOf(p);
  choose(`Apagar a página ${i + 1}?`, [
    { label: 'Apagar página', danger: true, action: () => removePage(p) },
  ], 'Esta ação não pode ser desfeita.');
}

function movePage(p, to) {
  const i = state.pages.indexOf(p);
  if (i < 0 || to < 0 || to >= state.pages.length || to === i) return;
  state.pages.splice(i, 1);
  state.pages.splice(to, 0, p);
  saveOrder();
  render();
}

function pageMenu(p) {
  const i = state.pages.indexOf(p);
  const n = state.pages.length;
  const subtitle = isPdfPage(p) ? `${p.name || 'PDF'} · página ${p.pageIndex + 1}` : undefined;
  choose(`Página ${i + 1} de ${n}`, [
    !isPdfPage(p) && { label: 'Editar (cantos, filtro, rotação)', action: () => editPage(p) },
    i > 0 && { label: '← Mover para antes', action: () => movePage(p, i - 1) },
    i < n - 1 && { label: 'Mover para depois →', action: () => movePage(p, i + 1) },
    i > 1 && { label: 'Mover para o início', action: () => movePage(p, 0) },
    i < n - 2 && { label: 'Mover para o fim', action: () => movePage(p, n - 1) },
    { label: 'Apagar página', danger: true, action: () => confirmDelete(p) },
  ], subtitle);
}

function slotMenu(side) {
  const p = state[side];
  const label = SIDE_LABEL[side];
  if (!p) {
    choose(label, [
      { label: 'Tirar foto', action: () => pick('camera', side) },
      { label: 'Carregar imagem', action: () => pick('import', side) },
    ]);
  } else {
    choose(label, [
      { label: 'Editar (cantos, filtro, rotação)', action: () => editPage(p) },
      { label: 'Substituir com foto', action: () => pick('camera', side) },
      { label: 'Substituir com imagem', action: () => pick('import', side) },
      { label: 'Remover', danger: true, action: () => removePage(p) },
    ]);
  }
}

// Puts the CC sheet (A4, real size) into the document as a page.
async function ccToDoc() {
  let cv;
  try { ({ cv } = await getCV()); } catch (_) { return; }
  busy('A juntar ao documento…');
  await nextFrame();
  try {
    const sheet = await blobToCanvas(await buildCcJpeg({ quality: 'high' }));
    await savePage(cv, { kind: 'doc', src: sheet, quad: fullQuad(sheet), filter: 'original', rotation: 0, contrast: 0, maxSide: 3508 });
    showView('doc', false);
    history.replaceState({ view: 'doc' }, '', location.pathname + location.search);
    toast('ID juntado ao documento. Exporta em A4 para manter o tamanho real.');
  } catch (err) {
    console.error(err);
    toast(`Erro: ${errMsg(err)}`);
  } finally {
    busy(false);
  }
}

// ---------------- Dividir (split a PDF) ----------------

let split = null; // { name, bytes, n, thumbs: [objectURL], cuts: Set(page index after which to cut) }
const PART_COLORS = ['#FFD23F', '#74C7EC', '#FF8FB1', '#B8F35D', '#C3A6FF', '#FF9F45'];
const SCISSORS = '<svg viewBox="0 0 24 24" aria-hidden="true"><circle cx="6" cy="6" r="3" fill="none" stroke="currentColor" stroke-width="2.2"/><circle cx="6" cy="18" r="3" fill="none" stroke="currentColor" stroke-width="2.2"/><path d="M8.5 7.5L20 18M8.5 16.5L20 6" stroke="currentColor" stroke-width="2.2" stroke-linecap="round"/></svg>';

async function openSplit(file) {
  if (!file) return;
  if (!isPdf(file)) { toast('Escolhe um ficheiro PDF.'); return; }
  busy('A abrir o PDF…');
  await nextFrame();
  let doc = null;
  try {
    doc = await openPdf(file);
    const thumbs = [];
    for (let i = 0; i < doc.numPages; i++) {
      busy(`A ler página ${i + 1} de ${doc.numPages}…`);
      const { canvas } = await renderPdfPage(doc, i, 420);
      thumbs.push(URL.createObjectURL(await canvasToBlob(canvas, 0.8)));
    }
    if (split) split.thumbs.forEach((u) => URL.revokeObjectURL(u));
    split = {
      name: file.name.replace(/\.pdf$/i, ''),
      bytes: new Uint8Array(await file.arrayBuffer()),
      n: doc.numPages,
      thumbs,
      cuts: new Set(),
    };
  } catch (err) {
    console.error(err);
    toast(`Erro: ${errMsg(err)}`);
    return;
  } finally {
    if (doc) doc.destroy();
    busy(false);
  }
  $('#split-name').textContent = file.name;
  renderSplit();
  showView('split');
  if (split.n < 2) toast('Este PDF só tem uma página: não há nada para dividir.');
}

function splitParts() {
  const parts = [];
  let cur = [];
  for (let i = 0; i < split.n; i++) {
    cur.push(i);
    if (split.cuts.has(i) || i === split.n - 1) { parts.push(cur); cur = []; }
  }
  return parts;
}

function renderSplit() {
  if (!split) return;
  const el = $('#split-pages');
  el.innerHTML = '';
  const parts = splitParts();
  parts.forEach((part, k) => part.forEach((i, j) => {
    const cell = document.createElement('div');
    cell.className = 'spage';
    cell.style.setProperty('--part', PART_COLORS[k % PART_COLORS.length]);
    cell.innerHTML = `<div class="sthumb"><img alt="Página ${i + 1}" src="${split.thumbs[i]}" draggable="false"></div>`
      + `<span class="snum">${i + 1}</span>${j === 0 ? `<span class="spart">Parte ${k + 1}</span>` : ''}`;
    if (i < split.n - 1) {
      const cut = document.createElement('button');
      const on = split.cuts.has(i);
      cut.className = `cut${on ? ' on' : ''}`;
      cut.setAttribute('aria-label', `${on ? 'Juntar' : 'Cortar'} entre a página ${i + 1} e a ${i + 2}`);
      cut.innerHTML = SCISSORS;
      cut.onclick = () => { if (on) split.cuts.delete(i); else split.cuts.add(i); renderSplit(); };
      cell.appendChild(cut);
    }
    el.appendChild(cell);
  }));
  $('#split-summary').innerHTML = `<b>${split.n}</b> pág. → <b>${parts.length}</b> ficheiro${parts.length > 1 ? 's' : ''}`;
  const go = $('#split-go');
  go.disabled = parts.length < 2;
  go.textContent = parts.length < 2 ? 'Escolhe onde cortar' : `Dividir em ${parts.length} ficheiros ↓`;
}

function setCuts(fn) {
  if (!split) return;
  split.cuts = new Set();
  for (let i = 0; i < split.n - 1; i++) if (fn(i)) split.cuts.add(i);
  renderSplit();
}

async function runSplit() {
  if (!split) return;
  const parts = splitParts();
  if (parts.length < 2) return;
  busy('A dividir…');
  await nextFrame();
  try {
    const blobs = await splitPdf(split.bytes, parts);
    const files = blobs.map((b, k) => {
      const p = parts[k];
      const range = p.length > 1 ? `p${p[0] + 1}-${p[p.length - 1] + 1}` : `p${p[0] + 1}`;
      return new File([b], `${split.name}_${range}.pdf`, { type: 'application/pdf' });
    });
    busy(false);
    showResult(files, files.map((f, k) => `${f.name} · ${parts[k].length} pág.`));
  } catch (err) {
    console.error(err);
    busy(false);
    toast(`Erro ao dividir: ${errMsg(err)}`);
  }
}

// ---------------- Comprimir (PDFs and images) ----------------

function compressFlow(files) {
  const total = files.reduce((t, f) => t + f.size, 0);
  const largest = Math.max(...files.map((f) => f.size));
  let saved = {};
  try { saved = JSON.parse(localStorageGet('compressOpts') || '{}'); } catch (_) { /* ignore */ }
  openModal((box, close) => {
    const h = document.createElement('h3');
    h.textContent = files.length === 1 ? `Comprimir ${files[0].name}` : `Comprimir ${files.length} ficheiros`;
    box.appendChild(h);
    const now = document.createElement('p');
    now.textContent = `Agora: ${fmtSize(total)}${files.length > 1 ? ' no total' : ''}`;
    box.appendChild(now);

    const mode = segField(box, 'Objetivo', 'mode', [['auto', 'Automático'], ['size', 'Peso máximo']], saved.mode === 'size' ? 'size' : 'auto');

    const autoNote = document.createElement('p');
    autoNote.className = 'note';
    autoNote.textContent = 'Mantém a resolução e baixa a qualidade só até onde a diferença deixa de se notar.';
    box.appendChild(autoNote);

    const sizeBox = document.createElement('div');
    sizeBox.className = 'field-box';
    const suggest = Math.max(0.1, Math.round((largest / 1048576 / 3) * 10) / 10);
    sizeBox.innerHTML = `<label class="field" for="cmp-mb">Peso máximo${files.length > 1 ? ' por ficheiro' : ''}</label>
      <div class="mb-input"><input id="cmp-mb" type="number" min="0.05" step="0.1" inputmode="decimal" value="${suggest}"><span>MB</span></div>
      <p class="note">Primeiro baixa a qualidade (sem descer de um nível aceitável); só reduz a resolução se for preciso.</p>`;
    box.appendChild(sizeBox);

    if (files.some(isPdf)) {
      const note = document.createElement('p');
      note.className = 'note';
      note.textContent = 'Nos PDFs só as imagens são recomprimidas: o texto fica intacto e selecionável.';
      box.appendChild(note);
    }
    const sync = () => {
      const m = segValue(mode);
      sizeBox.hidden = m !== 'size';
      autoNote.hidden = m !== 'auto';
    };
    mode.addEventListener('change', sync);
    sync();

    addButton(box, 'Comprimir', 'primary', () => {
      const mb = parseFloat(String(box.querySelector('#cmp-mb').value).replace(',', '.'));
      const opts = { mode: segValue(mode), mb: mb > 0 ? mb : suggest };
      localStorageSet('compressOpts', JSON.stringify({ mode: opts.mode }));
      close();
      runCompress(files, opts);
    });
    addButton(box, 'Cancelar', 'cancel', close);
  });
}

async function runCompress(files, opts) {
  const out = [];
  const lines = [];
  for (let k = 0; k < files.length; k++) {
    const f = files[k];
    const prefix = files.length > 1 ? `${k + 1}/${files.length} · ` : '';
    busy(`${prefix}A comprimir…`);
    await nextFrame();
    try {
      const r = isPdf(f)
        ? await compressPdfFile(f, opts, (m) => busy(prefix + m))
        : await compressImageFile(f, opts);
      out.push(r.file);
      const pct = Math.round((1 - r.file.size / f.size) * 100);
      lines.push(`${f.name}: ${fmtSize(f.size)} → ${fmtSize(r.file.size)}${r.file !== f && pct > 0 ? ` (−${pct}%)` : ''}${r.note ? ` · ${r.note}` : ''}`);
    } catch (err) {
      console.error(err);
      lines.push(`${f.name}: erro (${errMsg(err)})`);
    }
  }
  busy(false);
  if (out.length) showResult(out, lines);
  else toast(lines[0] || 'Não foi possível comprimir.');
}

// ---------------- Converter (PDF → ePub / Word / imagens) ----------------

function convertFlow(file) {
  if (!isPdf(file)) return toast('Escolhe um ficheiro PDF.');
  let saved = {};
  try { saved = JSON.parse(localStorageGet('convertOpts') || '{}'); } catch (_) { /* ignore */ }
  openModal((box, close) => {
    const h = document.createElement('h3');
    h.textContent = `Converter ${file.name}`;
    box.appendChild(h);
    const fmt = segField(box, 'Para', 'format', [['epub', 'ePub'], ['docx', 'Word'], ['img', 'Imagens']], saved.format || 'epub');
    const imgBox = document.createElement('div');
    box.appendChild(imgBox);
    const imgFmt = segField(imgBox, 'Formato da imagem', 'imgFormat', [['jpg', 'JPEG'], ['png', 'PNG']], saved.imgFormat || 'jpg');
    const note = document.createElement('p');
    note.className = 'note';
    box.appendChild(note);
    const sync = () => {
      const f = segValue(fmt);
      imgBox.hidden = f !== 'img';
      note.textContent = {
        epub: 'Para ler num e-reader ou no Livros: o texto ajusta-se ao ecrã. Funciona melhor com PDFs de texto a uma coluna. Páginas digitalizadas entram como imagem.',
        docx: 'Texto editável, com títulos e imagens. A paginação e o aspeto exato do PDF não se mantêm. Páginas digitalizadas entram como imagem.',
        img: 'Uma imagem por página, com cerca de 200 dpi (A4).',
      }[f];
    };
    fmt.addEventListener('change', sync);
    sync();
    addButton(box, 'Converter', 'primary', () => {
      const opts = { format: segValue(fmt), imgFormat: segValue(imgFmt) };
      localStorageSet('convertOpts', JSON.stringify(opts));
      close();
      runConvert(file, opts);
    });
    addButton(box, 'Cancelar', 'cancel', close);
  });
}

async function runConvert(file, opts) {
  busy('A abrir o PDF…');
  await nextFrame();
  try {
    if (opts.format === 'img') {
      let files = await pdfToImages(file, opts.imgFormat, busy);
      // many pages on a computer: one ZIP instead of a pile of downloads
      if (files.length > 4 && !isTouch) {
        busy('A juntar num ZIP…');
        files = [await zipFiles(files, `${file.name.replace(/\.pdf$/i, '')}-imagens.zip`)];
      }
      busy(false);
      return showResult(files);
    }
    const an = await analyzePdf(file, busy);
    const out = opts.format === 'epub' ? await buildEpub(an, busy) : await buildDocx(an, busy);
    busy(false);
    const lines = [];
    const paras = an.blocks.filter((b) => b.t === 'p').length;
    const heads = an.blocks.filter((b) => b.t === 'h').length;
    if (an.scanned === an.pages) {
      lines.push('Este PDF é digitalizado (só imagens, sem texto): as páginas entram como imagens, por isso o texto não é editável nem se ajusta ao ecrã.');
    } else {
      lines.push(`${an.pages} página${an.pages > 1 ? 's' : ''} · ${heads} título${heads === 1 ? '' : 's'} · ${paras} parágrafo${paras === 1 ? '' : 's'}${an.images ? ` · ${an.images} imagem${an.images === 1 ? '' : 'ns'}` : ''}`);
      if (an.scanned) lines.push(`${an.scanned} página${an.scanned > 1 ? 's' : ''} sem texto (digitalizada${an.scanned > 1 ? 's' : ''}) entra${an.scanned > 1 ? 'm' : ''} como imagem.`);
    }
    showResult([out], lines);
  } catch (err) {
    console.error(err);
    busy(false);
    toast(`Erro ao converter: ${errMsg(err)}`);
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

function openEditor(cv, { src, quad, detected, filter, rotation, contrast, card, allowAnother, side }) {
  return new Promise((resolve) => {
    const ed = $('#editor');
    const stage = $('#ed-stage');
    const frame = $('#ed-frame');
    const cnv = $('#ed-canvas');
    const svg = $('#ed-svg');
    const loupe = $('#ed-loupe');
    const result = $('#ed-result');
    const spin = $('#ed-spin');
    const slider = $('#ed-contrast');
    const sliderVal = $('#ed-contrast-val');
    const W = src.width, H = src.height;

    let q = quad.map((p) => ({ ...p }));
    let f = normalizeFilter(filter);
    let rot = rotation || 0;
    let con = contrast || 0;
    let step = 'crop';
    let scale = 1;
    let active = -1;
    let off = { x: 0, y: 0 };
    let previewToken = 0;
    let anim = 0;
    let sliderTimer = 0;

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

    // slide the corners to a new position so a change is visible
    let animId = 0;
    function animateTo(target) {
      cancelAnimationFrame(anim);
      const id = ++animId;
      const from = q.map((p) => ({ ...p }));
      const t0 = performance.now();
      const land = () => { if (id === animId) { animId++; q = target.map((p) => ({ ...p })); drawQuad(); } };
      const tick = (now) => {
        if (id !== animId) return;
        const t = Math.min(1, (now - t0) / 280);
        const e = 1 - (1 - t) ** 3;
        q = from.map((p, i) => ({ x: p.x + (target[i].x - p.x) * e, y: p.y + (target[i].y - p.y) * e }));
        drawQuad();
        if (t < 1) anim = requestAnimationFrame(tick); else land();
      };
      anim = requestAnimationFrame(tick);
      setTimeout(land, 400); // rAF can be paused (hidden tab): make sure the corners land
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
      ctx.lineWidth = 2.5 / (scale * z);
      ctx.strokeStyle = '#FFD23F';
      ctx.stroke();
      ctx.restore();
      ctx.save();
      ctx.scale(dpr, dpr);
      ctx.strokeStyle = '#fff';
      ctx.lineWidth = 1.5;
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
      cancelAnimationFrame(anim);
      animId++;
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

    function showContrast() {
      slider.value = String(con);
      sliderVal.textContent = con > 0 ? `+${con}` : String(con);
    }

    async function preview() {
      const token = ++previewToken;
      spin.hidden = false;
      await nextFrame();
      if (token !== previewToken) return;
      try {
        const out = processPage(cv, src, { quad: q, filter: f, rotation: rot, card, contrast: con }, 1400);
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
      $('#ed-title').textContent = prefix + (crop ? 'Ajustar cantos' : 'Ajustes');
      $('#ed-another').hidden = crop || !allowAnother;
      if (crop) { spin.hidden = true; layout(); } else { renderFilters(); showContrast(); preview(); }
    }

    function finish(value) {
      cancelAnimationFrame(anim);
      clearTimeout(sliderTimer);
      ed.hidden = true;
      document.body.classList.remove('noscroll');
      stage.removeEventListener('pointerdown', onDown);
      stage.removeEventListener('pointermove', onMove);
      stage.removeEventListener('pointerup', onUp);
      stage.removeEventListener('pointercancel', onUp);
      window.removeEventListener('resize', onResize);
      window.removeEventListener('keydown', onKey);
      for (const id of ['ed-home', 'ed-left', 'ed-right', 'ed-auto', 'ed-full', 'ed-rotl', 'ed-rotr', 'ed-another', 'ed-contrast-reset']) $(`#${id}`).onclick = null;
      slider.oninput = null;
      svg.innerHTML = '';
      previewToken++;
      resolve(value);
    }

    const onResize = () => { if (step === 'crop') layout(); };
    const onKey = (e) => {
      if (e.target === slider) return;
      if (e.key === 'Escape') $('#ed-left').click();
      else if (e.key === 'Enter') $('#ed-right').click();
    };
    const result_ = () => ({ quad: q, filter: f, rotation: rot, contrast: con });

    stage.addEventListener('pointerdown', onDown);
    stage.addEventListener('pointermove', onMove);
    stage.addEventListener('pointerup', onUp);
    stage.addEventListener('pointercancel', onUp);
    window.addEventListener('resize', onResize);
    window.addEventListener('keydown', onKey);

    $('#ed-left').onclick = () => (step === 'crop' ? finish(null) : setStep('crop'));
    $('#ed-home').onclick = () => choose('Sair sem guardar?', [
      { label: 'Sair e voltar ao início', danger: true, action: () => { finish(null); goHome(); } },
    ], 'Esta página não vai ser guardada.');
    $('#ed-right').onclick = () => {
      if (step === 'crop') { cancelAnimationFrame(anim); q = orderQuad(q); setStep('filter'); } else finish(result_());
    };
    $('#ed-auto').onclick = () => {
      const d = safeDetect(cv, src);
      if (!d) { toast('Não encontrei os cantos nesta foto. Arrasta-os à mão.'); return; }
      const moved = d.some((p, i) => Math.hypot(p.x - q[i].x, p.y - q[i].y) * scale > 3);
      animateTo(d);
      toast(moved ? 'Cantos detetados.' : 'Os cantos já estão na posição detetada.');
    };
    $('#ed-full').onclick = () => animateTo(fullQuad(src));
    $('#ed-rotl').onclick = () => { rot = (rot + 3) % 4; preview(); };
    $('#ed-rotr').onclick = () => { rot = (rot + 1) % 4; preview(); };
    slider.oninput = () => {
      con = Number(slider.value);
      showContrast();
      clearTimeout(sliderTimer);
      sliderTimer = setTimeout(preview, 120);
    };
    $('#ed-contrast-reset').onclick = () => { con = 0; showContrast(); preview(); };
    $('#ed-another').onclick = () => {
      // open the camera inside the tap (user gesture), then save this page
      pendingTarget = 'doc';
      $('#in-camera').click();
      finish(result_());
    };

    setStep('crop');
    if (!detected) setTimeout(() => toast('Não encontrei os cantos automaticamente. Arrasta-os até aos cantos do documento.'), 300);
  });
}

// ---------------- export ----------------

async function jpegData(page, quality) {
  if (isPdfPage(page)) {
    const blob = await store.getFile(page.fileId);
    if (!blob) throw new Error('O PDF original desta página já não está guardado.');
    const doc = await openPdf(blob);
    try {
      const { canvas } = await renderPdfPage(doc, page.pageIndex, quality === 'high' ? 2200 : 1500);
      const b = await canvasToBlob(canvas, quality === 'high' ? 0.9 : 0.72);
      return { data: new Uint8Array(await b.arrayBuffer()), pxW: canvas.width, pxH: canvas.height };
    } finally {
      doc.destroy();
    }
  }
  if (quality === 'high') {
    return { data: new Uint8Array(await page.out.arrayBuffer()), pxW: page.w, pxH: page.h };
  }
  const maxSide = page.kind === 'doc' ? 1700 : 1000;
  const c = await blobToCanvas(page.out, maxSide);
  const b = await canvasToBlob(c, 0.72);
  return { data: new Uint8Array(await b.arrayBuffer()), pxW: c.width, pxH: c.height };
}

async function buildDocPdf({ pageSize, quality }) {
  const items = [];
  const bytesCache = new Map();
  for (const p of state.pages) {
    if (isPdfPage(p)) {
      if (!bytesCache.has(p.fileId)) {
        const blob = await store.getFile(p.fileId);
        if (!blob) throw new Error(`O PDF "${p.name || ''}" já não está guardado. Junta-o outra vez.`);
        bytesCache.set(p.fileId, new Uint8Array(await blob.arrayBuffer()));
      }
      items.push({ type: 'pdf', key: p.fileId, bytes: bytesCache.get(p.fileId), index: p.pageIndex });
      continue;
    }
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
    items.push({ type: 'image', data: img.data, pageW: pw * MM, pageH: ph * MM, x: x * MM, y: y * MM, w: w * MM, h: h * MM });
  }
  return buildMergedPdf(items);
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
          busy(`A gerar ${i + 1} de ${state.pages.length}…`);
          const { data } = await jpegData(state.pages[i], opts.quality);
          const name = state.pages.length > 1 ? `scan_${t}_${String(i + 1).padStart(2, '0')}.jpg` : `scan_${t}.jpg`;
          files.push(new File([data], name, { type: 'image/jpeg' }));
        }
      }
    } else if (opts.format === 'pdf') {
      files.push(new File([await buildCcPdf(opts)], `id_${t}.pdf`, { type: 'application/pdf' }));
    } else {
      files.push(new File([await buildCcJpeg(opts)], `id_${t}.jpg`, { type: 'image/jpeg' }));
    }
    busy(false);
    showResult(files);
  } catch (err) {
    console.error(err);
    busy(false);
    toast(`Erro ao exportar: ${errMsg(err)}`);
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

function showResult(files, lines) {
  const total = files.reduce((s, f) => s + f.size, 0);
  const canShare = !!(navigator.canShare && navigator.canShare({ files }));
  const allImages = files.every((f) => f.type.startsWith('image/'));
  const title = files.length === 1 ? files[0].name : `${files.length} ${allImages ? 'imagens' : 'ficheiros'}`;
  openModal((box, close) => {
    box.innerHTML = `<h3></h3><p>${fmtSize(total)}${files.length > 1 ? ' no total' : ''}</p>`;
    box.querySelector('h3').textContent = title;
    if (lines && lines.length) {
      const ul = document.createElement('ul');
      ul.className = 'result-lines';
      for (const l of lines) { const li = document.createElement('li'); li.textContent = l; ul.appendChild(li); }
      box.appendChild(ul);
    }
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
  let saved = {};
  try { saved = JSON.parse(localStorageGet('exportOpts') || '{}'); } catch (_) { /* ignore */ }
  openModal((box, close) => {
    const h = document.createElement('h3');
    h.textContent = doc ? `Exportar ${state.pages.length} página${state.pages.length > 1 ? 's' : ''}` : 'Exportar ID (frente e verso)';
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
      if (state.pages.some(isPdfPage)) {
        const p = document.createElement('p');
        p.textContent = 'As páginas de PDFs juntados mantêm o tamanho e a qualidade originais.';
        box.appendChild(p);
      }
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

// ---------------- drag to reorder ----------------

// Mouse: press and move. Touch: hold ~0.3 s, then drag (a quick swipe still scrolls).
let dragJustEnded = false;

function setupReorder(grid) {
  let d = null;

  const cleanup = () => {
    if (!d) return;
    clearTimeout(d.timer);
    document.removeEventListener('pointermove', onMove);
    document.removeEventListener('pointerup', onUp);
    document.removeEventListener('pointercancel', onCancel);
    document.removeEventListener('touchmove', blockScroll);
    cancelAnimationFrame(d.raf);
    if (d.ghost) d.ghost.remove();
    if (d.el) d.el.classList.remove('dragging');
    grid.classList.remove('reordering');
    d = null;
  };
  const blockScroll = (e) => { if (d && d.started) e.preventDefault(); };

  function begin() {
    d.started = true;
    const r = d.el.getBoundingClientRect();
    d.dx = d.x - r.left;
    d.dy = d.y - r.top;
    const g = d.el.cloneNode(true);
    g.className = 'page drag-ghost';
    g.style.width = `${r.width}px`;
    g.style.height = `${r.height}px`;
    document.body.appendChild(g);
    d.ghost = g;
    d.el.classList.add('dragging');
    grid.classList.add('reordering');
    if (navigator.vibrate) navigator.vibrate(12);
    place();
    autoScroll();
  }

  function place() {
    d.ghost.style.transform = `translate(${d.x - d.dx}px, ${d.y - d.dy}px) rotate(-3deg)`;
    const over = document.elementFromPoint(d.x, d.y)?.closest('.page');
    if (!over || over === d.el || over.parentElement !== grid) return;
    const r = over.getBoundingClientRect();
    const before = d.x < r.left + r.width / 2;
    const ref = before ? over : over.nextSibling;
    if (ref !== d.el && ref !== d.el.nextSibling) grid.insertBefore(d.el, ref);
    else if (!before && over.nextSibling === null) grid.appendChild(d.el);
  }

  // keep scrolling while the page is held near the top/bottom edge
  function autoScroll() {
    if (!d || !d.started) return;
    const edge = 70;
    const v = d.y < edge ? -(edge - d.y) / 4 : d.y > innerHeight - edge ? (d.y - (innerHeight - edge)) / 4 : 0;
    if (v) { window.scrollBy(0, v); place(); }
    d.raf = requestAnimationFrame(autoScroll);
  }

  function onMove(e) {
    if (!d || e.pointerId !== d.id) return;
    d.x = e.clientX;
    d.y = e.clientY;
    if (!d.started) {
      const moved = Math.hypot(d.x - d.x0, d.y - d.y0) > 8;
      if (!moved) return;
      if (d.touch) { cleanup(); return; } // finger moved before the hold: it's a scroll
      begin();
      return;
    }
    e.preventDefault();
    place();
  }

  function onUp(e) {
    if (!d || e.pointerId !== d.id) return;
    if (d.started) {
      const ids = [...grid.querySelectorAll('.page')].map((el) => el.dataset.id);
      const byId = new Map(state.pages.map((p) => [p.id, p]));
      const next = ids.map((id) => byId.get(id)).filter(Boolean);
      const changed = next.some((p, i) => p !== state.pages[i]);
      dragJustEnded = true;
      setTimeout(() => { dragJustEnded = false; }, 0);
      cleanup();
      if (changed) { state.pages = next; saveOrder(); }
      render();
      return;
    }
    cleanup();
  }
  function onCancel() { cleanup(); render(); }

  grid.addEventListener('pointerdown', (e) => {
    const el = e.target.closest('.page');
    if (!el || (e.pointerType === 'mouse' && e.button !== 0) || state.pages.length < 2) return;
    cleanup();
    d = { el, id: e.pointerId, x0: e.clientX, y0: e.clientY, x: e.clientX, y: e.clientY, touch: e.pointerType !== 'mouse', started: false };
    if (d.touch) d.timer = setTimeout(() => { if (d && !d.started) begin(); }, 300);
    document.addEventListener('pointermove', onMove, { passive: false });
    document.addEventListener('pointerup', onUp);
    document.addEventListener('pointercancel', onCancel);
    document.addEventListener('touchmove', blockScroll, { passive: false });
  });
  // the long-press would otherwise open the image context menu on phones
  grid.addEventListener('contextmenu', (e) => { if (e.target.closest('.page')) e.preventDefault(); });
}

// ---------------- branding ----------------

function goHome() {
  if (state.mode !== 'doc') {
    if (history.state?.view && history.state.view !== 'doc') history.back(); else showView('doc', false);
  }
  window.scrollTo(0, 0);
}

function setupBranding() {
  document.querySelectorAll('[data-home]').forEach((b) => { b.onclick = goHome; });
  // easter egg: the pink dot leads to the portfolio, after asking
  $('#logo-dot').onclick = () => choose('Visitar o portefólio do Carlos?', [
    { label: 'Sim, abrir carlosecosta.pt', primary: true, action: () => window.open('https://carlosecosta.pt', '_blank', 'noopener') },
  ], 'Abre numa janela nova. O SCAN continua aqui.');
}

// Tile labels stay on one line: when a title or a description is wider than its
// tile, the type of that row of tiles shrinks (all tiles together, so they match).
function fitTileText() {
  const tiles = [...document.querySelectorAll('.groups .tile')].filter((t) => t.offsetParent);
  const sets = new Map(); // tiles shown together share one size
  for (const t of tiles) {
    const key = document.body.classList.contains('has-doc') ? 'doc' : t.closest('.group').dataset.group;
    if (!sets.has(key)) sets.set(key, []);
    sets.get(key).push(t);
  }
  // the name in each group's header also stays on one line (e.g. the squeezed group)
  if (!document.body.classList.contains('has-doc')) {
    for (const b of document.querySelectorAll('.group-head .tile-text b')) {
      b.style.fontSize = '';
      const ratio = (b.parentElement.clientWidth - 1) / b.scrollWidth;
      if (ratio < 1) b.style.fontSize = `${Math.max(13, Math.floor(parseFloat(getComputedStyle(b).fontSize) * ratio * 10) / 10)}px`;
    }
  }
  for (const group of sets.values()) {
    for (const sel of ['b', 'small']) {
      const els = group.map((t) => t.querySelector(`.tile-text ${sel}`)).filter((el) => el && el.offsetParent);
      els.forEach((el) => { el.style.fontSize = ''; });
      if (!els.length) continue;
      const base = parseFloat(getComputedStyle(els[0]).fontSize);
      const ratio = Math.min(1, ...els.map((el) => (el.clientWidth - 1) / el.scrollWidth));
      // never below a readable size (the layout gives the tiles room before that)
      const min = sel === 'b' ? (document.body.classList.contains('has-doc') ? 10 : 15) : 11;
      if (ratio < 1) els.forEach((el) => { el.style.fontSize = `${Math.max(min, Math.floor(base * ratio * 10) / 10)}px`; });
    }
  }
}

// Home: two groups (Digitalizar / Organizar). Opening one closes the other.
// Everything happens in one movement on a slow S-curve: the rectangles resize
// (the one that opens pushes and squeezes the other), their colours blend, the
// header glides to its new size, and the tiles fade out / in at the same time.
const reduceMotion = matchMedia('(prefers-reduced-motion: reduce)');
const GROUP_MS = 800;
const GROUP_EASE = 'cubic-bezier(.65, 0, .35, 1)';
let groupBusy = false;

// A frozen copy of something that is about to disappear, left in place to fade out.
function fadeGhost(el, group, duration, shrink = 1) {
  const r = el.getBoundingClientRect(), g = group.getBoundingClientRect();
  if (!r.width) return null;
  const ghost = el.cloneNode(true);
  ghost.removeAttribute('id');
  ghost.querySelectorAll('[id]').forEach((n) => n.removeAttribute('id'));
  ghost.setAttribute('aria-hidden', 'true');
  ghost.inert = true;
  Object.assign(ghost.style, {
    position: 'absolute', margin: '0', pointerEvents: 'none', zIndex: '0', transformOrigin: '50% 0',
    left: `${r.left - g.left - group.clientLeft}px`, top: `${r.top - g.top - group.clientTop}px`,
    width: `${r.width}px`, height: `${r.height}px`, display: getComputedStyle(el).display,
  });
  group.appendChild(ghost);
  const anim = ghost.animate([{ opacity: 1 }, { opacity: 0, transform: `scale(${shrink})` }],
    { duration, easing: 'cubic-bezier(.33, 0, .67, 1)', fill: 'forwards' });
  anim.finished.catch(() => {}).then(() => ghost.remove());
  return anim;
}

async function openGroup(name) {
  if (groupBusy) return;
  const groups = $('.groups');
  const all = [...groups.querySelectorAll('.group')];
  const currentEl = groups.querySelector('.group.open');
  const next = name === (currentEl?.dataset.group || '') ? '' : name;
  const animate = !reduceMotion.matches && !document.body.classList.contains('has-doc') && !!groups.animate;
  const apply = () => {
    all.forEach((g) => {
      const on = g.dataset.group === next;
      g.classList.toggle('open', on);
      g.querySelector('.group-head').setAttribute('aria-expanded', String(on));
    });
    groups.classList.toggle('has-open', !!next);
  };
  if (!animate) { apply(); fitTileText(); return; }

  groupBusy = true;
  try {
    const parts = (g) => {
      const h = g.querySelector('.group-head');
      return [h.querySelector('.tile-icon'), h.querySelector('.tile-text b'), h.querySelector('.tile-text small'), h.querySelector('.group-chev')];
    };
    const rect = (el) => el.getBoundingClientRect();
    const snap = (g) => ({ box: rect(g), bg: getComputedStyle(g).backgroundColor, parts: parts(g).map(rect) });

    // 1. measure, leave fading copies of what is about to vanish, switch, measure again
    const before = all.map(snap);
    const ghosts = [];
    all.forEach((g) => {
      g.style.position = 'relative';
      g.style.overflow = 'hidden';
      // closing: the header grows into the tiles' space, so they leave a little sooner
      if (g === currentEl) ghosts.push(fadeGhost(g.querySelector('.group-tiles'), g, GROUP_MS * (next ? 0.5 : 0.45), 0.97));
      // the subtitles only show while both are closed: fade them out when one opens
      if (!currentEl && next) ghosts.push(fadeGhost(parts(g)[2], g, GROUP_MS * 0.4));
    });
    apply();
    fitTileText();
    // ghosts are absolutely positioned, so they do not change the measured layout
    const after = all.map(snap);

    // 2. one movement for everything
    const opts = { duration: GROUP_MS, easing: GROUP_EASE };
    const boxes = [], anims = [];
    all.forEach((g, gi) => {
      const b = before[gi], a = after[gi];
      g.style.flex = 'none';
      boxes.push(g.animate([
        { width: `${b.box.width}px`, height: `${b.box.height}px`, backgroundColor: b.bg },
        { width: `${a.box.width}px`, height: `${a.box.height}px`, backgroundColor: a.bg },
      ], { ...opts, fill: 'forwards' }));
      parts(g).forEach((el, i) => {
        const pb = b.parts[i], pa = a.parts[i];
        if (!pa.width) return;
        if (!pb.width) { // appears: fade in once the rectangle has made room
          anims.push(el.animate([{ opacity: 0 }, { opacity: 0, offset: .45 }, { opacity: 1 }], opts));
          return;
        }
        const right = i === 3; // the arrow is anchored to the right edge
        const dx = right ? (pb.right - b.box.right) - (pa.right - a.box.right) : (pb.left - b.box.left) - (pa.left - a.box.left);
        const dy = (pb.top - b.box.top) - (pa.top - a.box.top);
        const sc = right ? 1 : pb.height / pa.height;
        anims.push(el.animate([
          { transformOrigin: right ? '100% 0' : '0 0', transform: `translate(${dx}px, ${dy}px) scale(${sc})` },
          { transformOrigin: right ? '100% 0' : '0 0', transform: 'none' },
        ], opts));
      });
    });

    // 3. the new tiles fade in while the rectangle finishes opening
    if (next) {
      groups.querySelector(`.group[data-group="${next}"]`).querySelectorAll('.tile').forEach((t, i) => {
        anims.push(t.animate([
          { opacity: 0, transform: 'translateY(10px)' },
          { opacity: 1, transform: 'none' },
        ], { duration: 560, delay: GROUP_MS * 0.4 + i * 90, easing: 'cubic-bezier(.33, 0, .2, 1)', fill: 'backwards' }));
      });
    }

    // hand the rectangles back to the CSS layout the moment they arrive
    await Promise.all(boxes.map((x) => x.finished.catch(() => {})));
    all.forEach((g) => { g.style.flex = ''; g.style.overflow = ''; g.style.position = ''; });
    boxes.forEach((x) => x.cancel());
    await Promise.all([...anims, ...ghosts.filter(Boolean)].map((x) => x.finished.catch(() => {})));
  } finally {
    groupBusy = false;
  }
}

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
  const toggle = $('#install-toggle');
  const panel = $('#install-panel');
  toggle.onclick = () => {
    const open = panel.hidden;
    panel.hidden = !open;
    toggle.setAttribute('aria-expanded', String(open));
    if (open) panel.scrollIntoView({ behavior: 'smooth', block: 'nearest' });
  };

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

// ---------------- drag & drop of files (desktop) ----------------
// Each place on the screen takes files in its own way: the Digitalizar block scans them,
// the Organizar block asks what to do (or, when open, each tile does its own thing),
// and in the ID screen the front / back slots take an image each.

const usable = (files) => [...files].filter((f) => f.type.startsWith('image/') || isPdf(f));

// The element under the pointer that would take the drop, and what it does with the files.
function dropTarget(el) {
  if (!$('#editor').hidden || !$('#modal').hidden || !$('#busy')?.hidden) return null;
  const hasDoc = document.body.classList.contains('has-doc');
  if (state.mode === 'cc') {
    const side = el.closest('[data-side]')?.dataset.side;
    if (side) {
      return { el: $(`#slot-${side}`), run: (files) => {
        const imgs = files.filter((f) => !isPdf(f));
        if (!imgs.length) return toast('Arrasta uma imagem do cartão.');
        addFiles(imgs.slice(0, 1), side, false);
      } };
    }
    return { el: null, run: (files) => {
      const imgs = files.filter((f) => !isPdf(f));
      if (!imgs.length) return toast('Arrasta uma imagem do cartão.');
      addFiles(imgs, imgs.length >= 2 || !state.front ? 'front' : !state.back ? 'back' : 'front', false);
    } };
  }
  if (state.mode !== 'doc') return null;
  const tile = el.closest('.groups .tile');
  const group = el.closest('.group');
  // Organizar, open (or the tile strip once there are pages): each tile does its own thing
  if (tile && (hasDoc || tile.closest('#grp-org.open'))) {
    const act = TILE_DROP[tile.id];
    if (act) return { el: tile, run: act };
  }
  if (group && !hasDoc) {
    if (group.id === 'grp-scan') return { el: group, run: (files) => addFiles(files, 'doc', false) };
    if (group.id === 'grp-org') return { el: group, run: organizeMenu };
  }
  // anywhere else on the home screen: add to the document
  return { el: null, run: (files) => addFiles(files, 'doc', false) };
}

const onePdf = (files, fn) => {
  const pdf = files.find(isPdf);
  if (!pdf) return toast('Arrasta um ficheiro PDF.');
  fn(pdf);
};

const TILE_DROP = {
  'tile-scan': (files) => addFiles(files, 'doc', false),
  'tile-import': (files) => addFiles(files, 'doc', false),
  'tile-cc': (files) => {
    showView('cc');
    const imgs = files.filter((f) => !isPdf(f));
    if (imgs.length) addFiles(imgs, !state.front || imgs.length >= 2 ? 'front' : 'back', false);
  },
  'tile-merge': (files) => mergeFiles(files),
  'tile-split': (files) => onePdf(files, openSplit),
  'tile-compress': (files) => compressFlow(files),
  'tile-convert': (files) => onePdf(files, convertFlow),
};

// Dropped on the closed Organizar block: ask what to do with the files.
function organizeMenu(files) {
  const pdfs = files.filter(isPdf);
  const n = files.length;
  choose('O que queres fazer?', [
    { label: n > 1 ? 'Juntar num só documento' : 'Juntar ao documento', color: 'green', action: () => mergeFiles(files) },
    pdfs.length === 1 && { label: 'Dividir o PDF', color: 'orange', action: () => openSplit(pdfs[0]) },
    { label: n > 1 ? `Comprimir ${n} ficheiros` : 'Comprimir', color: 'purple', action: () => compressFlow(files) },
    pdfs.length === 1 && { label: 'Converter (ePub, Word, Imagem)', color: 'blue', action: () => convertFlow(pdfs[0]) },
  ], n > 1 ? `${n} ficheiros` : files[0].name);
}

function setupDrop() {
  let lit = null;
  const light = (el) => {
    if (el === lit) return;
    lit?.classList.remove('drop-on');
    lit = el;
    lit?.classList.add('drop-on');
  };
  const hasFiles = (e) => [...(e.dataTransfer?.types || [])].includes('Files');
  window.addEventListener('dragover', (e) => {
    e.preventDefault();
    if (!hasFiles(e)) return;
    const t = dropTarget(e.target);
    e.dataTransfer.dropEffect = t ? 'copy' : 'none';
    document.body.classList.toggle('dragging-files', !!t);
    light(t?.el || null);
  });
  const end = () => { light(null); document.body.classList.remove('dragging-files'); };
  window.addEventListener('dragleave', (e) => { if (!e.relatedTarget) end(); });
  window.addEventListener('dragend', end);
  window.addEventListener('drop', (e) => {
    e.preventDefault();
    end();
    const t = dropTarget(e.target);
    if (!t) return;
    const files = usable(e.dataTransfer?.files || []);
    if (!files.length) return toast('Só PDFs e imagens.');
    t.run(files);
  });
}

// ---------------- init ----------------

async function init() {
  // iOS Safari only applies :active (the pressed look) when a touch listener exists
  document.addEventListener('touchstart', () => {}, { passive: true });
  layoutA4();
  setupInstall();
  setupBranding();
  setupReorder($('#pages'));

  // home
  document.querySelectorAll('.group-head').forEach((h) => { h.onclick = () => openGroup(h.closest('.group').dataset.group); });
  $('#tile-scan').onclick = () => pick('camera', 'doc');
  $('#tile-import').onclick = () => pick('import', 'doc');
  $('#tile-merge').onclick = () => pick('merge', 'doc');
  $('#tile-cc').onclick = () => showView('cc');
  $('#doc-add-cam').onclick = () => pick('camera', 'doc');
  $('#doc-add-merge').onclick = () => pick('merge', 'doc');
  $('#doc-export').onclick = openExport;
  $('#doc-clear').onclick = clearAll;

  // Cartão de Cidadão
  $('#cc-back').onclick = goHome;
  $('#split-back').onclick = goHome;
  $('#tile-split').onclick = () => pick('split');
  $('#tile-compress').onclick = () => pick('compress');
  $('#tile-convert').onclick = () => pick('convert');
  $('#split-other').onclick = () => pick('split');
  $('#split-go').onclick = runSplit;
  $('#split-each').onclick = () => setCuts((i) => true);
  $('#split-every').onclick = () => { const n = Math.max(1, parseInt($('#split-n').value, 10) || 1); setCuts((i) => (i + 1) % n === 0); };
  $('#split-reset').onclick = () => setCuts(() => false);
  $('#cc-export').onclick = openExport;
  $('#cc-clear').onclick = clearAll;
  $('#cc-to-doc').onclick = ccToDoc;
  $('#slot-front').onclick = () => slotMenu('front');
  $('#slot-back').onclick = () => slotMenu('back');
  document.querySelectorAll('.side-btns button').forEach((b) => {
    b.onclick = () => pick(b.dataset.kind, b.dataset.side);
  });
  window.addEventListener('popstate', () => {
    if (!$('#editor').hidden) return;
    const v = history.state?.view;
    showView(v === 'cc' || (v === 'split' && split) ? v : 'doc', false);
  });

  $('#in-camera').onchange = onFiles;
  $('#in-import').onchange = onFiles;
  $('#in-merge').onchange = onFiles;
  $('#in-split').onchange = onFiles;
  $('#in-compress').onchange = onFiles;
  $('#in-convert').onchange = onFiles;

  setupDrop();

  window.addEventListener('resize', () => { fitTagline(); fitTileText(); });
  if (document.fonts) document.fonts.ready.then(() => { fitTagline(); fitTileText(); });

  await restore();
  const wantCC = state.mode === 'cc' || location.hash === '#cc';
  state.mode = 'doc';
  history.replaceState({ view: 'doc' }, '', location.pathname + location.search);
  if (wantCC) showView('cc'); else render();
  fitTagline();
  if (isTouch) $('#doc-hint').textContent = 'Mantém uma página premida e arrasta para mudar a ordem. Toca para editar ou apagar.';

  // no offline cache while developing locally (it would serve stale files)
  const dev = ['localhost', '127.0.0.1'].includes(location.hostname);
  if ('serviceWorker' in navigator && location.protocol !== 'file:' && !dev) {
    navigator.serviceWorker.register('sw.js').catch((e) => console.warn('SW', e));
  }
  // warm up OpenCV in the background so the first scan is fast
  setTimeout(() => loadCV().catch(() => {}), 400);
}

init();

// exposed for debugging
window.__scan = { state, loadCV, detectQuad, processPage, buildDocPdf, buildCcPdf };
