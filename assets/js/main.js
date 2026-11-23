(() => {
  const items = window.PORTFOLIO || [];
  const cats = window.CATEGORIES || [];
  const tabsEl = document.querySelector(".tabs");
  const panel = document.querySelector(".panel");
  const reduceMotion = matchMedia("(prefers-reduced-motion: reduce)").matches;

  const VIDEO_ROWS = 3;          // rows shown under the Video highlight before "show more"

  let current = cats[0]?.id;
  let subgroup = null;
  let expanded = false;
  let lbList = [];

  /* ================= LANGUAGE (EN / PT) ================= */
  const I = window.I18N || { UI: {}, TEXT: {} };
  /* English for strings that only exist in JS (static ones are read from the HTML) */
  const EN_UI = {
    "v.watch": "watch", "v.view": "view", "v.listen": "listen", "v.open": "open ↗",
    "article": "read the article ↗", "more": "show {n} more ↓", "less": "show less ↑",
    "award": "Award-winning short film", "enlarge": "Enlarge photo",
    "onBandcamp": "{t} on Bandcamp", "cover": "{t} cover", "logoAlt": "{t} logo",
    "photo.woods": "Carlos playing guitar in the woods", "photo.live": "Carlos performing live",
    "contact.copied": "copied ✓", "contact.copyFail": "select & copy",
    "lab.divisions": "divisions", "lab.half": "half a melody. keep going…",
    "lab.done1": "experiment concluded.", "lab.done2": "ideas multiply the same way.", "lab.done3": "let’s grow one together",
  };
  const enCache = {};
  const pick = () => {
    try {
      const q = new URLSearchParams(location.search).get("lang");
      if (q === "pt" || q === "en") return q;
      const saved = localStorage.getItem("cec-lang");
      if (saved === "pt" || saved === "en") return saved;
    } catch (e) {}
    return "en";                                             // English by default
  };
  let lang = pick();
  const t = (k, vars = {}) => {
    let s = (lang === "pt" && I.UI[k]) || EN_UI[k] || enCache[k] || k;
    for (const v in vars) s = s.replace(`{${v}}`, vars[v]);
    return s;
  };
  const tx = s => (s && lang === "pt" && I.TEXT[s]) || s;   // content text

  function applyStatic() {
    document.documentElement.lang = lang === "pt" ? "pt-PT" : "en";
    document.querySelectorAll("[data-i18n]").forEach(el => {
      const k = el.dataset.i18n;
      if (!(k in enCache)) enCache[k] = el.innerHTML;
      el.innerHTML = lang === "pt" && I.UI[k] ? I.UI[k] : enCache[k];
    });
    document.querySelectorAll("[data-i18n-attr]").forEach(el => {
      el.dataset.i18nAttr.split(";").forEach(pair => {
        const [attr, k] = pair.split(":");
        const ck = k + "@" + attr;
        if (!(ck in enCache)) enCache[ck] = el.getAttribute(attr) || "";
        el.setAttribute(attr, lang === "pt" && I.UI[k] ? I.UI[k] : enCache[ck]);
      });
    });
    document.querySelectorAll(".lang [data-l]").forEach(s => s.classList.toggle("on", s.dataset.l === lang));
    const sw = document.querySelector(".lang");
    sw.setAttribute("aria-checked", lang === "pt");
    sw.dataset.lang = lang;
  }

  /* ---------- helpers ---------- */
  const esc = (s = "") => String(s).replace(/[&<>"]/g, c => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;" }[c]));
  const byType = t => items.filter(i => i.type === t);
  const idx = it => items.indexOf(it);
  const kindOf = it => (it.media ? it.media.kind : null);
  const thumbOf = it => {
    if (it.thumb) return it.thumb;
    if (!it.media) return null;
    if (it.media.kind === "youtube") return `https://i.ytimg.com/vi/${it.media.id}/hq720.jpg`;
    if (it.media.kind === "image") return it.media.src;
    return null;
  };
  const img = (it, alt = "") => {
    const t = thumbOf(it);
    if (!t) return "";
    const yt = kindOf(it) === "youtube" ? ` data-yt="${it.media.id}"` : "";
    return `<img src="${esc(t)}" alt="${esc(alt)}" loading="lazy" decoding="async"${yt}>`;
  };
  const bars = (seed, n = 14) => {
    let s = "";
    for (let i = 0; i < n; i++) {
      const h = 22 + Math.abs(Math.sin(i * .7 + seed) * 50 + Math.sin(i * 1.9 + seed * 2) * 25);
      s += `<i style="height:${Math.min(92, h).toFixed(0)}%"></i>`;
    }
    return s;
  };
  const TAPES = ["t-tr", "t-tl", "t-top", "t-br", "t-side", "t-bl"];
  const tape = seed => `<span class="tape ${TAPES[Math.abs(seed) % TAPES.length]}"></span>`;
  const VERB = { youtube: "v.watch", image: "v.view", soundcloud: "v.listen", spotify: "v.listen", external: "v.open" };
  const verb = new Proxy({}, { get: (_, k) => (VERB[k] ? t(VERB[k]) : undefined) });
  const ytSrc = id => `https://www.youtube-nocookie.com/embed/${id}?autoplay=1&rel=0&modestbranding=1`;
  const scSrc = m => `https://w.soundcloud.com/player/?url=${encodeURIComponent(`https://api.soundcloud.com/tracks/${m.track}?secret_token=${m.secret}`)}&color=%237d9d86&auto_play=true&hide_related=true&show_comments=false&show_user=true&show_reposts=false&visual=false`;

  /* YouTube hq720 is missing for some videos (120px placeholder) → fall back */
  const ytFallback = e => {
    const im = e.target;
    if (!im.dataset || !im.dataset.yt || im.dataset.fb) return;
    if (e.type === "error" || im.naturalWidth <= 120) {
      im.dataset.fb = 1;
      im.src = `https://i.ytimg.com/vi/${im.dataset.yt}/mqdefault.jpg`;
    }
  };
  panel.addEventListener("load", ytFallback, true);
  panel.addEventListener("error", ytFallback, true);

  /* ================= TABS ================= */
  const buildTabs = () => {
    tabsEl.innerHTML = cats.map(c => `
    <button class="tab" role="tab" id="tab-${c.id}" data-id="${c.id}" data-color="${c.color}"
      aria-selected="${c.id === current}" tabindex="${c.id === current ? 0 : -1}" aria-controls="panel">
      ${esc(tx(c.label))}
    </button>`).join("");
  };
  buildTabs();
  panel.id = "panel";

  tabsEl.addEventListener("click", e => {
    const b = e.target.closest(".tab");
    if (b) select(b.dataset.id, true);
  });
  tabsEl.addEventListener("keydown", e => {
    if (!["ArrowRight", "ArrowLeft"].includes(e.key)) return;
    const i = cats.findIndex(c => c.id === current);
    const next = cats[(i + (e.key === "ArrowRight" ? 1 : -1) + cats.length) % cats.length];
    select(next.id, true);
    document.getElementById("tab-" + next.id).focus();
  });

  function select(id, user) {
    current = id; subgroup = null; expanded = false;
    tabsEl.querySelectorAll(".tab").forEach(t => {
      const on = t.dataset.id === id;
      t.setAttribute("aria-selected", on);
      t.tabIndex = on ? 0 : -1;
      if (on && user) t.scrollIntoView({ block: "nearest", inline: "nearest", behavior: "smooth" });
    });
    if (user) try { history.replaceState(null, "", "#" + id); } catch (e) {}
    renderPanel();
  }

  /* ================= PANEL PIECES ================= */
  const head = c => `<div class="panel-head"><h3>${esc(tx(c.label))}</h3>${c.blurb ? `<p>${esc(tx(c.blurb))}</p>` : ""}</div>`;

  function feature(it, opts = {}) {
    const k = kindOf(it);
    return `<article class="feature">
      <div>
        <p class="mono meta-line">${esc(opts.meta || [tx(it.group), it.year].filter(Boolean).join(" · "))}</p>
        <h4>${esc(tx(it.title))}</h4>
        ${opts.noRole ? "" : `<p>${esc(tx(it.role))}</p>`}
        ${it.note ? `<p class="note">${esc(tx(it.note))}</p>` : ""}
        ${it.link ? `<a class="mono go" href="${esc(it.link)}" target="_blank" rel="noopener">${t("article")}</a>` : ""}
      </div>
      <button type="button" class="shot${opts.contain ? " contain" : ""}" data-i="${idx(it)}" aria-label="${esc(verb[k] || t("v.view"))} ${esc(tx(it.title))}">
        ${tape(idx(it))}${img(it, tx(it.title))}${k === "image" ? `<span class="mono play icon" aria-hidden="true">⤢</span>` : `<span class="mono play">▶ ${verb[k] || t("v.view")}</span>`}
      </button>
    </article>`;
  }

  function row(it, n) {
    const k = kindOf(it);
    const t = img(it);
    const end = k === "external" ? "↗" : "→";
    return `<li data-i="${idx(it)}"><button type="button" class="row" data-i="${idx(it)}" ${k ? "" : "disabled"} aria-expanded="false">
      <span class="th${t ? "" : " wave"}">${t || bars(n * 1.3 + idx(it))}</span>
      <span><b>${esc(tx(it.title))}</b><small>${esc(tx(it.role))}${it.note ? ". " + esc(tx(it.note)) : ""}</small></span>
      <span class="end mono">${it.year || ""}${k ? `<span class="arr">${end}</span>` : ""}</span>
    </button></li>`;
  }

  /* ---- Video ---- */
  function videoView(c, list) {
    const feat = list.find(i => i.featured) || list[0];
    const rest = list.filter(i => i !== feat);
    const shown = expanded ? rest : rest.slice(0, VIDEO_ROWS);
    return head(c) + feature(feat) +
      `<ul class="rows">${shown.map(row).join("")}</ul>` +
      (rest.length > VIDEO_ROWS ? `<button type="button" class="mono more" data-more>${expanded ? t("less") : t("more", { n: rest.length - VIDEO_ROWS })}</button>` : "");
  }

  /* ---- Sound design: highlight + sub-sections ---- */
  function soundView(c, list) {
    const feat = list.find(i => i.featured) || list[0];
    const rest = list.filter(i => i !== feat);
    const groups = [...new Set(rest.map(i => i.group))];
    return head(c) + feature(feat, { meta: feat.note ? t("award") : tx(feat.group) }) +
      groups.map(g => `<p class="mono subhead">${esc(tx(g))}</p><ul class="rows">${rest.filter(i => i.group === g).map(row).join("")}</ul>`).join("");
  }

  /* ---- Image ---- */
  function imageView(c, list) {
    const groups = [...new Set(list.map(i => i.group))];
    subgroup = subgroup || groups[0];
    const shown = list.filter(i => i.group === subgroup);
    const tabs = `<div class="subtabs">${groups.map(g => `<button type="button" data-sub="${esc(g)}" aria-pressed="${g === subgroup}">${esc(tx(g))} · ${list.filter(i => i.group === g).length}</button>`).join("")}</div>`;
    let body = "";
    if (subgroup === "Scientific illustration") {
      const feat = shown.find(i => i.featured) || shown[0];
      const rest = shown.filter(i => i !== feat);
      lbList = [feat, ...rest];
      body = feature(feat, { meta: [tx(feat.role), feat.year].filter(Boolean).join(" · "), contain: true, noRole: true }) +
        `<ul class="cards">${rest.map(it => `<li><button type="button" class="card" data-i="${idx(it)}">
          ${img(it, tx(it.title))}
          <span class="mono">${esc([tx(it.role), it.year].filter(Boolean).join(" · "))}</span>
          <b>${esc(tx(it.title))}</b>
        </button></li>`).join("")}</ul>`;
    } else if (subgroup === "Photography") {
      lbList = shown;
      body = `<div class="photos">${shown.map(it => `<button type="button" data-i="${idx(it)}" data-bare aria-label="${esc(t("enlarge"))}"><img src="${esc(it.media.src)}" alt="${esc(tx(it.title))}" decoding="async"></button>`).join("")}</div>`;
    } else {
      lbList = shown;
      /* frequency-map layout on an 11×10 grid (tiles 5×5, 3×3, 2×2; no gaps):
         row-start / col-start / row-end / col-end, in the order level 1 → 2 → 3 */
      const AREAS = ["1/1/6/6", "6/7/11/12",                               // level 1
                     "1/6/4/9", "1/9/4/12", "8/1/11/4", "8/4/11/7",        // level 2
                     "4/6/6/8", "4/8/6/10", "4/10/6/12", "6/1/8/3", "6/3/8/5", "6/5/8/7"]; // level 3
      const ordered = [1, 2, 3].flatMap(l => shown.filter(i => i.level === l));
      body = `<div class="logo-wrap"><ul class="logos">${ordered.map((it, n) => `<li class="l${it.level || 3}" style="grid-area:${AREAS[n] || "auto"}">
          <button type="button" class="logo" data-i="${idx(it)}" aria-label="${esc(tx(it.title))}">${img(it, t("logoAlt", { t: tx(it.title) }))}</button>
        </li>`).join("")}</ul></div>`;
    }
    return head(c) + tabs + body;
  }

  /* ---- Singer-songwriter ---- */
  function songsView(c, list) {
    const P = window.SONG_PHOTOS || { row: [] };
    return head(c) +
      (P.wide ? `<div class="strip"><img src="${esc(P.wide)}" alt="${esc(t("photo.woods"))}" loading="lazy"></div>` : "") +
      `<ul class="disc">${list.map(it => {
          const m = it.media;
          const isSpotify = m && m.kind === "spotify";
          return `<li>
            <a class="cover" href="${esc(it.bandcamp || "#")}" target="_blank" rel="noopener" aria-label="${esc(t("onBandcamp", { t: it.title }))}"><img src="${esc(it.cover)}" alt="${esc(t("cover", { t: it.title }))}" loading="lazy"></a>
            <div>
              <span class="mono">${esc([it.artist, tx(it.group)].filter(Boolean).join(" · "))}</span>
              <h4>${esc(it.title)}</h4>
              <p>${esc(tx(it.role))}</p>
              ${it.listen ? `<a class="mono" href="${esc(it.listen.href)}" target="_blank" rel="noopener">${esc(tx(it.listen.label))} ↗</a>` : ""}
            </div>
            ${isSpotify ? `<div class="spotify-slot"><iframe src="https://open.spotify.com/embed/album/${m.album}?utm_source=generator" title="${esc(it.title)} on Spotify" loading="lazy" allow="autoplay; clipboard-write; encrypted-media; fullscreen; picture-in-picture"></iframe></div>` : ""}
          </li>`;
        }).join("")}</ul>
      <div class="photo-row">${(P.row || []).map((src, i) => `<figure>${tape(i * 2 + 1)}<img src="${esc(src)}" alt="${esc(t("photo.live"))}" decoding="async"></figure>`).join("")}</div>`;
  }

  function renderPanel() {
    const c = cats.find(x => x.id === current);
    const list = byType(current);
    panel.dataset.color = c.color;
    panel.setAttribute("aria-labelledby", "tab-" + c.id);
    panel.innerHTML = current === "image" ? imageView(c, list)
      : current === "sound" ? soundView(c, list)
      : current === "songs" ? songsView(c, list)
      : videoView(c, list);
    panel.classList.remove("panel-in"); void panel.offsetWidth; panel.classList.add("panel-in");
    refreshParallax();
  }

  /* ================= INTERACTION ================= */
  function closeOpenRows(except) {
    panel.querySelectorAll("li.open").forEach(li => {
      if (li === except) return;
      li.classList.remove("open");
      li.querySelector(".row").setAttribute("aria-expanded", "false");
      li.querySelector(".player")?.remove();
    });
  }
  function stopFeatures(except) {
    panel.querySelectorAll(".shot.playing").forEach(s => {
      if (s === except) return;
      s.classList.remove("playing");
      const it = items[+s.dataset.i];
      s.innerHTML = `${tape(idx(it))}${img(it, tx(it.title))}<span class="mono play">▶ ${verb[kindOf(it)]}</span>`;
    });
  }

  panel.addEventListener("click", e => {
    const sub = e.target.closest("[data-sub]");
    if (sub) { subgroup = sub.dataset.sub; renderPanel(); return; }
    if (e.target.closest("[data-more]")) {
      expanded = !expanded; renderPanel();
      if (!expanded) panel.scrollIntoView({ behavior: "smooth", block: "start" });
      return;
    }
    const el = e.target.closest("[data-i]");
    if (!el || el.tagName === "LI") return;
    const it = items[+el.dataset.i];
    const m = it.media;
    if (!m) return;

    if (m.kind === "external") { window.open(m.href, "_blank", "noopener"); return; }
    if (m.kind === "image") { openViewer(it, "bare" in el.dataset); return; }

    /* inline playback */
    if (el.classList.contains("shot")) {
      if (el.classList.contains("playing")) return;
      closeOpenRows(); stopFeatures(el);
      el.classList.add("playing");
      el.innerHTML = `<iframe class="embed" src="${ytSrc(m.id)}" title="${esc(tx(it.title))}" allow="autoplay; encrypted-media; picture-in-picture; fullscreen" allowfullscreen></iframe>`;
      return;
    }
    if (el.classList.contains("row")) {
      const li = el.closest("li");
      const wasOpen = li.classList.contains("open");
      closeOpenRows(); stopFeatures();
      if (wasOpen) return;
      li.classList.add("open");
      el.setAttribute("aria-expanded", "true");
      const frame = m.kind === "youtube"
        ? `<iframe class="yt" src="${ytSrc(m.id)}" title="${esc(it.title)}" allow="autoplay; encrypted-media; picture-in-picture; fullscreen" allowfullscreen></iframe>`
        : `<iframe class="sc" src="${scSrc(m)}" title="${esc(it.title)}" allow="autoplay"></iframe>`;
      li.insertAdjacentHTML("beforeend", `<div class="player">${frame}</div>`);
      const r = li.getBoundingClientRect();
      if (r.top < 80 || r.top > innerHeight * .6) li.scrollIntoView({ behavior: "smooth", block: "start" });
    }
  });

  /* ================= VIEWER (images) ================= */
  const lb = document.getElementById("lightbox");
  const $ = s => lb.querySelector(s);
  let cur = 0, bare = false;
  function show(i) {
    cur = (i + lbList.length) % lbList.length;
    const it = lbList[cur];
    $(".lb-media").innerHTML = `<img src="${esc(it.media.src)}" alt="${esc(tx(it.title))}">`;
    $(".lb-group").textContent = bare ? "" : [tx(it.role), it.year].filter(Boolean).join(" · ");
    $(".lb-title").textContent = bare ? "" : tx(it.title);
    $(".lb-role").textContent = "";
    $(".lb-note").textContent = bare ? "" : tx(it.note) || "";
    const link = $(".lb-link");
    link.textContent = !bare && it.link ? t("article") : "";
    if (it.link) link.href = it.link; else link.removeAttribute("href");
    $(".lb-count").textContent = `${String(cur + 1).padStart(2, "0")} / ${String(lbList.length).padStart(2, "0")}`;
  }
  function openViewer(it, isBare) {
    bare = isBare; lb.classList.toggle("bare", bare);
    show(lbList.indexOf(it));
    if (!lb.open) lb.showModal();
    document.body.style.overflow = "hidden";
  }
  lb.addEventListener("close", () => { $(".lb-media").innerHTML = ""; document.body.style.overflow = ""; });
  $(".lb-close").addEventListener("click", () => lb.close());
  $(".lb-prev").addEventListener("click", () => show(cur - 1));
  $(".lb-next").addEventListener("click", () => show(cur + 1));
  lb.addEventListener("click", e => { if (e.target === lb || e.target.classList.contains("lb-inner") || e.target.classList.contains("lb-media")) lb.close(); });
  document.addEventListener("keydown", e => {
    if (!lb.open) return;
    if (e.key === "ArrowRight") show(cur + 1);
    if (e.key === "ArrowLeft") show(cur - 1);
  });
  let touchX = null;
  lb.addEventListener("touchstart", e => { touchX = e.touches[0].clientX; }, { passive: true });
  lb.addEventListener("touchend", e => {
    if (touchX == null) return;
    const dx = e.changedTouches[0].clientX - touchX;
    if (Math.abs(dx) > 60) show(cur + (dx < 0 ? 1 : -1));
    touchX = null;
  });

  /* ================= PARALLAX ================= */
  let pxEls = [];
  function refreshParallax() {
    pxEls = [...document.querySelectorAll("[data-speed]"), ...document.querySelectorAll(".strip img")];
    tick();
  }
  let ticking = false;
  function tick() {
    ticking = false;
    if (reduceMotion) return;
    const mid = innerHeight / 2;
    for (const el of pxEls) {
      const r = (el.classList.contains("sticker") || el.dataset.speed ? el.parentElement : el.parentElement).getBoundingClientRect();
      if (r.bottom < -200 || r.top > innerHeight + 200) continue;
      const d = r.top + r.height / 2 - mid;
      if (el.dataset.speed) el.style.translate = `0 ${(d * +el.dataset.speed).toFixed(1)}px`;
      else el.style.transform = `translate3d(0, ${(d * -0.18).toFixed(1)}px, 0)`;
    }
  }
  addEventListener("scroll", () => { if (!ticking) { ticking = true; requestAnimationFrame(tick); } }, { passive: true });
  addEventListener("resize", tick);

  /* ================= INIT ================= */
  applyStatic();
  let eggRefresh = () => {};
  function setLang(l) {
    if (l === lang) return;
    lang = l;
    try { localStorage.setItem("cec-lang", lang); } catch (e) {}
    applyStatic();
    buildTabs();
    renderPanel();
    if (lb.open) show(cur);
    eggRefresh();
  }
  document.querySelector(".lang").addEventListener("click", () => setLang(lang === "pt" ? "en" : "pt"));
  const fromHash = location.hash.slice(1);
  select(cats.some(c => c.id === fromHash) ? fromHash : current, false);
  if (cats.some(c => c.id === fromHash)) document.getElementById("work").scrollIntoView();

  /* about chips jump to their folder */
  document.querySelectorAll("[data-tab]").forEach(a => a.addEventListener("click", e => {
    e.preventDefault();
    select(a.dataset.tab, true);
    document.getElementById("work").scrollIntoView({ behavior: reduceMotion ? "auto" : "smooth" });
  }));

  /* nav state */
  const links = [...document.querySelectorAll(".nav a")];
  const spy = new IntersectionObserver(entries => entries.forEach(en => {
    if (en.isIntersecting) links.forEach(a => a.classList.toggle("active", a.getAttribute("href") === "#" + en.target.id));
  }), { rootMargin: "-45% 0px -50% 0px" });
  ["about", "work", "contact"].forEach(id => spy.observe(document.getElementById(id)));

  /* reveal */
  const rv = new IntersectionObserver(entries => entries.forEach(en => {
    if (en.isIntersecting) { en.target.classList.add("in"); rv.unobserve(en.target); }
  }), { threshold: .1 });
  document.querySelectorAll(".reveal").forEach(el => rv.observe(el));

  /* copy email */
  document.querySelector(".copy").addEventListener("click", async e => {
    const b = e.currentTarget;
    try { await navigator.clipboard.writeText(b.dataset.copy); b.textContent = t("contact.copied"); }
    catch { b.textContent = t("contact.copyFail"); }
    setTimeout(() => (b.textContent = t("contact.copy")), 1800);
  });

  document.getElementById("year").textContent = new Date().getFullYear();

  /* ================= EASTER EGG: petri dish ================= */
  (() => {
    const cv = document.querySelector(".dish");
    if (!cv) return;
    const ctx = cv.getContext("2d");
    const W = cv.width, R = W / 2 - 18, C = W / 2;
    const TAPS = 16;                                     // divisions until the experiment concludes
    const hint = document.querySelector(".dish-hint");
    const countEl = document.querySelector(".lab .count");
    const notes = document.querySelector(".lab-notes");
    const reset = document.querySelector(".lab-reset");
    const expEl = document.querySelector(".exp-n");
    const timbreEl = document.querySelector(".timbre");
    const fills = ["#c3d8c6", "#c4d9ee", "#efdf9f", "#efc6bb"];
    let cells, audio, divisions, done, msgState = null, exp = 1;
    try { exp = Math.max(1, +localStorage.getItem("cec-experiment") || 1); } catch (e) {}

    /* ---- sound: one timbre per experiment ---- */
    const TIMBRES = ["glass", "marimba", "music box", "felt piano", "bell"];
    const ac = () => {
      audio = audio || new (window.AudioContext || window.webkitAudioContext)();
      if (audio.state === "suspended") audio.resume();
      return audio;
    };
    function voice(freq, when, len, vol, timbre) {
      const a = ac(), out = a.createGain();
      out.connect(a.destination);
      const env = (g, attack, peak, decay) => {
        g.gain.setValueAtTime(0, when);
        g.gain.linearRampToValueAtTime(peak, when + attack);
        g.gain.exponentialRampToValueAtTime(.0001, when + decay);
      };
      const osc = (type, f, gain, detune = 0) => {
        const o = a.createOscillator(), g = a.createGain();
        o.type = type; o.frequency.value = f; o.detune.value = detune; g.gain.value = gain;
        o.connect(g).connect(out); o.start(when); o.stop(when + len + .1);
        return o;
      };
      if (timbre === "glass") {
        env(out, .01, vol, len);
        osc("sine", freq, 1); osc("triangle", freq * 2, .22);
      } else if (timbre === "marimba") {
        env(out, .004, vol * 1.2, Math.min(len, .9));
        osc("sine", freq, 1); osc("sine", freq * 4, .18);
      } else if (timbre === "music box") {
        env(out, .002, vol * .9, len * .9);
        osc("sine", freq * 2, 1); osc("sine", freq * 6.02, .08);
      } else if (timbre === "felt piano") {
        freq /= 2;                                     /* one octave lower */
        const lp = a.createBiquadFilter(); lp.type = "lowpass"; lp.frequency.value = 1400;
        out.disconnect(); out.connect(lp).connect(a.destination);
        env(out, .008, vol * .8, len);
        osc("triangle", freq, 1); osc("sawtooth", freq, .12, 6); osc("sine", freq * 2, .2);
      } else { /* bell: simple FM */
        env(out, .002, vol, len * 1.3);
        const car = a.createOscillator(), mod = a.createOscillator(), mg = a.createGain();
        car.frequency.value = freq; mod.frequency.value = freq * 3.5;
        mg.gain.setValueAtTime(freq * 2.2, when); mg.gain.exponentialRampToValueAtTime(1, when + len);
        mod.connect(mg).connect(car.frequency); car.connect(out);
        car.start(when); mod.start(when); car.stop(when + len * 1.3 + .1); mod.stop(when + len * 1.3 + .1);
      }
    }
    const timbre = () => TIMBRES[(exp - 1) % TIMBRES.length];
    const hz = semis => 261.63 * Math.pow(2, semis / 12);
    const SCALE = [0, 2, 4, 7, 9];                       // major pentatonic, rising each division
    function playStep(n) {
      try { voice(hz(SCALE[n % 5] + 12 * Math.floor(n / 5)), ac().currentTime, 1.3, .16, timbre()); } catch (e) {}
    }
    function playFinale() {
      try {
        const t = ac().currentTime;
        [0, 4, 7, 12, 16, 19, 24].forEach((s, i) => voice(hz(s), t + i * .07, 2.6, .12, timbre()));
        voice(hz(-12), t, 3, .1, timbre());
      } catch (e) {}
    }

    function init() {
      cells = [{ x: C, y: C, r: 70, vx: 0, vy: 0, t: Math.random() * 6, f: 0, born: 0 }];
      divisions = 0; done = false;
      msgState = null;
      reset.hidden = true;
      labels();
    }

    /* everything in the notes that depends on language */
    function labels() {
      countEl.textContent = `${divisions} / ${TAPS} ${t("lab.divisions")}`;
      expEl.textContent = String(exp).padStart(3, "0");
      timbreEl.textContent = tx(timbre());
      notes.querySelector(".lab-msg")?.remove();
      const msg = msgState === "half" ? t("lab.half")
        : msgState === "done" ? `<span class="lab-done">${t("lab.done1")}</span><span class="lab-clean">${t("lab.done2")}<br><a href="mailto:carlosecosta@outlook.pt?subject=Let%E2%80%99s%20grow%20something">${t("lab.done3")}</a></span>`
        : null;
      if (msg) notes.querySelector(".lab-line").insertAdjacentHTML("afterend", `<p class="lab-msg">${msg}</p>`);
    }
    eggRefresh = labels;

    function divide(px, py) {
      if (done) return;
      let best = null, bd = Infinity;
      for (const c of cells) { const d = Math.hypot(c.x - px, c.y - py) - c.r; if (d < bd) { bd = d; best = c; } }
      if (!best) return;
      const a = Math.random() * Math.PI * 2, r = Math.max(8, best.r * .72), kick = 2.4, now = performance.now();
      cells.push({ x: best.x, y: best.y, r, vx: -Math.cos(a) * kick, vy: -Math.sin(a) * kick, t: Math.random() * 6, f: (best.f + 1) % 4, born: now });
      best.r = r; best.vx += Math.cos(a) * kick; best.vy += Math.sin(a) * kick; best.born = now;
      divisions++;
      hint && hint.classList.add("gone");
      if (divisions === 8) msgState = "half";
      if (divisions >= TAPS) {
        done = true; playFinale();
        cells.forEach(c => (c.born = now + Math.random() * 300));
        msgState = "done";
        reset.hidden = false;
      } else playStep(divisions - 1);
      labels();
    }

    function step() {
      const target = Math.min(70, R * .62 / Math.sqrt(cells.length));
      for (const c of cells) {
        c.r += (target - c.r) * .025;
        c.t += .02;
        c.vx += (Math.random() - .5) * .06; c.vy += (Math.random() - .5) * .06;
        c.vx *= .94; c.vy *= .94;
        c.x += c.vx; c.y += c.vy;
        const dx = c.x - C, dy = c.y - C, d = Math.hypot(dx, dy) || .01, lim = R - c.r;
        if (d > lim) { c.x = C + dx / d * lim; c.y = C + dy / d * lim; c.vx *= -.4; c.vy *= -.4; }
      }
      for (let i = 0; i < cells.length; i++) for (let j = i + 1; j < cells.length; j++) {
        const a = cells[i], b = cells[j];
        const dx = b.x - a.x, dy = b.y - a.y, d = Math.hypot(dx, dy) || .01, min = a.r + b.r + 2;
        if (d < min) {
          const push = (min - d) * .08, ux = dx / d, uy = dy / d;
          a.vx -= ux * push; a.vy -= uy * push; b.vx += ux * push; b.vy += uy * push;
        }
      }
    }

    function draw(now) {
      ctx.clearRect(0, 0, W, W);
      for (const c of cells) {
        const age = Math.max(0, Math.min(1, (now - c.born) / 450));
        const wob = 1 + Math.sin(c.t * 2) * .025 + (1 - age) * .12 * Math.sin(age * Math.PI * 3);
        ctx.save();
        ctx.translate(c.x, c.y);
        ctx.rotate(c.t * .2);
        ctx.scale(wob, 2 - wob);
        ctx.beginPath(); ctx.arc(0, 0, c.r, 0, Math.PI * 2);
        ctx.fillStyle = fills[c.f] + "cc"; ctx.fill();
        ctx.lineWidth = 2; ctx.strokeStyle = done ? "#46524a" : "#7d9d86"; ctx.stroke();
        ctx.beginPath(); ctx.arc(c.r * .18, -c.r * .12, c.r * .3, 0, Math.PI * 2);
        ctx.fillStyle = "#46524a"; ctx.globalAlpha = .55; ctx.fill(); ctx.globalAlpha = 1;
        ctx.restore();
      }
    }

    let running = false, visible = false;
    function loop(now) {
      if (!visible) { running = false; return; }
      if (!reduceMotion) step();
      draw(now);
      requestAnimationFrame(loop);
    }
    const start = () => { if (!running) { running = true; requestAnimationFrame(loop); } };
    new IntersectionObserver(([en]) => { visible = en.isIntersecting; if (visible) start(); }).observe(cv);

    cv.addEventListener("pointerdown", e => {
      const r = cv.getBoundingClientRect();
      divide((e.clientX - r.left) / r.width * W, (e.clientY - r.top) / r.height * W);
      visible = true; start();
    });
    cv.tabIndex = 0;
    cv.addEventListener("keydown", e => { if (e.key === "Enter" || e.key === " ") { e.preventDefault(); divide(C + (Math.random() - .5) * 80, C + (Math.random() - .5) * 80); } });
    reset.addEventListener("click", () => {
      exp++;
      try { localStorage.setItem("cec-experiment", exp); } catch (e) {}
      init(); draw(performance.now());
      try { voice(hz(7), ac().currentTime, .8, .12, timbre()); } catch (e) {}   // preview the new timbre
    });
    init(); draw(0);
  })();
})();
