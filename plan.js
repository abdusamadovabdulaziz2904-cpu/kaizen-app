// Редактор планировки: помещение в метрах на сетке, стены, двери, окна и предметы.
// Предметы перетаскиваются мышью или пальцем, размер меняется за угол. Сохраняется само.
// Запись — та же, что у старых планировок: diagrams/{id} { title, plan: { widthM, heightM, items }, points }.
import { collection, doc, setDoc, getDoc, deleteDoc } from "https://www.gstatic.com/firebasejs/10.12.2/firebase-firestore.js";
import { uid } from "./data.js";
import { t } from "./i18n.js";

export const PLAN_KIND = {
  machine: { label: t("Оборудование"), color: "var(--value)" },
  table: { label: t("Стол"), color: "var(--s3)" },
  shelf: { label: t("Стеллаж"), color: "var(--s4)" },
  wall: { label: t("Стена"), color: "var(--muted)" },
  door: { label: t("Дверь"), color: "var(--s5)" },
  window: { label: t("Окно"), color: "#5aa9e6" },
  other: { label: t("Другое"), color: "var(--s7)" },
};
// кнопки «добавить»: вид, подпись, размер по умолчанию в метрах
const TOOLS = [
  { kind: "wall", name: () => t("Стена"), w: 3, h: 0.15 },
  { kind: "door", name: () => t("Дверь"), w: 0.9, h: 0.15 },
  { kind: "window", name: () => t("Окно"), w: 1.2, h: 0.15 },
  { kind: "table", name: () => t("Стол"), w: 1.2, h: 0.7, label: true },
  { kind: "shelf", name: () => t("Стеллаж"), w: 1, h: 0.4, label: true },
  { kind: "machine", name: () => t("Плита"), w: 0.9, h: 0.7, label: true },
  { kind: "machine", name: () => t("Холодильник"), w: 0.8, h: 0.7, label: true },
  { kind: "machine", name: () => t("Мойка"), w: 0.8, h: 0.6, label: true },
  { kind: "machine", name: () => t("Оборудование"), w: 1, h: 1, label: true },
  { kind: "other", name: () => t("Свой предмет"), w: 1, h: 1, label: true, custom: true },
];
const MAX_ITEMS = 400, SAVE_DELAY = 800, SNAP = 0.05, MIN = 0.1;
const r2 = (x) => Math.round(x * 100) / 100;
const snap = (x) => r2(Math.round(x / SNAP) * SNAP);
const clampN = (x, a, b) => Math.min(b, Math.max(a, x));
const num = (x, d) => { const v = Number(String(x ?? "").replace(",", ".")); return Number.isFinite(v) ? v : d; };
const newId = () => (crypto.randomUUID ? crypto.randomUUID() : String(Date.now() + Math.random())).slice(0, 12);

let ed = null; // открытая планировка

// ── копия на этом компьютере ────────────────────────────────
// Каждое изменение сразу пишется в память браузера. Запись в базу идёт следом; пока она не прошла
// (нет связи, выключили компьютер, закрыли вкладку), копия остаётся и при следующем входе отправляется сама.
const draftPrefix = () => "kaizen.planDraft." + uid() + ".";
function writeDraft(e) {
  if (e.deleting) return; // планировку удаляют — копию не пишем, иначе она «воскреснет»
  // isNew — планировки ещё нет в базе; без этой отметки при досылке не отличить «новую» от «удалённой на другом устройстве»
  try { localStorage.setItem(draftPrefix() + e.id, JSON.stringify({ data: buildData(e), ts: Date.now(), isNew: !!e.isNew })); }
  catch { /* память браузера переполнена или запрещена — остаётся запись в базу */ }
}
function readDraft(id) {
  try { return JSON.parse(localStorage.getItem(draftPrefix() + id) || "null"); } catch { return null; }
}
// удалить планировку: сначала копию на компьютере (иначе она «воскресит» план при следующем входе), потом запись в базе
export async function deleteDiagram(db, id) {
  removePlanDraft(id);
  if (ed && ed.id === id) { clearTimeout(ed.timer); ed.timer = null; ed.dirty = false; }
  // без связи удаление встаёт в очередь и уйдёт само; ждать ответа дольше 8 с не будем
  await Promise.race([deleteDoc(doc(db, "diagrams", id)), new Promise((res) => setTimeout(res, 8000))]);
}
export function removePlanDraft(id) { try { localStorage.removeItem(draftPrefix() + id); } catch { /* нет хранилища */ } }
function draftIds() {
  const out = [];
  try { for (let i = 0; i < localStorage.length; i++) { const k = localStorage.key(i); if (k?.startsWith(draftPrefix())) out.push(k.slice(draftPrefix().length)); } }
  catch { /* нет хранилища */ }
  return out;
}
// Что делать с копией на компьютере, глядя на базу. Чистая функция — её проверяют тесты.
//   server: null — записи в базе нет (или она чужая), иначе { updated_at }
//   "send" — копия самая свежая, отправить; "drop" — в базе уже новее или план удалён, копию выбросить
export function draftAction(draft, server) {
  if (!draft?.data) return "drop";
  if (!server) return draft.isNew ? "send" : "drop"; // нет в базе: новый план — создать; был в базе — значит, удалили
  return String(draft.data.updated_at || "") > String(server.updated_at || "") ? "send" : "drop";
}
const within = (p, ms) => Promise.race([p, new Promise((_, rej) => setTimeout(() => rej(Object.assign(new Error("timeout"), { code: "timeout" })), ms))]);

// при входе в программу: отправить в базу то, что не успело уйти в прошлый раз, —
// но только если в базе нет версии новее (правили на другом устройстве) и план не удалён
export async function syncPlanDrafts(db) {
  if (!uid()) return 0;
  let sent = 0;
  for (const id of draftIds()) {
    if (ed && ed.id === id) continue; // эту планировку сейчас редактируют — она сохранится сама
    const d = readDraft(id);
    let server;
    try {
      const s = await within(getDoc(doc(db, "diagrams", id)), 5000);
      server = s.exists() ? s.data() : null;
    } catch (e) {
      // несуществующую запись правила базы не дают даже прочитать — это значит «нет в базе»;
      // любая другая ошибка (нет связи, долго) — копию не трогаем, попробуем в следующий раз
      if (e.code === "permission-denied") server = null; else continue;
    }
    if (draftAction(d, server) === "drop") { removePlanDraft(id); continue; }
    try {
      await within(setDoc(doc(db, "diagrams", id), { ...d.data, owner: uid() }), 5000);
      removePlanDraft(id); sent++;
    } catch { /* нет связи или запись отклонена — копия остаётся до следующего раза */ }
  }
  return sent;
}

function cleanItem(it) {
  return {
    id: String(it?.id || newId()).slice(0, 40), kind: PLAN_KIND[it?.kind] ? it.kind : "other",
    x: r2(num(it?.x, 0)), y: r2(num(it?.y, 0)), w: r2(Math.max(MIN, num(it?.w, 1))), h: r2(Math.max(MIN, num(it?.h, 1))),
    label: String(it?.label ?? "").slice(0, 60),
  };
}

// ── открыть редактор ────────────────────────────────────────
// diagram — существующая запись или null для новой; onDone(id) — вернуться к просмотру
export function renderPlanEditor({ view, db, esc, diagram, onDone }) {
  let src = diagram || {};
  // на компьютере есть копия новее, чем в базе (прошлый раз не успела отправиться) — открываем её
  const dr = src.id && readDraft(src.id);
  let restored = false;
  if (dr?.data && String(dr.data.updated_at || "") > String(src.updated_at || "")) { src = { ...src, ...dr.data, id: src.id }; restored = true; }
  const now = new Date().toISOString();
  ed = {
    db, view, esc, onDone,
    id: src.id || doc(collection(db, "diagrams")).id,
    isNew: !src.id,
    rest: Object.fromEntries(Object.entries(src).filter(([k]) => !["id", "title", "plan", "updated_at", "owner"].includes(k))),
    title: String(src.title || ""),
    W: clampN(num(src.plan?.widthM, 10), 1, 200), H: clampN(num(src.plan?.heightM, 8), 1, 200),
    items: (src.plan?.items || []).slice(0, MAX_ITEMS).map(cleanItem),
    points: src.points || [],
    created: src.created_at || now,
    sel: null, timer: null, saving: false, dirty: false, confirmDel: false, drag: null,
  };
  ed.hist = { undo: [], redo: [], last: snapState(), group: null, gt: 0 };
  draw();
  if (restored) { note(t("Восстановлены изменения, которые не успели сохраниться."), true); schedule(true); }
}

function draw() {
  const { view, esc } = ed;
  view.innerHTML = `
    <div class="pe">
      <div class="pe-head">
        <input class="pe-title" id="peTitle" maxlength="120" value="${esc(ed.title)}" placeholder="${esc(t("Название планировки, например: Цех заготовки"))}">
        <div class="pe-head-r">
          <span class="sub" id="peMsg"></span>
          <button class="pill-btn" id="peUndo" title="Ctrl+Z">↶ ${t("Отменить")}</button>
          <button class="pill-btn" id="peRedo" title="Ctrl+Y">↷ ${t("Вернуть")}</button>
          <button class="btn-primary" id="peDone">${t("Готово")}</button>
        </div>
      </div>
      <div class="pe-room">
        <label class="field"><span>${t("Ширина, м")}</span><input id="peW" type="number" min="1" max="200" step="0.5" value="${ed.W}"></label>
        <label class="field"><span>${t("Длина, м")}</span><input id="peH" type="number" min="1" max="200" step="0.5" value="${ed.H}"></label>
        <span class="sub">${t("Клетка — 1 метр. Перетаскивайте предметы мышью или пальцем, размер — за уголок.")}</span>
      </div>
      <div class="pe-tools">${TOOLS.map((x, i) => `<button class="pill-btn" data-tool="${i}"><i style="background:${PLAN_KIND[x.kind].color}"></i>${esc(x.name())}</button>`).join("")}</div>
      <div class="pe-grid">
        <div class="plan-wrap pe-canvas"><svg class="plan pe-svg" id="peSvg" role="img" aria-label="${esc(t("План помещения"))}"></svg></div>
        <div class="pe-side" id="peSide"></div>
      </div>
      <div class="pe-foot">
        <button class="pill-btn danger" id="peDel">${t("Удалить планировку")}</button>
      </div>
    </div>`;
  drawSvg();
  drawSide();
  bind();
  note(ed.msg || "");
  undoButtons();
}

function drawSvg() {
  const svg = ed.view.querySelector("#peSvg");
  if (!svg) return;
  const { W, H, esc } = ed;
  const pad = 0.4;
  svg.setAttribute("viewBox", `${-pad} ${-pad} ${W + pad * 2} ${H + pad * 2}`);
  const grid = [];
  for (let x = 1; x < W; x++) grid.push(`<line x1="${x}" y1="0" x2="${x}" y2="${H}"/>`);
  for (let y = 1; y < H; y++) grid.push(`<line x1="0" y1="${y}" x2="${W}" y2="${y}"/>`);
  const items = ed.items.map((it) => {
    const k = PLAN_KIND[it.kind] || PLAN_KIND.other;
    const sel = it.id === ed.sel;
    const fs = Math.min(0.32, Math.max(0.14, Math.min(it.w, it.h) * 0.45));
    return `<g class="pe-it${sel ? " sel" : ""}" data-it="${esc(it.id)}">
      <rect class="item" x="${it.x}" y="${it.y}" width="${it.w}" height="${it.h}" rx="0.04" fill="${it.kind === "wall" ? "var(--ink)" : k.color}"/>
      ${it.label ? `<text x="${it.x + it.w / 2}" y="${it.y + it.h / 2}" text-anchor="middle" dominant-baseline="central" style="font-size:${fs}px">${esc(it.label)}</text>` : ""}
      ${sel ? `<rect class="pe-handle" data-handle="1" x="${it.x + it.w - 0.12}" y="${it.y + it.h - 0.12}" width="0.24" height="0.24" rx="0.04"/>` : ""}
    </g>`;
  }).join("");
  const route = ed.points.length > 1 ? `<polyline class="route pe-route" points="${ed.points.map((p) => `${p.x * W},${p.y * H}`).join(" ")}"/>` : "";
  svg.innerHTML = `
    <rect class="pe-floor" x="0" y="0" width="${W}" height="${H}"/>
    <g class="pe-gridlines">${grid.join("")}</g>
    <rect class="room" x="0" y="0" width="${W}" height="${H}" vector-effect="non-scaling-stroke"/>
    ${route}${items}
    <text class="pe-size" x="${W}" y="${-0.12}" text-anchor="end">${W} × ${H} ${esc(t("м"))}</text>`;
}

function drawSide() {
  const side = ed.view.querySelector("#peSide");
  const { esc } = ed;
  const it = ed.items.find((x) => x.id === ed.sel);
  if (!it) {
    side.innerHTML = `<div class="box"><h3>${t("Предметы")} (${ed.items.length})</h3>
      <p class="sub">${ed.items.length ? t("Нажмите на предмет на плане, чтобы изменить его.") : t("Добавьте стены и предметы кнопками над планом.")}</p></div>`;
    return;
  }
  const k = PLAN_KIND[it.kind] || PLAN_KIND.other;
  side.innerHTML = `
    <div class="box">
      <h3><i class="pe-dot" style="background:${k.color}"></i>${esc(it.label || k.label)}</h3>
      <label class="field"><span>${t("Подпись")}</span><input data-f="label" maxlength="60" value="${esc(it.label)}" placeholder="${esc(k.label)}"></label>
      <div class="field-row">
        <label class="field"><span>${t("Ширина, м")}</span><input data-f="w" type="number" min="${MIN}" step="0.05" value="${it.w}"></label>
        <label class="field"><span>${t("Глубина, м")}</span><input data-f="h" type="number" min="${MIN}" step="0.05" value="${it.h}"></label>
      </div>
      <div class="field-row">
        <label class="field"><span>${t("От левой стены, м")}</span><input data-f="x" type="number" step="0.05" value="${it.x}"></label>
        <label class="field"><span>${t("От верхней стены, м")}</span><input data-f="y" type="number" step="0.05" value="${it.y}"></label>
      </div>
      <div class="pe-actions">
        <button class="pill-btn" id="peRot">⟳ ${t("Повернуть")}</button>
        <button class="pill-btn" id="peDup">⧉ ${t("Копия")}</button>
        <button class="pill-btn danger" id="peRm">${t("Убрать")}</button>
      </div>
      <p class="sub">${t("Стрелки на клавиатуре двигают предмет на 5 см, Delete — убрать.")}</p>
    </div>`;
  side.querySelectorAll("[data-f]").forEach((el) => el.addEventListener("input", () => {
    if (el.validity?.badInput) return;
    const f = el.dataset.f;
    if (f === "label") it.label = el.value.slice(0, 60);
    else if (f === "w" || f === "h") it[f] = r2(Math.max(MIN, num(el.value, it[f])));
    else it[f] = r2(num(el.value, it[f]));
    fit(it); drawSvg(); schedule(false, "f:" + f + ":" + it.id);
  }));
  side.querySelector("#peRot").onclick = () => { const cx = it.x + it.w / 2, cy = it.y + it.h / 2; [it.w, it.h] = [it.h, it.w]; it.x = snap(cx - it.w / 2); it.y = snap(cy - it.h / 2); fit(it); drawSvg(); drawSide(); schedule(); };
  side.querySelector("#peDup").onclick = () => add({ ...it, id: newId(), x: it.x + 0.3, y: it.y + 0.3 });
  side.querySelector("#peRm").onclick = () => remove(it.id);
}

// предмет не должен выходить за помещение
function fit(it) {
  it.w = r2(Math.min(it.w, ed.W)); it.h = r2(Math.min(it.h, ed.H));
  it.x = r2(clampN(it.x, 0, ed.W - it.w)); it.y = r2(clampN(it.y, 0, ed.H - it.h));
}
function add(raw) {
  if (ed.items.length >= MAX_ITEMS) return note(t("Не больше {n} предметов на плане.", { n: MAX_ITEMS }));
  const it = cleanItem(raw); fit(it);
  ed.items.push(it); ed.sel = it.id;
  drawSvg(); drawSide(); schedule();
}
function remove(id) {
  ed.items = ed.items.filter((x) => x.id !== id);
  if (ed.sel === id) ed.sel = null;
  drawSvg(); drawSide(); schedule();
}

function bind() {
  const { view } = ed;
  view.querySelector("#peTitle").addEventListener("input", (e) => { ed.title = e.target.value.slice(0, 120); schedule(false, "title"); });
  view.querySelector("#peUndo").onclick = () => undo();
  view.querySelector("#peRedo").onclick = () => redo();
  const room = (key, el) => el.addEventListener("change", () => {
    ed[key] = clampN(Math.round(num(el.value, ed[key]) * 2) / 2, 1, 200); el.value = ed[key];
    ed.items.forEach(fit); drawSvg(); drawSide(); schedule();
  });
  room("W", view.querySelector("#peW")); room("H", view.querySelector("#peH"));
  view.querySelectorAll("[data-tool]").forEach((b) => b.onclick = () => {
    const x = TOOLS[+b.dataset.tool];
    // новый предмет — около середины плана, каждый следующий чуть сдвинут, чтобы не лечь поверх
    const k = ed.items.length % 6;
    add({ kind: x.kind, label: x.custom ? t("Предмет") : x.label ? x.name() : "", w: x.w, h: x.h,
      x: snap(ed.W / 2 - x.w / 2 + (k - 2.5) * 0.5), y: snap(ed.H / 2 - x.h / 2 + (k - 2.5) * 0.5) });
    if (x.custom) { const i = view.querySelector('[data-f="label"]'); if (i) { i.focus(); i.select(); } }
  });
  view.querySelector("#peDone").onclick = async () => { await flushNow(); ed.onDone(ed.items.length || !ed.isNew ? ed.id : null); };
  view.querySelector("#peDel").onclick = async (e) => {
    if (!ed.confirmDel) { ed.confirmDel = true; e.currentTarget.textContent = t("Точно удалить? Нажмите ещё раз"); return; }
    clearTimeout(ed.timer); ed.timer = null;
    const e2 = ed;
    // пока база отвечает (без связи — до 8 с), правки не принимаются и ничего не сохраняется
    e2.deleting = true; e2.view.querySelector(".pe").classList.add("pe-busy");
    note(t("Удаляю…"), true);
    try {
      await deleteDiagram(e2.db, e2.id);
      e2.dirty = false; if (ed === e2) ed = null; // закрыть, чтобы ничего не досохранилось после удаления
      e2.onDone(null, true);
    } catch (err) {
      e2.deleting = false; e2.confirmDel = false; e2.view.querySelector(".pe")?.classList.remove("pe-busy");
      const b = e2.view.querySelector("#peDel"); if (b) b.textContent = t("Удалить планировку");
      note(t("Не удалось удалить:") + " " + (err.code || err.message));
    }
  };

  // перетаскивание: захватываем указатель на самом <svg>, он не пересоздаётся при перерисовке
  const svg = view.querySelector("#peSvg");
  const pt = (ev) => { const p = new DOMPoint(ev.clientX, ev.clientY).matrixTransform(svg.getScreenCTM().inverse()); return { x: p.x, y: p.y }; };
  svg.addEventListener("pointerdown", (ev) => {
    const g = ev.target.closest("[data-it]");
    if (!g) { if (ed.sel) { ed.sel = null; drawSvg(); drawSide(); } return; }
    const it = ed.items.find((x) => x.id === g.dataset.it);
    if (!it) return;
    ev.preventDefault();
    const p = pt(ev);
    ed.drag = ev.target.dataset.handle
      ? { it, mode: "size", x0: p.x, y0: p.y, w0: it.w, h0: it.h }
      : { it, mode: "move", dx: p.x - it.x, dy: p.y - it.y };
    svg.setPointerCapture(ev.pointerId);
    if (ed.sel !== it.id) { ed.sel = it.id; drawSide(); }
    drawSvg();
  });
  svg.addEventListener("pointermove", (ev) => {
    const d = ed.drag; if (!d) return;
    const p = pt(ev);
    if (d.mode === "move") { d.it.x = snap(p.x - d.dx); d.it.y = snap(p.y - d.dy); }
    else { d.it.w = snap(Math.max(MIN, d.w0 + p.x - d.x0)); d.it.h = snap(Math.max(MIN, d.h0 + p.y - d.y0)); }
    fit(d.it); drawSvg(); d.moved = true;
    draftWhileDragging();
  });
  const end = () => { if (!ed.drag) return; const moved = ed.drag.moved; ed.drag = null; if (moved) { drawSide(); schedule(); } };
  svg.addEventListener("pointerup", end);
  svg.addEventListener("pointercancel", end);
}

// ── отменить / вернуть ──────────────────────────────────────
// В истории — снимки плана (название, размер, предметы). Подряд идущий ввод в одно поле
// (буквы названия, цифры размера, нажатия стрелок) отменяется одним шагом.
const HIST_MAX = 100, HIST_GROUP_MS = 1500;
function snapState() { return JSON.stringify({ title: ed.title, W: ed.W, H: ed.H, items: ed.items }); }
function record(group) {
  const h = ed.hist, cur = snapState();
  if (cur === h.last) return;
  const n = Date.now();
  if (!(group && group === h.group && n - h.gt < HIST_GROUP_MS)) {
    h.undo.push(h.last); if (h.undo.length > HIST_MAX) h.undo.shift();
  }
  h.redo = []; h.last = cur; h.group = group; h.gt = n;
  undoButtons();
}
function undoButtons() {
  const u = ed?.view.querySelector("#peUndo"), r = ed?.view.querySelector("#peRedo");
  if (u) u.disabled = !ed.hist.undo.length;
  if (r) r.disabled = !ed.hist.redo.length;
}
function applyState(s) {
  const o = JSON.parse(s);
  ed.title = o.title; ed.W = o.W; ed.H = o.H; ed.items = o.items;
  ed.hist.last = s; ed.hist.group = null;
  if (!ed.items.some((x) => x.id === ed.sel)) ed.sel = null;
  const v = ed.view;
  v.querySelector("#peTitle").value = ed.title; v.querySelector("#peW").value = ed.W; v.querySelector("#peH").value = ed.H;
  drawSvg(); drawSide(); undoButtons();
  schedule(); // сохранить отменённое состояние (в историю не попадает: снимок совпадает с last)
}
function undo() {
  const h = ed?.hist; if (!h?.undo.length || ed.drag || ed.deleting) return;
  h.redo.push(snapState()); applyState(h.undo.pop());
}
function redo() {
  const h = ed?.hist; if (!h?.redo.length || ed.drag || ed.deleting) return;
  h.undo.push(snapState()); applyState(h.redo.pop());
}

// клавиши: Ctrl+Z / Ctrl+Y — отменить / вернуть; стрелки двигают выбранный предмет, Delete убирает
document.addEventListener("keydown", (e) => {
  if (!ed || ed.deleting || !document.body.contains(ed.view.querySelector("#peSvg"))) return;
  const tag = (e.target.tagName || "").toLowerCase();
  if (tag === "input" || tag === "textarea" || tag === "select") return; // в поле ввода — обычная отмена браузера
  if (e.ctrlKey || e.metaKey) {
    // e.code, а не e.key: на русской раскладке клавиша Z даёт «я»
    if (e.code === "KeyZ" && !e.shiftKey) { e.preventDefault(); undo(); }
    else if (e.code === "KeyY" || (e.code === "KeyZ" && e.shiftKey)) { e.preventDefault(); redo(); }
    return;
  }
  if (!ed.sel) return;
  const it = ed.items.find((x) => x.id === ed.sel); if (!it) return;
  const step = e.shiftKey ? 0.5 : SNAP;
  const mv = { ArrowLeft: [-step, 0], ArrowRight: [step, 0], ArrowUp: [0, -step], ArrowDown: [0, step] }[e.key];
  if (mv) { e.preventDefault(); it.x = r2(it.x + mv[0]); it.y = r2(it.y + mv[1]); fit(it); drawSvg(); drawSide(); schedule(false, "k:" + it.id); }
  else if (e.key === "Delete" || e.key === "Backspace") { e.preventDefault(); remove(it.id); }
});

// ── сохранение ──────────────────────────────────────────────
function note(text, ok = false) {
  if (!ed) return;
  ed.msg = text;
  const m = ed.view.querySelector("#peMsg"); if (!m) return;
  m.textContent = text; m.className = ok ? "sub ok-msg" : text ? "error" : "sub";
}
// keepMsg — не стирать сообщение (например, «восстановлены изменения»)
// group — подряд идущие правки одного поля склеиваются в один шаг «Отменить»
function schedule(keepMsg = false, group = null) {
  if (ed.deleting) return;
  record(group);
  if (ed.confirmDel) { const b = ed.view.querySelector("#peDel"); if (b) b.textContent = t("Удалить планировку"); }
  ed.dirty = true; ed.confirmDel = false; ed.ver = (ed.ver || 0) + 1;
  writeDraft(ed); // копия на компьютере — сразу, без паузы
  clearTimeout(ed.timer);
  if (!keepMsg) note("");
  ed.timer = setTimeout(() => { ed.timer = null; save(); }, SAVE_DELAY);
}
// во время перетаскивания тоже держим копию свежей (не чаще раза в 0,3 с)
let lastDraft = 0;
function draftWhileDragging() { const n = Date.now(); if (n - lastDraft > 300) { lastDraft = n; writeDraft(ed); } }
async function flushNow() { if (ed?.timer) { clearTimeout(ed.timer); ed.timer = null; await save(); } }
const flushOnLeave = () => { if (!ed) return; if (ed.drag) writeDraft(ed); if (ed.timer) { clearTimeout(ed.timer); ed.timer = null; save(); } };
addEventListener("pagehide", flushOnLeave);
document.addEventListener("visibilitychange", () => { if (document.visibilityState === "hidden") flushOnLeave(); });
// связь вернулась — дослать то, что не ушло
addEventListener("online", () => { if (ed?.dirty) save(); });

function buildData(e) {
  return {
    ...e.rest,
    title: e.title.trim().slice(0, 120) || t("Планировка"),
    plan: { widthM: e.W, heightM: e.H, items: e.items.map(cleanItem) },
    points: e.points,
    created_at: e.created, updated_at: new Date().toISOString(),
    owner: uid(),
  };
}

// Запись в базу. Без связи Firestore не отвечает ни «да», ни «нет», поэтому ждём не дольше 8 с
// и честно пишем, что план пока лежит только на этом компьютере.
async function save() {
  const e = ed;
  if (!e || !uid() || e.deleting) return;
  const ver = e.ver || 0;
  const data = buildData(e);
  note(t("Сохраняю…"), true);
  let timer;
  const slow = new Promise((res) => { timer = setTimeout(() => res("slow"), 8000); });
  try {
    const r = await Promise.race([Promise.resolve().then(() => setDoc(doc(e.db, "diagrams", e.id), data)), slow]);
    if (r === "slow") { note(t("Нет связи с базой. План сохранён на этом компьютере и отправится сам, когда связь появится.")); return; }
    e.isNew = false;
    if ((e.ver || 0) === ver) { e.dirty = false; removePlanDraft(e.id); note("✓ " + t("Сохранено"), true); }
  } catch (err) {
    note(t("Не удалось сохранить в базу:") + " " + (err.code || err.message) + ". " + t("Копия осталась на этом компьютере."));
  } finally { clearTimeout(timer); }
}
