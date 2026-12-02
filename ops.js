// Пооперационная диаграмма и диаграмма загрузки операторов (Ямадзуми).
// Данные вводятся вручную в таблицу; сохраняются в коллекцию Firestore «charts».
import { collection, addDoc, setDoc, deleteDoc, doc } from "https://www.gstatic.com/firebasejs/10.12.2/firebase-firestore.js";
import { myDocs, own } from "./data.js";
import { t, locale } from "./i18n.js";

const opName = (n) => t("Оператор {n}", { n });
const EMPTY = () => ({ name: "", taktSec: 60, note: "", rows: [
  { op: "", operator: opName(1), value: 0, waste: 0 },
] });

const ops = { list: [], loaded: false, form: EMPTY(), editId: null, msg: "" };

const num = (x) => Math.max(0, Number(String(x).replace(",", ".")) || 0);
const fmtN = (s) => { const v = Math.round(s * 10) / 10; return Number.isInteger(v) ? String(v) : v.toFixed(1).replace(".", ","); };
const fmt = (s) => fmtN(s) + " " + t("с");

async function loadCharts(db) {
  try {
    const s = await myDocs(db, "charts");
    ops.list = s.docs.map((x) => ({ id: x.id, ...x.data() }))
      .sort((p, q) => String(q.updated_at || q.created_at).localeCompare(String(p.updated_at || p.created_at)));
  } catch (e) { ops.list = []; ops.msg = t("Не удалось загрузить сохранённые диаграммы:") + " " + (e.code || e.message); }
  ops.loaded = true;
}

export async function renderOps(ctx) {
  const { view, db } = ctx;
  if (!ops.loaded) { view.innerHTML = `<div class="empty">${t("Загружаю…")}</div>`; await loadCharts(db); }
  draw(ctx);
}

function draw(ctx) {
  const { view, esc, taktList } = ctx;
  const f = ops.form;
  view.innerHTML = `
    <div class="page-head">
      <div><h1>${t("Операции и загрузка")}</h1><p>${t("Пооперационная диаграмма и загрузка операторов. Вносите свои данные — графики строятся сразу.")}</p></div>
      <div style="display:flex;gap:10px;flex-wrap:wrap">
        <button class="btn-outline" id="opNew">${t("Новая")}</button>
        <button class="btn-outline" id="opRandom">🎲 ${t("Случайные данные")}</button>
        <button class="btn-primary" id="opSave">${ops.editId ? t("Сохранить изменения") : "＋ " + t("Сохранить")}</button>
      </div>
    </div>
    <p class="error" id="opMsg">${esc(ops.msg)}</p>

    ${ops.list.length ? `<div class="saved-row">${ops.list.map((c) => `
      <span class="saved-chip ${c.id === ops.editId ? "on" : ""}">
        <button data-open="${esc(c.id)}">${esc(c.name || t("Без названия"))}</button>
        <button class="x" data-del="${esc(c.id)}" title="${t("Удалить")}">×</button>
      </span>`).join("")}</div>` : ""}

    <div class="grid takt-grid">
      <div class="box">
        <h3>${t("Данные")}</h3>
        <label class="field"><span>${t("Название")}</span><input id="opName" maxlength="120" placeholder="${esc(t("Например: Линия пирожков, утро"))}" value="${esc(f.name)}"></label>
        <div class="field-row">
          <label class="field"><span>${t("Время такта, сек")}</span><input id="opTakt" type="number" min="0" step="0.1" value="${esc(f.taktSec)}"></label>
          <label class="field"><span>${t("Взять из расчёта")}</span>
            <select id="opTaktPick"><option value="">—</option>
              ${taktList().map((t) => `<option value="${t.takt}">${esc(t.name)} · ${fmt(t.takt)}</option>`).join("")}
            </select></label>
        </div>
        <div class="ops-table-wrap">
          <table class="ops-table">
            <thead><tr><th>#</th><th>${t("Операция")}</th><th>${t("Исполнитель")}</th><th class="num">${t("Полезная, с")}</th><th class="num">${t("Потери, с")}</th><th></th></tr></thead>
            <tbody id="opRows"></tbody>
          </table>
        </div>
        <datalist id="opPeople"></datalist>
        <button class="btn-outline" id="opAdd" style="margin-top:10px">＋ ${t("Добавить операцию")}</button>
        <p class="sub" style="margin-top:10px">${t("«Полезная» — время, когда продукт меняется (резка, лепка, жарка). «Потери» — ходьба, поиск, ожидание, перекладывание. Исполнитель — кто делает операцию: по нему строится загрузка.")}</p>
      </div>
      <div id="opStats"></div>
    </div>

    <div class="box" style="margin-top:16px">
      <h3>${t("Пооперационная диаграмма")} <span class="sub">${t("время каждой операции")}</span></h3>
      <div id="opChart1"></div>
    </div>
    <div class="box" style="margin-top:16px">
      <h3>${t("Загрузка операторов")} <span class="sub">${t("сумма операций каждого исполнителя")}</span></h3>
      <div id="opChart2"></div>
    </div>`;

  drawRows(ctx);
  update(ctx);

  view.querySelector("#opName").oninput = (e) => { f.name = e.target.value; };
  view.querySelector("#opTakt").oninput = (e) => { f.taktSec = num(e.target.value); update(ctx); };
  view.querySelector("#opTaktPick").onchange = (e) => {
    if (!e.target.value) return;
    f.taktSec = Math.round(Number(e.target.value) * 10) / 10;
    view.querySelector("#opTakt").value = f.taktSec; update(ctx);
  };
  view.querySelector("#opAdd").onclick = () => {
    const last = f.rows[f.rows.length - 1];
    f.rows.push({ op: "", operator: last?.operator || opName(1), value: 0, waste: 0 });
    drawRows(ctx); update(ctx);
    view.querySelector(`#opRows tr:last-child input`)?.focus();
  };
  view.querySelector("#opNew").onclick = () => { ops.form = EMPTY(); ops.editId = null; ops.msg = ""; draw(ctx); };
  view.querySelector("#opRandom").onclick = () => { ops.form = randomData(f.name); ops.editId = null; ops.msg = ""; draw(ctx); };
  view.querySelector("#opSave").onclick = () => save(ctx);
  view.querySelectorAll("[data-open]").forEach((b) => b.onclick = () => {
    const c = ops.list.find((x) => x.id === b.dataset.open);
    ops.form = { name: c.name || "", taktSec: c.taktSec || 0, note: c.note || "", rows: (c.rows || []).map((r) => ({ ...r })) };
    if (!ops.form.rows.length) ops.form.rows = EMPTY().rows;
    ops.editId = c.id; ops.msg = ""; draw(ctx);
  });
  view.querySelectorAll("[data-del]").forEach((b) => b.onclick = async () => {
    if (b.dataset.confirm !== "1") { b.dataset.confirm = "1"; b.textContent = t("Удалить?"); b.classList.add("confirm"); return; }
    try {
      await deleteDoc(doc(ctx.db, "charts", b.dataset.del));
      ops.list = ops.list.filter((x) => x.id !== b.dataset.del);
      if (ops.editId === b.dataset.del) { ops.editId = null; }
      ops.msg = ""; draw(ctx);
    } catch (e) { view.querySelector("#opMsg").textContent = t("Не удалось удалить:") + " " + (e.code || e.message); }
  });
}

function drawRows(ctx) {
  const { view, esc } = ctx;
  const f = ops.form;
  view.querySelector("#opRows").innerHTML = f.rows.map((r, i) => `
    <tr data-i="${i}">
      <td class="muted">${i + 1}</td>
      <td><input data-k="op" value="${esc(r.op)}" maxlength="80" placeholder="${esc(t("Операция {n}", { n: i + 1 }))}"></td>
      <td><input data-k="operator" value="${esc(r.operator)}" maxlength="40" list="opPeople"></td>
      <td><input data-k="value" type="number" min="0" step="0.1" value="${esc(r.value)}" class="num"></td>
      <td><input data-k="waste" type="number" min="0" step="0.1" value="${esc(r.waste)}" class="num"></td>
      <td class="row-btns">
        <button data-up="${i}" title="${t("Выше")}" ${i ? "" : "disabled"}>↑</button>
        <button data-rm="${i}" title="${t("Удалить строку")}">×</button>
      </td>
    </tr>`).join("");
  const people = [...new Set(f.rows.map((r) => r.operator).filter(Boolean))];
  view.querySelector("#opPeople").innerHTML = people.map((p) => `<option value="${esc(p)}">`).join("");

  view.querySelectorAll("#opRows input").forEach((el) => {
    el.addEventListener("input", () => {
      const r = f.rows[+el.closest("tr").dataset.i];
      r[el.dataset.k] = el.type === "number" ? num(el.value) : el.value;
      update(ctx);
    });
    el.addEventListener("keydown", (e) => { if (e.key === "Enter" && el.closest("tr") === view.querySelector("#opRows tr:last-child")) view.querySelector("#opAdd").click(); });
  });
  view.querySelectorAll("[data-rm]").forEach((b) => b.onclick = () => {
    f.rows.splice(+b.dataset.rm, 1);
    if (!f.rows.length) f.rows = EMPTY().rows;
    drawRows(ctx); update(ctx);
  });
  view.querySelectorAll("[data-up]").forEach((b) => b.onclick = () => {
    const i = +b.dataset.up; [f.rows[i - 1], f.rows[i]] = [f.rows[i], f.rows[i - 1]];
    drawRows(ctx); update(ctx);
  });
}

function update(ctx) {
  const { view, esc } = ctx;
  const f = ops.form;
  const takt = num(f.taktSec);
  const rows = f.rows.filter((r) => num(r.value) + num(r.waste) > 0 || r.op);

  // по операциям
  const opItems = rows.map((r, i) => ({ label: r.op || t("Операция {n}", { n: i + 1 }), value: num(r.value), waste: num(r.waste), sub: r.operator || "" }));
  // по операторам
  const byOp = new Map();
  const nobody = t("Без исполнителя");
  for (const r of rows) {
    const k = (r.operator || nobody).trim() || nobody;
    const o = byOp.get(k) || { label: k, value: 0, waste: 0, ops: [] };
    o.value += num(r.value); o.waste += num(r.waste); o.ops.push(r.op || "—");
    byOp.set(k, o);
  }
  const people = [...byOp.values()];

  const work = rows.reduce((s, r) => s + num(r.value) + num(r.waste), 0);
  const valueSum = rows.reduce((s, r) => s + num(r.value), 0);
  const maxLoad = Math.max(0, ...people.map((p) => p.value + p.waste));
  const bottleneck = people.find((p) => p.value + p.waste === maxLoad);
  const minOps = takt ? Math.ceil(work / takt) : 0;
  const balance = people.length && maxLoad ? Math.round((work / (people.length * maxLoad)) * 100) : 0;
  const over = takt ? people.filter((p) => p.value + p.waste > takt) : [];

  view.querySelector("#opStats").innerHTML = `
    <div class="grid takt-kpis">
      <div class="kpi hero"><div class="label">${t("Общее время работы")}</div><div class="num">${fmt(work)}</div>
        <div class="foot"><b>${work ? Math.round((valueSum / work) * 100) : 0}%</b> ${t("полезной работы")}</div></div>
      <div class="kpi"><div class="label">${t("Операторов")}</div><div class="num">${people.length}</div>
        <div class="foot">${takt ? t("<b>минимум {n}</b> при такте {t}", { n: minOps, t: fmt(takt) }) : t("укажите время такта")}</div></div>
      <div class="kpi"><div class="label">${t("Узкое место")}</div><div class="num" style="font-size:24px">${bottleneck ? esc(bottleneck.label) : "—"}</div>
        <div class="foot">${bottleneck ? `<b>${fmt(maxLoad)}</b>${takt ? ` · ${t("{p}% такта", { p: Math.round((maxLoad / takt) * 100) })}` : ""}` : ""}</div></div>
      <div class="kpi"><div class="label">${t("Баланс линии")}</div><div class="num">${balance}<small>%</small></div>
        <div class="foot"><b>100%</b> — ${t("все загружены одинаково")}</div></div>
    </div>
    ${takt && people.length ? (over.length
      ? `<div class="verdict bad">⚠ ${t("Дольше такта: {list}. Перераспределите операции или уберите потери.", { list: over.map((p) => `${esc(p.label)} (${fmt(p.value + p.waste)})`).join(", ") })}</div>`
      : `<div class="verdict ok">✓ ${t("Все операторы укладываются в такт {t}.", { t: fmt(takt) })}</div>`) : ""}`;

  view.querySelector("#opChart1").innerHTML = opItems.length ? columnChart(opItems, takt, esc, (it) => `${esc(it.label)}${it.sub ? ` · ${esc(it.sub)}` : ""}`) : `<div class="muted">${t("Добавьте операции в таблицу.")}</div>`;
  view.querySelector("#opChart2").innerHTML = people.length ? columnChart(people, takt, esc, (it) => `${esc(it.label)}<br><span style="opacity:.75">${it.ops.map(esc).join(", ")}</span>`, true) : `<div class="muted">${t("Укажите исполнителей операций.")}</div>`;
  view.querySelectorAll(".col-chart [data-tip]").forEach((el) => {
    el.addEventListener("mousemove", (ev) => ctx.showTip(el.dataset.tip, ev));
    el.addEventListener("mouseleave", ctx.hideTip);
  });
}

// Колонная диаграмма: полезная работа снизу, потери сверху, пунктир — такт
function columnChart(items, takt, esc, tipHead, showPct = false) {
  const n = items.length;
  const gap = 22, left = 44, right = 70, top = 26, bottom = 54, H = 300;
  // ширина холста не меньше 900, чтобы при паре колонок текст не раздувался
  const W = Math.max(900, left + right + n * 64 + (n - 1) * gap);
  const colW = Math.min(110, (W - left - right - (n - 1) * gap) / n);
  const x0 = left + (W - left - right - (n * colW + (n - 1) * gap)) / 2;
  const maxV = Math.max(takt, ...items.map((it) => it.value + it.waste)) * 1.15 || 10;
  const stepRaw = maxV / 5;
  const mag = 10 ** Math.floor(Math.log10(stepRaw));
  const step = [1, 2, 5, 10].map((k) => k * mag).find((s) => s >= stepRaw) || stepRaw;
  const yMax = Math.ceil(maxV / step) * step;
  const plotH = H - top - bottom;
  const y = (v) => top + plotH - (v / yMax) * plotH;
  const rot = n > 7;
  const lbl = (s, max) => (s.length > max ? s.slice(0, max - 1) + "…" : s);

  let grid = "";
  for (let v = 0; v <= yMax + 1e-9; v += step) {
    grid += `<line x1="${left}" x2="${W - right + 10}" y1="${y(v)}" y2="${y(v)}" class="${v === 0 ? "axis" : "gridline"}"/>
      <text x="${left - 8}" y="${y(v) + 4}" class="tick" text-anchor="end">${Math.round(v * 10) / 10}</text>`;
  }

  const bars = items.map((it, i) => {
    const x = x0 + i * (colW + gap);
    const total = it.value + it.waste;
    const yv = y(it.value), yt = y(total), y0 = y(0);
    const overT = takt && total > takt;
    const r = 4;
    const topSeg = it.waste > 0 ? "waste" : "value";
    const seg = (y1, y2, cls, rounded) => {
      const h = y2 - y1; if (h <= 0.5) return "";
      if (!rounded) return `<rect x="${x}" y="${y1}" width="${colW}" height="${h}" class="${cls}"/>`;
      const rr = Math.min(r, h);
      return `<path d="M${x},${y2} V${y1 + rr} Q${x},${y1} ${x + rr},${y1} H${x + colW - rr} Q${x + colW},${y1} ${x + colW},${y1 + rr} V${y2} Z" class="${cls}"/>`;
    };
    const valueSeg = seg(yv, y0, "seg-value", topSeg === "value");
    const wasteSeg = it.waste > 0 ? seg(yt, yv - (it.value > 0 ? 2 : 0), "seg-waste", true) : "";
    const pct = takt ? Math.round((total / takt) * 100) : 0;
    const tip = `${tipHead(it)}<br>${t("Полезная")}: ${fmt(it.value)} · ${t("Потери")}: ${fmt(it.waste)}<br><b>${t("Итого")}: ${fmt(total)}</b>${takt ? ` · ${t("{p}% такта", { p: pct })}` : ""}`;
    const name = esc(lbl(it.label, rot ? 18 : Math.max(8, Math.floor((colW + gap) / 7.2))));
    return `<g data-tip="${esc(tip)}">
      <rect x="${x - gap / 2}" y="${top}" width="${colW + gap}" height="${plotH}" fill="transparent"/>
      ${valueSeg}${wasteSeg}
      <text x="${x + colW / 2}" y="${yt - 7}" text-anchor="middle" class="val ${overT ? "over" : ""}">${overT ? "⚠ " : ""}${showPct && takt ? pct + "%" : fmtN(total)}</text>
      ${rot
        ? `<text transform="translate(${x + colW / 2},${y0 + 14}) rotate(-35)" text-anchor="end" class="xl">${name}</text>`
        : `<text x="${x + colW / 2}" y="${y0 + 18}" text-anchor="middle" class="xl">${name}</text>`}
    </g>`;
  }).join("");

  const taktLine = takt ? `<line x1="${left}" x2="${W - right + 10}" y1="${y(takt)}" y2="${y(takt)}" class="takt"/>
    <text x="${W - right + 14}" y="${y(takt) + 4}" class="takt-l">${t("такт")} ${fmt(takt)}</text>` : "";

  return `<div class="col-chart">
    <div class="legend left"><span><i style="background:var(--value)"></i>${t("Полезная работа")}</span><span><i style="background:var(--waste)"></i>${t("Потери")}</span>${takt ? `<span><i class="dash"></i>${t("Время такта")}</span>` : ""}</div>
    <div class="chart-scroll"><svg viewBox="0 0 ${W} ${H + (rot ? 40 : 0)}" style="min-width:${Math.min(W, 1400) * 0.7}px" role="img" aria-label="${t("Колонная диаграмма")}">
      ${grid}${bars}${taktLine}
      <text x="${left - 8}" y="${top - 12}" class="tick" text-anchor="end">${t("сек")}</text>
    </svg></div></div>`;
}

const SAMPLE_OPS = [t("Взвесить муку"), t("Замесить тесто"), t("Нарезать начинку"), t("Обжарить фарш"), t("Раскатать тесто"), t("Слепить пирожки"), t("Уложить на противень"), t("Выпечка (контроль)"), t("Упаковать"), t("Подписать лотки"), t("Помыть инвентарь")];

function randomData(name) {
  const r = (a, b) => Math.round((a + Math.random() * (b - a)) * 10) / 10;
  const nOps = 6 + Math.floor(Math.random() * 4);
  const nPeople = 2 + Math.floor(Math.random() * 3);
  const pool = [...SAMPLE_OPS].sort(() => Math.random() - 0.5).slice(0, nOps);
  const rows = pool.map((op, i) => ({
    op, operator: opName(Math.min(nPeople, Math.floor((i / nOps) * nPeople) + 1)),
    value: r(8, 55), waste: r(2, 28),
  }));
  const work = rows.reduce((s, x) => s + x.value + x.waste, 0);
  return { name: name || t("Пример (случайные данные)"), taktSec: Math.round((work / nPeople) * r(0.85, 1.15)), note: "", rows };
}

async function save(ctx) {
  const { view, db } = ctx;
  const f = ops.form;
  const msg = view.querySelector("#opMsg");
  const rows = f.rows
    .filter((r) => r.op || num(r.value) || num(r.waste))
    .slice(0, 200)
    .map((r) => ({ op: String(r.op || "").slice(0, 80), operator: String(r.operator || "").slice(0, 40), value: num(r.value), waste: num(r.waste) }));
  if (!rows.length) { msg.textContent = t("Добавьте хотя бы одну операцию."); return; }
  const now = new Date().toISOString();
  const data = { name: (f.name || "").trim().slice(0, 120) || t("Диаграмма от {d}", { d: new Date().toLocaleDateString(locale) }), taktSec: num(f.taktSec), note: String(f.note || "").slice(0, 300), rows, updated_at: now };
  try {
    if (ops.editId) {
      data.created_at = ops.list.find((x) => x.id === ops.editId)?.created_at || now;
      await setDoc(doc(db, "charts", ops.editId), own(data));
    } else {
      data.created_at = now;
      ops.editId = (await addDoc(collection(db, "charts"), own(data))).id;
    }
    ops.form = { ...data, rows: rows.map((r) => ({ ...r })) };
    await loadCharts(db);
    ops.msg = "";
    draw(ctx);
    const m = view.querySelector("#opMsg"); m.textContent = "✓ " + t("Сохранено"); m.classList.add("ok");
  } catch (e) { msg.textContent = t("Не удалось сохранить:") + " " + (e.code || e.message); }
}
