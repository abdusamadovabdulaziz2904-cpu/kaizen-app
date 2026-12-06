// Лист этапов — карта потока: этапы идут слева направо, под этапом можно добавить параллельные этапы.
// У каждого этапа: время, исполнители, полезное время и потери по видам. КПД = полезное ÷ общее.
// Параллельные этапы идут одновременно, поэтому в итог процесса берётся самый долгий этап столбца.
// У каждого пользователя один лист: документ stages/{uid}. Сохраняется сам через секунду после правки.
import { doc, getDoc, setDoc } from "https://www.gstatic.com/firebasejs/10.12.2/firebase-firestore.js";
import { uid } from "./data.js";
import { t, locale } from "./i18n.js";

const MAX_CARDS = 300;
const SAVE_DELAY = 900;
const COL_W = 176, GAP = 34;           // ширина карточки и промежутка со стрелкой, px
// виды времени этапа: ключ, подпись, цвет полосы
const KINDS = [
  { k: "v", label: () => t("Полезное"), short: () => t("П"), color: "var(--value)" },
  { k: "tr", label: () => t("Транспортировка"), short: () => t("Т"), color: "#e8833a" },
  { k: "wt", label: () => t("Ожидание"), short: () => t("О"), color: "#d9a21b" },
  { k: "ws", label: () => t("Потери"), short: () => t("П+"), color: "#d9534f" },
  { k: "un", label: () => t("Не определено"), short: () => t("Н"), color: "#b9bdb8" },
];
const TAG_COLORS = ["#d64545", "#8e44ad", "#e67e22", "#2e86de", "#c0841a", "#16a085", "#c2185b", "#5d6d7e"];

const st = { cols: [], proc: null, loaded: false, owner: "", sel: null, msg: "", ok: false, timer: null, saving: false, confirmDel: false };

const n0 = (x) => Math.max(0, Math.round((Number(String(x ?? "").replace(",", ".")) || 0) * 10) / 10);
const fmt = (s, d = 1) => (Math.round(s * 10 ** d) / 10 ** d).toLocaleString(locale, { minimumFractionDigits: d, maximumFractionDigits: d });
const newId = () => (crypto.randomUUID ? crypto.randomUUID() : String(Date.now() + Math.random())).slice(0, 12);
const newCard = () => ({ id: newId(), name: "", time: "", workers: "", file: "", v: 0, tr: 0, wt: 0, ws: 0, un: 0 });
const defProc = () => ({ name: "", note: "", portions: 1, takt: 0 });
const total = (c) => KINDS.reduce((s, x) => s + n0(c[x.k]), 0);
const kpd = (c) => { const tt = total(c); return tt ? Math.round((n0(c.v) / tt) * 100) : 0; };
const kpdColor = (p) => (p >= 75 ? "var(--value)" : p >= 40 ? "#d9822b" : "#d64545");
const tagColor = (s) => { let h = 0; for (const ch of s) h = (h * 31 + ch.charCodeAt(0)) >>> 0; return TAG_COLORS[h % TAG_COLORS.length]; };
const workers = (c) => String(c.workers || "").split(",").map((x) => x.trim()).filter(Boolean).slice(0, 4);
const count = () => st.cols.reduce((a, col) => a + col.length, 0);
// самый долгий этап столбца — он задаёт время столбца
const lead = (col) => col.reduce((b, c) => (total(c) > total(b) ? c : b), col[0]);
function findCard(id) {
  for (let i = 0; i < st.cols.length; i++) {
    const j = st.cols[i].findIndex((c) => c.id === id);
    if (j >= 0) return { c: st.cols[i][j], col: i, lane: j };
  }
  return null;
}

// ── загрузка и сохранение ────────────────────────────────────
const cleanCard = (c) => ({
  id: String(c?.id || newId()).slice(0, 40), name: String(c?.name ?? "").slice(0, 120), time: String(c?.time ?? "").slice(0, 40),
  workers: String(c?.workers ?? "").slice(0, 120), file: String(c?.file ?? "").slice(0, 120),
  v: n0(c?.v), tr: n0(c?.tr), wt: n0(c?.wt), ws: n0(c?.ws), un: n0(c?.un),
});
function fromDoc(d) {
  st.proc = { ...defProc(), ...(d?.process || {}) };
  st.proc.portions = Math.max(1, Math.round(Number(st.proc.portions) || 1));
  st.proc.takt = n0(st.proc.takt);
  const cards = Array.isArray(d?.cards) ? d.cards.slice(0, MAX_CARDS) : [];
  const cols = [];
  if (cards.some((c) => "col" in c)) {
    for (const c of cards) { const i = Math.max(0, Math.min(99, Number(c.col) || 0)); (cols[i] ||= []).push({ ...cleanCard(c), lane: Number(c.lane) || 0 }); }
    st.cols = cols.filter(Boolean).map((col) => col.sort((a, b) => a.lane - b.lane).map(({ lane, ...c }) => c));
  } else {
    // старый вид листа (карточки с вложенными подэтапами): этап → столбец, подэтапы → параллельные этапы
    const flat = (c) => [{ ...cleanCard(c), ws: n0(c.w) }, ...(c.kids || []).flatMap(flat)];
    st.cols = cards.map((c) => flat(c));
  }
}
function toDoc() {
  const cards = [];
  st.cols.forEach((col, i) => col.forEach((c, j) => cards.push({ ...cleanCard(c), col: i, lane: j })));
  const p = st.proc;
  return {
    owner: st.owner, cards,
    process: { name: String(p.name || "").slice(0, 120), note: String(p.note || "").slice(0, 2000), portions: Math.max(1, Math.round(Number(p.portions) || 1)), takt: n0(p.takt) },
    updated_at: new Date().toISOString(),
  };
}
async function load(db) {
  st.owner = uid();
  try {
    const s = await getDoc(doc(db, "stages", st.owner));
    fromDoc(s.exists() ? s.data() : null);
    st.msg = ""; st.loadErr = false;
  } catch (e) {
    // лист не загрузился: показываем пустой, но не сохраняем — иначе пустой лист запишется поверх настоящего
    fromDoc(null); st.loadErr = true; st.ok = false;
    st.msg = t("Не удалось загрузить лист:") + " " + (e.code || e.message) + ". " + t("Изменения не сохраняются — обновите страницу.");
  }
  st.loaded = true;
}
function schedule(ctx) {
  clearTimeout(st.timer); st.timer = null;
  if (st.loadErr) return note(ctx.view, st.msg);
  note(ctx.view, "");
  st.ctx = ctx;
  st.timer = setTimeout(() => { st.timer = null; save(ctx); }, SAVE_DELAY);
}
// страница уходит с экрана (закрыли вкладку, заблокировали телефон) — сохранить сразу, не ждать паузы
function flush() { if (st.timer && st.ctx) { clearTimeout(st.timer); st.timer = null; save(st.ctx); } }
addEventListener("pagehide", flush);
document.addEventListener("visibilitychange", () => { if (document.visibilityState === "hidden") flush(); });
async function save(ctx) {
  if (!st.owner || st.loadErr) return; // не вошёл или лист не загрузился — сохранять нельзя
  if (st.saving) { schedule(ctx); return; }
  st.saving = true;
  note(ctx.view, t("Сохраняю…"), true);
  try { await setDoc(doc(ctx.db, "stages", st.owner), toDoc()); note(ctx.view, "✓ " + t("Сохранено"), true); }
  catch (e) { note(ctx.view, t("Не удалось сохранить:") + " " + (e.code || e.message)); }
  finally { st.saving = false; }
}
function note(view, text, ok = false) {
  st.msg = text; st.ok = ok;
  const m = view.querySelector("#stMsg"); if (!m) return;
  m.textContent = text; m.className = ok ? "sub ok-msg" : "error";
}

// ── отрисовка ────────────────────────────────────────────────
export async function renderStages(ctx) {
  const { view, db } = ctx;
  if (!st.loaded || st.loadErr || st.owner !== uid()) { view.innerHTML = `<div class="empty">${t("Загружаю…")}</div>`; await load(db); }
  draw(ctx);
}

function cardHtml(c, i, j, esc) {
  const p = st.proc, tt = total(c), k = kpd(c), per = tt / p.portions, perV = n0(c.v) / p.portions;
  const over = p.takt > 0 && per > p.takt;
  const bar = KINDS.map((x) => n0(c[x.k]) ? `<i style="width:${(n0(c[x.k]) / tt) * 100}%;background:${x.color}"></i>` : "").join("");
  return `
  <div class="vsm-card ${st.sel === c.id ? "sel" : ""}" data-card="${esc(c.id)}" tabindex="0">
    <div class="vsm-top"><span>${t("Этап {n}", { n: i + 1 })}${j ? "." + (j + 1) : ""}</span><b>${esc(c.time)}</b></div>
    <div class="vsm-name">${esc(c.name) || `<span class="muted">${t("Без названия")}</span>`}</div>
    <div class="vsm-tags">${workers(c).map((w) => `<span style="background:${tagColor(w)}">${esc(w)}</span>`).join("")}</div>
    <div class="vsm-row"><span>${t("t общее")}</span><b>${fmt(tt)} ${t("с")}</b></div>
    <div class="vsm-row v"><span>${t("t полезное")}</span><b>${fmt(n0(c.v))} ${t("с")}</b></div>
    <div class="vsm-per">
      <div class="h">${t("На 1 порцию (÷{n})", { n: p.portions })}</div>
      <div>${t("общее {a} с · полезное {b} с", { a: fmt(per, 2), b: fmt(perV, 2) })}</div>
      ${p.takt ? `<div class="takt"><span>${t("t такта")}</span><b class="${over ? "over" : ""}">${fmt(p.takt, 0)} ${t("с")}</b></div>` : ""}
    </div>
    <div class="vsm-kpd" style="color:${tt ? kpdColor(k) : "var(--muted)"}">${t("КПД {p}%", { p: k })}</div>
    <div class="vsm-bar">${bar}</div>
    <div class="vsm-mini">${KINDS.map((x) => `${x.short()} ${fmt(n0(c[x.k]))}`).join(" · ")}</div>
    ${c.file ? `<div class="vsm-file">${esc(c.file)}</div>` : ""}
  </div>`;
}

function draw(ctx) {
  const { view, esc } = ctx;
  const p = st.proc;
  const leads = st.cols.map(lead);
  const sumV = leads.reduce((s, c) => s + n0(c.v), 0), sumT = leads.reduce((s, c) => s + total(c), 0);
  const pk = sumT ? Math.round((sumV / sumT) * 1000) / 10 : 0;
  const perPortion = sumT / p.portions;
  const n = st.cols.length;
  const mapW = n * COL_W + Math.max(0, n - 1) * GAP + GAP + 60;
  // перерисовка не должна сбрасывать прокрутку карты и страницы
  const keepX = view.querySelector(".vsm-scroll")?.scrollLeft || 0, keepY = scrollY;

  view.innerHTML = `
    <div class="vsm-head">
      <div class="vsm-title">
        <input class="vsm-proc" data-p="name" value="${esc(p.name)}" maxlength="120" placeholder="${esc(t("Лист этапов"))}">
        <input class="vsm-sub" data-p="note" value="${esc(p.note)}" maxlength="300" placeholder="${esc(t("Процесс: что разбираем, по каким видео, даты"))}">
      </div>
      <div class="vsm-kpis">
        <div><b style="color:var(--value)">${fmt(sumV)} ${t("с")}</b><span>${t("время полезное")}</span></div>
        <div><b>${fmt(sumT)} ${t("с")}</b><span>${t("время общее")}</span></div>
        <div><b style="color:${sumT ? kpdColor(pk) : "var(--muted)"}">${fmt(pk)}%</b><span>${t("КПД процесса")}</span></div>
        <div><b style="color:#2e86de">${fmt(perPortion, 2)} ${t("с")}</b><span>${t("на 1 порцию (÷{n})", { n: p.portions })}${p.takt ? " · " + t("такт {t} с", { t: fmt(p.takt, 0) }) : ""}</span></div>
      </div>
    </div>
    <div class="vsm-settings">
      <label class="field"><span>${t("Порций за разбор")}</span><input type="number" min="1" step="1" data-p="portions" value="${p.portions}"></label>
      <label class="field"><span>${t("Время такта, сек")}</span><input type="number" min="0" step="0.1" data-p="takt" value="${p.takt || ""}" placeholder="—"></label>
      <p class="${st.ok ? "sub ok-msg" : "error"}" id="stMsg">${esc(st.msg)}</p>
    </div>

    <div class="vsm-scroll">
      <div class="vsm-map" style="width:${mapW}px">
        ${st.cols.map((col, i) => `
          <div class="vsm-col">
            ${col.map((c, j) => cardHtml(c, i, j, esc)).join("")}
            <button class="vsm-add-par" data-par="${i}">＋ ${t("Параллельный этап")}</button>
          </div>
          <div class="vsm-arrow">${i < n - 1 ? "→" : ""}</div>`).join("")}
        <button class="vsm-add-col" id="stAddCol" title="${esc(t("Добавить этап справа"))}">＋<span>${t("Этап")}</span></button>
      </div>
      ${n ? timelineHtml(leads) : ""}
    </div>
    ${n ? "" : `<div class="box empty">${t("Этапов пока нет. Нажмите «＋ Этап» — этапы идут слева направо, под каждым можно добавить параллельные.")}</div>`}
    <div id="stEditor"></div>
    ${n ? compositionHtml(leads, sumT) : ""}`;

  bind(ctx);
  drawEditor(ctx);
  view.querySelector(".vsm-scroll").scrollLeft = keepX;
  if (Math.abs(scrollY - keepY) > 1) scrollTo({ top: keepY });
}

// линия времени: сверху полезное, снизу общее (по самому долгому этапу столбца)
function timelineHtml(leads) {
  const n = leads.length, W = n * COL_W + (n - 1) * GAP, hi = 30, lo = 52;
  let d = `M0 ${hi}`;
  leads.forEach((_, i) => {
    const x0 = i * (COL_W + GAP);
    d += ` L${x0 + COL_W} ${hi}`;
    if (i < n - 1) d += ` L${x0 + COL_W} ${lo} L${x0 + COL_W + GAP} ${lo} L${x0 + COL_W + GAP} ${hi}`;
  });
  const labels = leads.map((c, i) => {
    const x = i * (COL_W + GAP) + COL_W / 2;
    return `<text x="${x}" y="${hi - 10}" class="tv">${fmt(n0(c.v))}</text><text x="${x}" y="${hi + 22}" class="tt">${fmt(total(c))}</text>`;
  }).join("");
  return `
    <div class="vsm-tl">
      <div class="vsm-tl-h"><b>${t("Линия времени")}</b><span>${t("сверху — t полезное, снизу — t общее, с")}</span></div>
      <svg width="${W}" height="64" viewBox="0 0 ${W} 64"><path d="${d}" class="ln"/>${labels}</svg>
    </div>`;
}

// из чего состоит всё время процесса
function compositionHtml(leads, sumT) {
  if (!sumT) return "";
  const parts = KINDS.map((x) => ({ ...x, s: leads.reduce((a, c) => a + n0(c[x.k]), 0) })).filter((x) => x.s > 0);
  return `
    <div class="box vsm-comp">
      <h3>${t("Из чего состоит всё время процесса")}</h3>
      <div class="vsm-comp-bar">${parts.map((x) => {
        const pc = Math.round((x.s / sumT) * 100);
        return `<i style="width:${(x.s / sumT) * 100}%;background:${x.color}" title="${x.label()} ${fmt(x.s)} ${t("с")} · ${pc}%">${pc >= 18 ? `${x.label().toLowerCase()} ${fmt(x.s)} ${t("с")} · ${pc}%` : ""}</i>`;
      }).join("")}</div>
      <div class="legend left">${parts.map((x) => `<span><i style="background:${x.color}"></i>${x.label()}: ${fmt(x.s)} ${t("с")} (${Math.round((x.s / sumT) * 100)}%)</span>`).join("")}</div>
      ${st.cols.some((c) => c.length > 1) ? `<p class="sub">${t("Параллельные этапы идут одновременно: в итог берётся самый долгий этап каждого столбца.")}</p>` : ""}
    </div>`;
}

function bind(ctx) {
  const { view } = ctx;
  view.querySelectorAll("[data-p]").forEach((el) => el.addEventListener("input", () => {
    if (el.validity.badInput) return; // число набрано не до конца («12.») — ждём следующую цифру
    const k = el.dataset.p;
    st.proc[k] = k === "portions" ? Math.max(1, Math.round(Number(el.value) || 1)) : k === "takt" ? n0(el.value) : el.value;
    schedule(ctx);
    if (k === "portions" || k === "takt") redrawKeepFocus(ctx, el);
  }));
  view.querySelector("#stAddCol").onclick = () => {
    if (count() >= MAX_CARDS) return note(view, t("Не больше {n} этапов в листе.", { n: MAX_CARDS }));
    const c = newCard(); st.cols.push([c]); st.sel = c.id; st.confirmDel = false;
    draw(ctx); schedule(ctx); focusName(view);
    view.querySelector(".vsm-scroll").scrollLeft = 1e6;
  };
  view.querySelectorAll("[data-par]").forEach((b) => b.onclick = () => {
    if (count() >= MAX_CARDS) return note(view, t("Не больше {n} этапов в листе.", { n: MAX_CARDS }));
    const c = newCard(); st.cols[+b.dataset.par].push(c); st.sel = c.id; st.confirmDel = false;
    draw(ctx); schedule(ctx); focusName(view);
  });
  view.querySelectorAll("[data-card]").forEach((el) => {
    const open = () => { st.sel = st.sel === el.dataset.card ? null : el.dataset.card; st.confirmDel = false; draw(ctx); if (st.sel) view.querySelector("#stEditor").scrollIntoView({ behavior: "smooth", block: "nearest" }); };
    el.onclick = open;
    el.onkeydown = (e) => { if (e.key === "Enter") open(); };
  });
}
// перерисовать, оставив на месте само поле, в котором печатают: так не сбиваются курсор
// и набранный текст («12.0» не превращается в «12», цифры не встают в начало)
function redrawKeepFocus(ctx, el) {
  const sel = el.dataset.p ? `[data-p="${el.dataset.p}"]` : `[data-e="${el.dataset.e}"]`;
  draw(ctx);
  const again = ctx.view.querySelector(sel);
  if (again && again !== el) { again.replaceWith(el); el.focus({ preventScroll: true }); }
}
const focusName = (view) => { const i = view.querySelector('[data-e="name"]'); if (i) { i.focus({ preventScroll: true }); i.scrollIntoView({ behavior: "smooth", block: "nearest" }); } };

function drawEditor(ctx) {
  const { view, esc } = ctx;
  const box = view.querySelector("#stEditor");
  const f = st.sel && findCard(st.sel);
  if (!f) { box.innerHTML = ""; return; }
  const { c, col, lane } = f;
  const num = (k, label) => `<label class="field"><span>${label}, ${t("с")}</span><input type="number" min="0" step="0.1" data-e="${k}" value="${c[k] || ""}" placeholder="0"></label>`;
  box.innerHTML = `
    <div class="box vsm-editor">
      <h3>${t("Этап {n}", { n: col + 1 })}${lane ? "." + (lane + 1) : ""} <span class="sub">${lane ? t("параллельный этап") : ""}</span>
        <button class="pill-btn" id="edClose">${t("Готово")}</button></h3>
      <div class="vsm-ed-grid">
        <label class="field wide"><span>${t("Название этапа")}</span><input data-e="name" value="${esc(c.name)}" maxlength="120" placeholder="${esc(t("Например: Чистка картофеля"))}"></label>
        <label class="field"><span>${t("Время")}</span><input data-e="time" value="${esc(c.time)}" maxlength="40" placeholder="08:18:04–08:23:28"></label>
        <label class="field"><span>${t("Исполнители")}</span><input data-e="workers" value="${esc(c.workers)}" maxlength="120" placeholder="${esc(t("через запятую"))}"></label>
        ${KINDS.map((x) => num(x.k, x.label())).join("")}
        <label class="field wide"><span>${t("Видео или источник")} <small>${t("необязательно")}</small></span><input data-e="file" value="${esc(c.file)}" maxlength="120"></label>
      </div>
      <div class="vsm-ed-actions">
        <button class="pill-btn" id="edLeft" ${col ? "" : "disabled"}>← ${t("Столбец левее")}</button>
        <button class="pill-btn" id="edRight" ${col < st.cols.length - 1 ? "" : "disabled"}>${t("Столбец правее")} →</button>
        <button class="pill-btn danger" id="edDel">${st.confirmDel ? t("Точно удалить?") : t("Удалить этап")}</button>
      </div>
    </div>`;
  box.querySelectorAll("[data-e]").forEach((el) => el.addEventListener("input", () => {
    if (el.validity.badInput) return; // число набрано не до конца («12.») — ждём следующую цифру
    const k = el.dataset.e;
    c[k] = el.type === "number" ? n0(el.value) : el.value;
    schedule(ctx);
    redrawKeepFocus(ctx, el);
  }));
  box.querySelector("#edClose").onclick = () => { st.sel = null; draw(ctx); };
  // переставить весь столбец (с параллельными этапами) левее или правее
  const move = (d) => { const a = st.cols; [a[col], a[col + d]] = [a[col + d], a[col]]; draw(ctx); schedule(ctx); };
  box.querySelector("#edLeft").onclick = () => move(-1);
  box.querySelector("#edRight").onclick = () => move(1);
  box.querySelector("#edDel").onclick = () => {
    if (!st.confirmDel) { st.confirmDel = true; return drawEditor(ctx); }
    st.cols[col].splice(lane, 1);
    if (!st.cols[col].length) st.cols.splice(col, 1);
    st.sel = null; st.confirmDel = false; draw(ctx); schedule(ctx);
  };
}
