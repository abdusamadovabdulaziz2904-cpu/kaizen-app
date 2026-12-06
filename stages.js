// Лист этапов: карточки этапов с тактом, полезным временем и потерями.
// В карточку можно вложить такие же карточки (подэтапы) — их время складывается в общее время родителя.
// У каждого пользователя один лист: документ stages/{uid}. Сохраняется сам через секунду после правки.
import { doc, getDoc, setDoc } from "https://www.gstatic.com/firebasejs/10.12.2/firebase-firestore.js";
import { uid } from "./data.js";
import { t } from "./i18n.js";

const MAX_DEPTH = 5;      // сколько уровней вложенности разрешено
const MAX_CARDS = 300;    // всего карточек в листе
const SAVE_DELAY = 900;   // мс после последней правки

const st = { cards: [], loaded: false, owner: "", msg: "", ok: false, timer: null, saving: false, pendingDel: null };

const n0 = (x) => Math.max(0, Math.round((Number(String(x).replace(",", ".")) || 0) * 10) / 10);
const fmtS = (s) => { const v = Math.round(s * 10) / 10; return (Number.isInteger(v) ? String(v) : v.toFixed(1).replace(".", ",")) + " " + t("с"); };
const newId = () => (crypto.randomUUID ? crypto.randomUUID() : String(Date.now() + Math.random())).slice(0, 12);
const newCard = (name) => ({ id: newId(), name, takt: 0, v: 0, w: 0, kids: [] });

// сумма полезного и потерь карточки вместе со всеми подэтапами
function sum(c) {
  let v = n0(c.v), w = n0(c.w);
  for (const k of c.kids || []) { const s = sum(k); v += s.v; w += s.w; }
  return { v, w };
}
const count = (arr) => arr.reduce((a, c) => a + 1 + count(c.kids || []), 0);
function find(arr, id, depth = 1) {
  for (const c of arr) {
    if (c.id === id) return { c, arr, depth };
    const f = find(c.kids || [], id, depth + 1);
    if (f) return f;
  }
  return null;
}
// данные из базы приводим к ожидаемому виду (на случай старых или неполных записей)
const clean = (arr, depth = 1) => (Array.isArray(arr) ? arr : []).slice(0, MAX_CARDS).map((c) => ({
  id: String(c?.id || newId()).slice(0, 40), name: String(c?.name ?? "").slice(0, 120),
  takt: n0(c?.takt), v: n0(c?.v), w: n0(c?.w),
  kids: depth < MAX_DEPTH ? clean(c?.kids, depth + 1) : [],
}));

async function load(db) {
  st.owner = uid();
  try {
    const s = await getDoc(doc(db, "stages", st.owner));
    st.cards = s.exists() ? clean(s.data().cards) : [];
    st.msg = "";
  } catch (e) { st.cards = []; st.msg = t("Не удалось загрузить лист:") + " " + (e.code || e.message); st.ok = false; }
  st.loaded = true;
}

export async function renderStages(ctx) {
  const { view, db } = ctx;
  if (!st.loaded || st.owner !== uid()) { view.innerHTML = `<div class="empty">${t("Загружаю…")}</div>`; await load(db); }
  draw(ctx);
}

function cardHtml(c, depth, esc) {
  const s = sum(c), total = s.v + s.w, hasKids = c.kids.length > 0;
  const confirm = st.pendingDel === c.id;
  return `
  <div class="stage ${depth > 1 ? "nested" : ""}" data-id="${esc(c.id)}">
    <div class="stage-head">
      <input class="stage-name" data-k="name" value="${esc(c.name)}" maxlength="120" placeholder="${esc(t("Название карточки"))}">
      ${depth < MAX_DEPTH ? `<button class="pill-btn" data-add="${esc(c.id)}">＋ ${t("Вложить")}</button>` : ""}
      <button class="pill-btn danger" data-del="${esc(c.id)}">${confirm ? t("Точно удалить?") : t("Удалить")}</button>
    </div>
    <div class="stage-fields">
      <label class="field"><span>${t("Такт, с")}</span><input type="number" min="0" step="0.1" data-k="takt" value="${c.takt || ""}" placeholder="—"></label>
      <label class="field"><span>${t("Полезное, с")}</span><input type="number" min="0" step="0.1" data-k="v" value="${c.v || ""}" placeholder="0"></label>
      <label class="field"><span>${t("Потери, с")}</span><input type="number" min="0" step="0.1" data-k="w" value="${c.w || ""}" placeholder="0"></label>
      <div class="field"><span>${t("Общее время")}</span><div class="stage-total" data-total></div></div>
    </div>
    ${hasKids ? `<div class="sub stage-note">${t("Время подэтапов прибавляется к цифрам этой карточки.")}</div>` : ""}
    <div class="stage-bar" data-bar><i class="v"></i><i class="w"></i></div>
    ${hasKids ? `<div class="stage-kids">${c.kids.map((k) => cardHtml(k, depth + 1, esc)).join("")}</div>` : ""}
  </div>`;
}

function draw(ctx) {
  const { view, esc } = ctx;
  view.innerHTML = `
    <div class="page-head">
      <div><h1>${t("Лист этапов")}</h1><p>${t("Каждый этап — карточка. Внутрь можно вложить подэтапы, их время сложится в общее.")}</p></div>
      <button class="btn-primary" id="stAdd">＋ ${t("Добавить карточку")}</button>
    </div>
    <p class="${st.ok ? "sub ok-msg" : "error"}" id="stMsg">${esc(st.msg)}</p>
    <div class="grid takt-kpis stage-kpis" id="stKpis" style="margin-bottom:16px"></div>
    <div id="stList">${st.cards.length
      ? st.cards.map((c) => cardHtml(c, 1, esc)).join("")
      : `<div class="box empty">${t("Карточек пока нет. Нажмите «Добавить карточку», чтобы создать первый этап.")}</div>`}</div>`;
  refresh(view);

  const list = view.querySelector("#stList");
  view.querySelector("#stAdd").onclick = () => {
    if (count(st.cards) >= MAX_CARDS) return note(view, t("Не больше {n} карточек в листе.", { n: MAX_CARDS }));
    st.cards.push(newCard(t("Этап {n}", { n: st.cards.length + 1 })));
    st.pendingDel = null; draw(ctx); schedule(ctx);
    const inputs = view.querySelectorAll(".stage-name"); const last = inputs[inputs.length - 1];
    if (last) { last.focus(); last.select(); }
  };
  list.addEventListener("click", (e) => {
    const add = e.target.closest("[data-add]"), del = e.target.closest("[data-del]");
    if (add) {
      if (count(st.cards) >= MAX_CARDS) return note(view, t("Не больше {n} карточек в листе.", { n: MAX_CARDS }));
      const f = find(st.cards, add.dataset.add);
      f.c.kids.push(newCard(t("Подэтап {n}", { n: f.c.kids.length + 1 })));
      st.pendingDel = null; draw(ctx); schedule(ctx);
    } else if (del) {
      const id = del.dataset.del;
      if (st.pendingDel !== id) { st.pendingDel = id; return draw(ctx); }
      const f = find(st.cards, id);
      f.arr.splice(f.arr.indexOf(f.c), 1);
      st.pendingDel = null; draw(ctx); schedule(ctx);
    }
  });
  // ввод не перерисовывает карточки (чтобы не терять курсор) — меняются только итоги
  list.addEventListener("input", (e) => {
    const k = e.target.dataset.k; if (!k) return;
    const c = find(st.cards, e.target.closest(".stage").dataset.id).c;
    c[k] = k === "name" ? e.target.value.slice(0, 120) : n0(e.target.value);
    refresh(view); schedule(ctx);
  });
}

// пересчитать итоги на всех карточках и сводку сверху
function refresh(view) {
  view.querySelectorAll(".stage").forEach((el) => {
    const c = find(st.cards, el.dataset.id)?.c; if (!c) return;
    const s = sum(c), total = s.v + s.w, over = c.takt > 0 && total > c.takt;
    const tot = el.querySelector(":scope > .stage-fields [data-total]");
    tot.textContent = fmtS(total) + (over ? " · " + t("дольше такта") : "");
    tot.classList.toggle("over", over);
    const bar = el.querySelector(":scope > [data-bar]");
    bar.querySelector(".v").style.width = (total ? (s.v / total) * 100 : 0) + "%";
    bar.querySelector(".w").style.width = (total ? (s.w / total) * 100 : 0) + "%";
  });
  const all = st.cards.reduce((a, c) => { const s = sum(c); return { v: a.v + s.v, w: a.w + s.w }; }, { v: 0, w: 0 });
  const total = all.v + all.w;
  const k = view.querySelector("#stKpis");
  if (!k) return;
  k.innerHTML = st.cards.length ? `
    <div class="kpi hero"><div class="label">${t("Общее время")}</div><div class="num">${fmtS(total)}</div>
      <div class="foot">${t("этапов: {n}", { n: `<b>${count(st.cards)}</b>` })}</div></div>
    <div class="kpi"><div class="label">${t("Полезное время")}</div><div class="num">${total ? Math.round((all.v / total) * 100) : 0}<small>%</small></div>
      <div class="foot"><b>${fmtS(all.v)}</b></div></div>
    <div class="kpi"><div class="label">${t("Потери")}</div><div class="num">${total ? Math.round((all.w / total) * 100) : 0}<small>%</small></div>
      <div class="foot"><b>${fmtS(all.w)}</b></div></div>` : "";
}

function note(view, text, ok = false) {
  st.msg = text; st.ok = ok;
  const m = view.querySelector("#stMsg"); if (!m) return;
  m.textContent = text; m.className = ok ? "sub ok-msg" : "error";
}

// автосохранение: через секунду после последней правки
function schedule(ctx) {
  clearTimeout(st.timer);
  note(ctx.view, "");
  st.timer = setTimeout(() => save(ctx), SAVE_DELAY);
}
async function save(ctx) {
  if (!st.owner) return; // не вошёл — сохранять некуда
  if (st.saving) { schedule(ctx); return; }
  st.saving = true;
  note(ctx.view, t("Сохраняю…"), true);
  try {
    await setDoc(doc(ctx.db, "stages", st.owner), { owner: st.owner, cards: clean(st.cards), updated_at: new Date().toISOString() });
    note(ctx.view, "✓ " + t("Сохранено"), true);
  } catch (e) {
    note(ctx.view, t("Не удалось сохранить:") + " " + (e.code || e.message));
  } finally { st.saving = false; }
}
