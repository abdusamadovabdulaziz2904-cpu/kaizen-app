import { initializeApp } from "https://www.gstatic.com/firebasejs/10.12.2/firebase-app.js";
import { getAuth, GoogleAuthProvider, signInWithPopup, signInWithRedirect, getRedirectResult, onAuthStateChanged, signOut }
  from "https://www.gstatic.com/firebasejs/10.12.2/firebase-auth.js";
import { getFirestore, collection, getDocs, addDoc, setDoc, deleteDoc, doc }
  from "https://www.gstatic.com/firebasejs/10.12.2/firebase-firestore.js";
import { firebaseConfig } from "./firebase-config.js";
import { renderNewAnalysis } from "./video.js";
import { preciseTime } from "./manual.js";
import { renderOps } from "./ops.js";
import { myDocs, own, accessOf, claimLegacy } from "./data.js";
import { renderMembers } from "./members.js";

const fb = initializeApp(firebaseConfig);
const auth = getAuth(fb);
const db = getFirestore(fb);

const $ = (id) => document.getElementById(id);
const esc = (s) => String(s ?? "").replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" }[c]));
const mmss = (sec) => { const t = Math.round(Number(sec) || 0); return `${Math.floor(t / 60)}:${String(t % 60).padStart(2, "0")}`; };
const fmtDate = (iso) => iso ? new Date(iso).toLocaleDateString("ru-RU", { day: "2-digit", month: "2-digit", year: "numeric" }) : "—";
const pct = (a, b) => (b ? Math.round((a / b) * 100) : 0);
// секунд, отмеченных типом t (у новых разборов один кадр = step_sec секунд, у старых — 1 с)
const typeSec = (a, t) => (a.actions || []).filter((x) => x.t === t).length * (a.step_sec || 1);

// ── Справочники ──────────────────────────────────────────────
const TYPE = {
  value: { label: "Полезная работа", color: "var(--value)" },
  waste: { label: "Потери", color: "var(--waste)" },
};
const CATEGORY = {
  motion: "Лишние движения",
  transport: "Транспортировка",
  inventory: "Запасы",
  waiting: "Ожидание",
  defects: "Брак",
  overprocessing: "Лишняя обработка",
  overproduction: "Перепроизводство",
  skills: "Неиспользованные навыки",
  other: "Другое",
};
const catLabel = (c) => CATEGORY[c] || c || "Другое";
const PLAN_KIND = {
  machine: { label: "Оборудование", color: "var(--value)" },
  table: { label: "Стол", color: "var(--s3)" },
  shelf: { label: "Стеллаж", color: "var(--s4)" },
  wall: { label: "Стена", color: "var(--muted)" },
  door: { label: "Дверь", color: "var(--s5)" },
  other: { label: "Другое", color: "var(--s7)" },
};

// ── Состояние ────────────────────────────────────────────────
const state = { tab: "overview", analyses: [], diagrams: [], selA: null, selD: null, loaded: false, q: "" };
const matchQ = (...parts) => !state.q || parts.some((p) => String(p ?? "").toLowerCase().includes(state.q));

// ── Вход ─────────────────────────────────────────────────────
$("loginBtn").onclick = async () => {
  $("loginError").textContent = "";
  const provider = new GoogleAuthProvider();
  try { await signInWithPopup(auth, provider); }
  catch (e) {
    // если браузер заблокировал всплывающее окно — входим через переадресацию
    if (e.code === "auth/popup-blocked" || e.code === "auth/operation-not-supported-in-this-environment") {
      return signInWithRedirect(auth, provider);
    }
    $("loginError").textContent = "Не удалось войти: " + (e.code || e.message);
  }
};
getRedirectResult(auth).catch((e) => { $("loginError").textContent = "Не удалось войти: " + (e.code || e.message); });

onAuthStateChanged(auth, async (user) => {
  if (!user) {
    $("login").hidden = false; $("view").innerHTML = ""; $("user").innerHTML = "";
    return;
  }
  $("login").hidden = true;
  const name = user.displayName || user.email;
  const initials = name.split(/\s+/).map((w) => w[0]).slice(0, 2).join("").toUpperCase();
  $("user").innerHTML = `
    <span class="avatar">${user.photoURL ? `<img src="${esc(user.photoURL)}" alt="" referrerpolicy="no-referrer">` : esc(initials)}</span>
    <span class="who"><div class="name">${esc(name)}</div><div class="mail">${esc(user.email || "")}</div></span>`;
  $("view").innerHTML = `<div class="empty">Проверяю доступ…</div>`;
  state.access = await accessOf(db, user.email);
  document.querySelector('[data-tab="members"]').hidden = state.access !== "admin";
  if (state.access === "none") {
    state.loaded = false;
    $("view").innerHTML = `<div class="card no-access">
      <h2>Нет доступа</h2>
      <p>Аккаунт <b>${esc(user.email || "")}</b> ещё не добавлен в программу «Кайдзен».</p>
      <p>Попросите владельца программы добавить этот адрес на странице «Доступ», затем обновите страницу.</p>
      <button class="btn-outline" id="noAccessOut">Войти другим аккаунтом</button>
    </div>`;
    $("noAccessOut").onclick = logout;
    return;
  }
  if (state.access === "admin") await claimLegacy(db);
  await loadData();
});
// после выхода перезагружаем страницу, чтобы данные прежнего пользователя не остались в памяти
const logout = () => signOut(auth).then(() => location.reload());
$("logout").onclick = logout;
$("menuBtn").onclick = () => document.body.classList.toggle("menu-open");
$("search").addEventListener("input", (e) => {
  state.q = e.target.value.trim().toLowerCase();
  if (state.q && (state.tab === "overview" || state.tab === "diagrams")) setTab("kaizen");
  else render();
});

async function loadData() {
  $("view").innerHTML = `<div class="empty">Загружаю данные…</div>`;
  try {
    const [a, d] = await Promise.all([myDocs(db, "analyses"), myDocs(db, "diagrams")]);
    state.analyses = a.docs.map((x) => ({ id: x.id, ...x.data() }))
      .sort((p, q) => String(q.created_at).localeCompare(String(p.created_at)));
    state.diagrams = d.docs.map((x) => ({ id: x.id, ...x.data() }))
      .sort((p, q) => String(q.created_at).localeCompare(String(p.created_at)));
    state.selA = state.analyses[0]?.id ?? null;
    state.selD = state.diagrams.find((x) => (x.plan?.items?.length || x.points?.length))?.id ?? state.diagrams[0]?.id ?? null;
    await loadTakt();
    state.loaded = true;
    $("badgeA").textContent = state.analyses.length || "";
    $("badgeK").textContent = state.analyses.reduce((n, a) => n + (a.problems?.items?.length || 0), 0) || "";
    render();
  } catch (e) {
    const denied = e.code === "permission-denied";
    $("view").innerHTML = `<div class="card error">${denied
      ? "У этого Google-аккаунта нет доступа к базе «Кайдзен». Попросите владельца программы добавить вас на странице «Доступ»."
      : "Ошибка загрузки: " + esc(e.message)}</div>`;
  }
}

// ── Вкладки ──────────────────────────────────────────────────
function setTab(tab) {
  state.tab = tab;
  document.querySelectorAll(".nav button[data-tab]").forEach((x) => x.classList.toggle("active", x.dataset.tab === tab));
  document.body.classList.remove("menu-open");
  render();
  scrollTo({ top: 0 });
}
document.querySelectorAll(".nav").forEach((nav) => nav.addEventListener("click", (e) => {
  const b = e.target.closest("button[data-tab]");
  if (b) setTab(b.dataset.tab);
}));

function render() {
  if (!state.loaded) return;
  hideTip();
  if (state.tab === "overview") renderOverview();
  else if (state.tab === "analyses") renderAnalyses();
  else if (state.tab === "diagrams") renderDiagrams();
  else if (state.tab === "takt") renderTakt();
  else if (state.tab === "members") renderMembers({ view: $("view"), db, esc, me: auth.currentUser?.email || "" });
  else if (state.tab === "ops") renderOps({
    view: $("view"), db, esc, showTip, hideTip,
    taktList: () => state.takt.map((t) => ({ name: t.name || "Без названия", takt: taktCalc(t).takt })).filter((t) => t.takt > 0),
  });
  else if (state.tab === "new") renderNewAnalysis({
    view: $("view"), db, esc, mmss,
    onSaved: async (id) => { await loadData(); state.selA = id; setTab("analyses"); },
  });
  else renderKaizen();
}

// ── Подсказка ────────────────────────────────────────────────
const tip = $("tooltip");
function showTip(html, ev) {
  tip.innerHTML = html; tip.hidden = false;
  const pad = 14, w = tip.offsetWidth, h = tip.offsetHeight;
  let x = ev.clientX + pad, y = ev.clientY + pad;
  if (x + w > innerWidth - 8) x = ev.clientX - w - pad;
  if (y + h > innerHeight - 8) y = ev.clientY - h - pad;
  tip.style.left = x + "px"; tip.style.top = y + "px";
}
function hideTip() { tip.hidden = true; }

// ── Анализы ──────────────────────────────────────────────────
function segmentsOf(actions, step = 1) {
  const segs = [];
  for (const a of actions) {
    const last = segs[segs.length - 1];
    if (last && last.d === a.d && last.t === a.t && Math.abs(last.end - a.s) < step / 2) last.end = a.s + step;
    else segs.push({ d: a.d, t: a.t, start: a.s, end: a.s + step });
  }
  return segs;
}
const dur = (s) => { const v = Math.round(s * 10) / 10; return Number.isInteger(v) ? String(v) : v.toFixed(1).replace(".", ","); };

function renderAnalyses() {
  const v = $("view");
  if (!state.analyses.length) { v.innerHTML = `<div class="empty">Анализов пока нет.</div>`; return; }
  const a = state.analyses.find((x) => x.id === state.selA) || state.analyses[0];
  const actions = [...(a.actions || [])].sort((p, q) => p.s - q.s);
  const total = a.duration_sec || actions.length;
  const step = a.step_sec || 1;
  const valueSec = typeSec(a, "value");
  const wasteSec = typeSec(a, "waste");
  const problems = a.problems?.items || [];
  const segs = segmentsOf(actions, step).filter((s) => matchQ(s.d));

  v.innerHTML = `
  <div class="layout">
    <div class="list">${state.analyses.map((x) => `
      <button data-id="${esc(x.id)}" class="${x.id === a.id ? "active" : ""}">
        <span class="title">${esc(x.title || "Без названия")}</span>
        <span class="sub">${fmtDate(x.created_at)} · ${mmss(x.duration_sec || x.actions?.length || 0)} · ${(x.problems?.items || []).length} проблем</span>
      </button>`).join("")}
    </div>
    <div>
      <h2>${esc(a.title || "Без названия")}</h2>
      <div class="stats">
        <div class="stat"><div class="label">Длительность</div><div class="num">${mmss(total)}</div></div>
        <div class="stat"><div class="label">Полезная работа</div><div class="num">${pct(valueSec, total)}% <small>${mmss(valueSec)}</small></div></div>
        <div class="stat"><div class="label">Потери</div><div class="num">${pct(wasteSec, total)}% <small>${mmss(wasteSec)}</small></div></div>
        <div class="stat"><div class="label">Найдено проблем</div><div class="num">${problems.length}</div></div>
      </div>

      <div class="card">
        <h3>Хронометраж по секундам</h3>
        <div class="legend left">
          <span><i style="background:var(--value)"></i>Полезная работа</span>
          <span><i style="background:var(--waste)"></i>Потери</span>
        </div>
        ${timelineSvg(actions, total, step)}
        <div class="sub" style="display:flex;justify-content:space-between"><span>0:00</span><span>${mmss(total)}</span></div>
      </div>

      <div class="card">
        <h3>Проблемы и кайдзен-предложения</h3>
        ${problems.length ? problems.map((p, i) => `
          <div class="problem" data-pi="${i}">
            <div class="head">
              <strong>${esc(p.title)}</strong>
              <span class="sec-lost">${p.seconds ?? "—"} с</span>
            </div>
            <span class="pill">${esc(catLabel(p.category))} · ${(p.ranges || []).map((r) => `${mmss(r.start)}–${mmss(r.end)}`).join(", ")}</span>
            <p>${esc(p.note)}</p>
          </div>`).join("") : `<div class="muted">Проблемы не найдены.</div>`}
      </div>

      <div class="card">
        <h3>Действия (${segs.length})</h3>
        <div class="scroll"><table>
          <thead><tr><th class="num">Время</th><th>Действие</th><th>Тип</th><th class="num">Сек</th></tr></thead>
          <tbody>${segs.map((s) => `
            <tr><td class="num">${mmss(s.start)}</td><td>${esc(s.d)}</td>
            <td><span class="pill"><i style="background:${TYPE[s.t]?.color || "var(--muted)"}"></i>${esc(TYPE[s.t]?.label || s.t)}</span></td>
            <td class="num">${dur(s.end - s.start)}</td></tr>`).join("")}
          </tbody>
        </table></div>
      </div>
    </div>
  </div>`;

  v.querySelectorAll(".list button").forEach((b) => b.onclick = () => { state.selA = b.dataset.id; render(); });

  // подсказка на шкале
  const svg = v.querySelector(".timeline");
  const bySlot = new Map(actions.map((x) => [Math.round(x.s / step), x]));
  svg.addEventListener("mousemove", (ev) => {
    const r = svg.getBoundingClientRect();
    const sec = ((ev.clientX - r.left) / r.width) * total;
    const x = bySlot.get(Math.floor(sec / step)) || bySlot.get(Math.round(sec / step));
    if (!x) return hideTip();
    showTip(`<b>${step < 1 ? preciseTime(x.s) : mmss(x.s)}</b> ·${esc(TYPE[x.t]?.label || x.t)}<br>${esc(x.d)}`, ev);
  });
  svg.addEventListener("mouseleave", hideTip);

  // подсветка интервалов проблемы на шкале
  const hl = svg.querySelector(".hl-group");
  v.querySelectorAll(".problem").forEach((el) => {
    el.onmouseenter = () => {
      const p = problems[+el.dataset.pi];
      hl.innerHTML = (p.ranges || []).map((r) =>
        `<rect class="hl" x="${r.start}" y="1" width="${Math.max(1, r.end - r.start)}" height="38" rx="1" vector-effect="non-scaling-stroke"/>`).join("");
    };
    el.onmouseleave = () => { hl.innerHTML = ""; };
  });
}

function timelineSvg(actions, total, step = 1) {
  const rects = actions.map((x) =>
    `<rect class="sec" x="${x.s}" y="4" width="${step}" height="32" fill="${TYPE[x.t]?.color || "var(--muted)"}"/>`).join("");
  return `<svg class="timeline" viewBox="0 0 ${Math.max(total, 1)} 40" preserveAspectRatio="none" height="56" role="img"
    aria-label="Шкала: каждая секунда окрашена по типу действия">${rects}<g class="hl-group"></g></svg>`;
}

// ── Диаграммы ────────────────────────────────────────────────
function renderDiagrams() {
  const v = $("view");
  if (!state.diagrams.length) { v.innerHTML = `<div class="empty">Диаграмм пока нет.</div>`; return; }
  const d = state.diagrams.find((x) => x.id === state.selD) || state.diagrams[0];
  const plan = d.plan || {};
  const items = plan.items || [];
  const pts = d.points || [];
  const W = plan.widthM || 10, H = plan.heightM || 10;
  const routePts = pts.map((p) => [p.x * W, p.y * H]);
  let routeLen = 0;
  for (let i = 1; i < routePts.length; i++) routeLen += Math.hypot(routePts[i][0] - routePts[i - 1][0], routePts[i][1] - routePts[i - 1][1]);
  const kinds = [...new Set(items.map((x) => x.kind))];

  v.innerHTML = `
  <div class="layout">
    <div class="list">${state.diagrams.map((x) => `
      <button data-id="${esc(x.id)}" class="${x.id === d.id ? "active" : ""}">
        <span class="title">${esc(x.title || "Без названия")}</span>
        <span class="sub">${fmtDate(x.created_at)} · ${(x.plan?.items || []).length} объектов · ${(x.points || []).length} точек</span>
      </button>`).join("")}
    </div>
    <div>
      <h2>${esc(d.title || "Без названия")}</h2>
      ${d.kind === "photo" ? `<p class="sub">Маршрут отмечался на фотографии, а сами фото хранились у старой программы и не сохранились. Точки показаны в относительных координатах.</p>` : ""}
      <div class="stats">
        <div class="stat"><div class="label">Помещение</div><div class="num">${W}×${H} <small>м</small></div></div>
        <div class="stat"><div class="label">Объектов на плане</div><div class="num">${items.length}</div></div>
        <div class="stat"><div class="label">Точек маршрута</div><div class="num">${pts.length}</div></div>
        <div class="stat"><div class="label">Длина маршрута</div><div class="num">${routeLen ? routeLen.toFixed(1) : "—"} <small>м</small></div></div>
      </div>
      <div class="card">
        <div class="legend left">
          ${kinds.map((k) => `<span><i style="background:${(PLAN_KIND[k] || PLAN_KIND.other).color}"></i>${esc((PLAN_KIND[k] || { label: k }).label)}</span>`).join("")}
          ${pts.length ? `<span><i style="background:var(--waste);border-radius:50%"></i>Маршрут (спагетти)</span>` : ""}
        </div>
        ${items.length || pts.length ? `<div class="plan-wrap">${planSvg(W, H, items, routePts, pts)}</div>`
          : `<div class="empty">На этой диаграмме нет объектов и маршрута.</div>`}
      </div>
      ${pts.some((p) => p.note) ? `<div class="card"><h3>Отметки на маршруте</h3><table><tbody>
        ${pts.map((p, i) => p.note ? `<tr><td class="num">${i + 1}</td><td>${esc(p.note)}</td></tr>` : "").join("")}</tbody></table></div>` : ""}
    </div>
  </div>`;

  v.querySelectorAll(".list button").forEach((b) => b.onclick = () => { state.selD = b.dataset.id; render(); });
  v.querySelectorAll(".plan [data-tip]").forEach((el) => {
    el.addEventListener("mousemove", (ev) => showTip(el.dataset.tip, ev));
    el.addEventListener("mouseleave", hideTip);
  });
}

function planSvg(W, H, items, routePts, pts) {
  const rects = items.map((it) => {
    const k = PLAN_KIND[it.kind] || PLAN_KIND.other;
    const t = `${esc(it.label || k.label)}<br>${it.w}×${it.h} м`;
    return `<rect class="item" x="${it.x}" y="${it.y}" width="${it.w}" height="${it.h}" rx="0.04" fill="${k.color}" data-tip="${esc(t)}"/>`
      + (it.label ? `<text x="${it.x + 0.05}" y="${it.y + 0.35}">${esc(it.label)}</text>` : "");
  }).join("");
  const path = routePts.length > 1 ? `<polyline class="route" points="${routePts.map((p) => p.join(",")).join(" ")}"/>` : "";
  const dots = routePts.map((p, i) =>
    `<circle class="pt" cx="${p[0]}" cy="${p[1]}" r="0.14" data-tip="${esc(`Точка ${i + 1}${pts[i].note ? ": " + esc(pts[i].note) : ""}`)}"/>`).join("");
  return `<svg class="plan" viewBox="-0.2 -0.2 ${W + 0.4} ${H + 0.4}" role="img" aria-label="План помещения">
    <rect class="room" x="0" y="0" width="${W}" height="${H}" vector-effect="non-scaling-stroke"/>
    ${rects}${path}${dots}</svg>`;
}

// ── Кайдзен-предложения (все проблемы из всех анализов) ──────
function renderKaizen() {
  const v = $("view");
  const all = state.analyses.flatMap((a) => (a.problems?.items || []).map((p) => ({ ...p, analysis: a })))
    .filter((p) => matchQ(p.title, p.note, catLabel(p.category)))
    .sort((p, q) => (q.seconds || 0) - (p.seconds || 0));
  if (!all.length) { v.innerHTML = `<div class="empty">${state.q ? "Ничего не найдено по запросу «" + esc(state.q) + "»." : "Предложений пока нет."}</div>`; return; }
  const byCat = {};
  for (const p of all) byCat[p.category] = (byCat[p.category] || 0) + (p.seconds || 0);
  const cats = Object.entries(byCat).sort((a, b) => b[1] - a[1]);
  const max = cats[0][1] || 1;
  const totalLost = all.reduce((s, p) => s + (p.seconds || 0), 0);

  v.innerHTML = `
    <h2>Кайдзен-предложения</h2>
    <div class="stats">
      <div class="stat"><div class="label">Всего проблем</div><div class="num">${all.length}</div></div>
      <div class="stat"><div class="label">Потери в найденных проблемах</div><div class="num">${mmss(totalLost)}</div></div>
      <div class="stat"><div class="label">Анализов</div><div class="num">${state.analyses.length}</div></div>
    </div>
    <div class="card">
      <h3>Потери по видам, секунд</h3>
      <div class="bars">${cats.map(([c, s]) => `
        <div class="bar-row" data-tip="${esc(catLabel(c))}: ${s} с (${pct(s, totalLost)}%)">
          <span>${esc(catLabel(c))}</span>
          <div class="bar-track"><div class="bar" style="width:${(s / max) * 100}%"></div></div>
          <span class="num">${s} с</span>
        </div>`).join("")}
      </div>
    </div>
    <div class="card">
      <h3>Список предложений</h3>
      <table>
        <thead><tr><th>Проблема</th><th>Вид потерь</th><th class="num">Потеря, с</th><th>Анализ</th></tr></thead>
        <tbody>${all.map((p) => `
          <tr><td><strong>${esc(p.title)}</strong><div class="sub">${esc(p.note)}</div></td>
          <td>${esc(catLabel(p.category))}</td><td class="num">${p.seconds ?? "—"}</td>
          <td><a href="#" data-a="${esc(p.analysis.id)}">${esc(p.analysis.title || "—")}</a></td></tr>`).join("")}
        </tbody>
      </table>
    </div>`;

  v.querySelectorAll("[data-tip]").forEach((el) => {
    el.addEventListener("mousemove", (ev) => showTip(el.dataset.tip, ev));
    el.addEventListener("mouseleave", hideTip);
  });
  v.querySelectorAll("a[data-a]").forEach((el) => el.onclick = (e) => {
    e.preventDefault();
    state.selA = el.dataset.a;
    setTab("analyses");
  });
}

// ── Время такта ──────────────────────────────────────────────
const TAKT_DEFAULT = { name: "", shiftMin: 480, shifts: 1, breakMin: 60, downtimeMin: 0, demand: 100, unit: "порций", cycleSec: 0, analysisId: "", note: "" };
state.takt = [];
state.taktForm = { ...TAKT_DEFAULT };
state.taktEditId = null;
state.taktMsg = "";

async function loadTakt() {
  try {
    const s = await myDocs(db, "takt");
    state.takt = s.docs.map((x) => ({ id: x.id, ...x.data() }))
      .sort((p, q) => String(q.updated_at || q.created_at).localeCompare(String(p.updated_at || p.created_at)));
  } catch (e) { state.takt = []; state.taktMsg = "Не удалось загрузить сохранённые расчёты: " + (e.code || e.message); }
}

function taktCalc(f) {
  const n = (x) => Math.max(0, Number(x) || 0);
  const perShiftMin = Math.max(0, n(f.shiftMin) - n(f.breakMin) - n(f.downtimeMin));
  const availSec = perShiftMin * n(f.shifts) * 60;
  const demand = n(f.demand);
  const takt = demand ? availSec / demand : 0;
  const cycle = n(f.cycleSec);
  const a = state.analyses.find((x) => x.id === f.analysisId);
  const problemsSec = a ? (a.problems?.items || []).reduce((s, p) => s + (p.seconds || 0), 0) : 0;
  const valueSec = a ? typeSec(a, "value") : 0;
  return {
    perShiftMin, availSec, demand, takt, cycle, a,
    operators: takt && cycle ? Math.ceil(cycle / takt) : 0,
    load: takt && cycle ? cycle / takt : 0,
    maxOut: cycle ? Math.floor(availSec / cycle) : 0,
    afterKaizen: a && cycle ? Math.max(0, cycle - problemsSec * (cycle / (a.duration_sec || cycle))) : 0,
    valueOnly: a && cycle ? valueSec * (cycle / (a.duration_sec || cycle)) : 0,
  };
}
const secFmt = (s) => (s >= 60 ? mmss(s) : (Math.round(s * 10) / 10).toString().replace(".", ",") + " с");

function renderTakt() {
  const v = $("view");
  const f = state.taktForm;
  const field = (key, label, attrs = "", hint = "") => `
    <label class="field"><span>${label}</span>
      <input data-k="${key}" value="${esc(f[key])}" ${attrs}>${hint ? `<small>${hint}</small>` : ""}</label>`;

  v.innerHTML = `
    <div class="page-head">
      <div><h1>Время такта</h1><p>С какой скоростью нужно выпускать продукцию, чтобы успеть за спросом.</p></div>
      <div style="display:flex;gap:10px;flex-wrap:wrap">
        <button class="btn-outline" id="taktNew">Новый расчёт</button>
        <button class="btn-primary" id="taktSave">${state.taktEditId ? "Сохранить изменения" : "＋ Сохранить расчёт"}</button>
      </div>
    </div>
    <p class="error" id="taktMsg">${esc(state.taktMsg)}</p>

    <div class="grid takt-grid">
      <div class="box">
        <h3>Исходные данные</h3>
        ${field("name", "Название расчёта", 'placeholder="Например: Пирожки, будни" maxlength="120"')}
        <div class="field-row">
          ${field("shiftMin", "Смена, мин", 'type="number" min="1" step="1"')}
          ${field("shifts", "Смен в день", 'type="number" min="1" step="1"')}
        </div>
        <div class="field-row">
          ${field("breakMin", "Перерывы, мин", 'type="number" min="0" step="1"', "обед, чай, планёрка")}
          ${field("downtimeMin", "Плановые простои, мин", 'type="number" min="0" step="1"', "уборка, переналадка")}
        </div>
        <div class="field-row">
          ${field("demand", "Спрос в день", 'type="number" min="1" step="1"')}
          ${field("unit", "Единица", 'placeholder="порций" maxlength="20"')}
        </div>
        <h3 style="margin-top:18px">Время цикла (для сравнения)</h3>
        <label class="field"><span>Взять из анализа</span>
          <select data-k="analysisId">
            <option value="">— не выбран —</option>
            ${state.analyses.map((a) => `<option value="${esc(a.id)}" ${a.id === f.analysisId ? "selected" : ""}>${esc(a.title || a.id)} · ${mmss(a.duration_sec || 0)}</option>`).join("")}
          </select></label>
        ${field("cycleSec", "Время цикла на 1 единицу, сек", 'type="number" min="0" step="0.1"', "сколько секунд уходит на одну единицу сейчас")}
        ${field("note", "Заметка", 'maxlength="300" placeholder="необязательно"')}
      </div>
      <div id="taktResults"></div>
    </div>

    <div class="card" style="margin-top:16px">
      <h3>Сохранённые расчёты</h3>
      ${state.takt.length ? `<table>
        <thead><tr><th>Название</th><th class="num">Спрос</th><th class="num">Доступно, мин</th><th class="num">Такт</th><th class="num">Цикл</th><th></th></tr></thead>
        <tbody>${state.takt.map((t) => { const r = taktCalc(t); return `
          <tr class="${t.id === state.taktEditId ? "row-active" : ""}">
            <td><strong>${esc(t.name || "Без названия")}</strong><div class="sub">${fmtDate(t.updated_at || t.created_at)}${t.note ? " · " + esc(t.note) : ""}</div></td>
            <td class="num">${r.demand} ${esc(t.unit || "")}</td>
            <td class="num">${Math.round(r.availSec / 60)}</td>
            <td class="num"><b>${r.takt ? secFmt(r.takt) : "—"}</b></td>
            <td class="num">${r.cycle ? secFmt(r.cycle) : "—"}</td>
            <td class="num"><button class="pill-btn" data-open-t="${esc(t.id)}">Открыть</button>
              <button class="pill-btn danger" data-del-t="${esc(t.id)}">Удалить</button></td>
          </tr>`; }).join("")}</tbody></table>`
        : `<div class="muted">Пока нет сохранённых расчётов. Заполните данные и нажмите «Сохранить расчёт».</div>`}
    </div>`;

  renderTaktResults();

  v.querySelectorAll("[data-k]").forEach((el) => {
    el.addEventListener("input", () => {
      f[el.dataset.k] = el.type === "number" ? (el.value === "" ? "" : Number(el.value)) : el.value;
      if (el.dataset.k === "analysisId") {
        const a = state.analyses.find((x) => x.id === el.value);
        if (a && !f.cycleSec) { f.cycleSec = a.duration_sec || 0; v.querySelector('[data-k="cycleSec"]').value = f.cycleSec; }
      }
      renderTaktResults();
    });
  });
  $("taktNew").onclick = () => { state.taktForm = { ...TAKT_DEFAULT }; state.taktEditId = null; state.taktMsg = ""; renderTakt(); };
  $("taktSave").onclick = saveTakt;
  v.querySelectorAll("[data-open-t]").forEach((b) => b.onclick = () => {
    const t = state.takt.find((x) => x.id === b.dataset.openT);
    state.taktForm = { ...TAKT_DEFAULT, ...t }; delete state.taktForm.id;
    state.taktEditId = t.id; state.taktMsg = ""; renderTakt(); scrollTo({ top: 0 });
  });
  v.querySelectorAll("[data-del-t]").forEach((b) => b.onclick = async () => {
    const t = state.takt.find((x) => x.id === b.dataset.delT);
    if (b.dataset.confirm !== "1") { b.dataset.confirm = "1"; b.textContent = "Точно удалить?"; return; }
    try {
      await deleteDoc(doc(db, "takt", t.id));
      state.takt = state.takt.filter((x) => x.id !== t.id);
      if (state.taktEditId === t.id) state.taktEditId = null;
      state.taktMsg = ""; renderTakt();
    } catch (e) { $("taktMsg").textContent = "Не удалось удалить: " + (e.code || e.message); }
  });
}

function renderTaktResults() {
  const box = $("taktResults");
  if (!box) return;
  const f = state.taktForm;
  const r = taktCalc(f);
  const unit = f.unit || "ед.";
  let status = "";
  if (r.takt && r.cycle) {
    const diff = r.takt - r.cycle;
    status = diff >= 0
      ? `<div class="verdict ok">✓ Успеваете: запас ${secFmt(diff)} на каждую единицу (загрузка ${Math.round(r.load * 100)}%).</div>`
      : `<div class="verdict bad">⚠ Не успеваете: не хватает ${secFmt(-diff)} на каждую единицу. Нужно минимум ${r.operators} чел. или сокращать цикл.</div>`;
  }
  const bars = [];
  if (r.cycle) bars.push(["Текущий цикл", r.cycle]);
  if (r.afterKaizen) bars.push(["После кайдзен", r.afterKaizen]);
  if (r.valueOnly) bars.push(["Только полезная работа", r.valueOnly]);
  const maxB = Math.max(r.takt, ...bars.map((b) => b[1])) * 1.1 || 1;

  box.innerHTML = `
    <div class="grid takt-kpis">
      <div class="kpi hero"><div class="label">Время такта</div>
        <div class="num">${r.takt ? secFmt(r.takt) : "—"}</div>
        <div class="foot"><b>${r.takt ? (Math.round(r.takt * 10) / 10).toString().replace(".", ",") : "—"} сек</b> на единицу (${esc(unit)})</div></div>
      <div class="kpi"><div class="label">Доступное время</div>
        <div class="num">${Math.round(r.availSec / 60)}<small> мин</small></div>
        <div class="foot"><b>${r.perShiftMin} мин</b> × ${Number(f.shifts) || 0} смен</div></div>
      <div class="kpi"><div class="label">Нужно операторов</div>
        <div class="num">${r.operators || "—"}</div>
        <div class="foot">${r.cycle ? `<b>${secFmt(r.cycle)}</b> цикл ÷ такт` : "укажите время цикла"}</div></div>
      <div class="kpi"><div class="label">Выпуск при текущем цикле</div>
        <div class="num">${r.maxOut || "—"}</div>
        <div class="foot">${r.maxOut ? `<b>${r.maxOut >= r.demand ? "≥" : "<"} спроса</b> ${r.demand} ${esc(unit)}` : "укажите время цикла"}</div></div>
    </div>
    ${status}
    <div class="box" style="margin-top:16px">
      <h3>Цикл против такта <span class="sub">время на единицу</span></h3>
      ${r.takt && bars.length ? `
        <div class="takt-chart">
          ${bars.map(([label, s]) => `
            <div class="bar-row" data-tip="${esc(label)}: ${secFmt(s)}">
              <span>${esc(label)}</span>
              <div class="bar-track plain"><div class="bar ${s > r.takt ? "over" : ""}" style="width:${(s / maxB) * 100}%"></div>
                <i class="takt-mark" style="left:${(r.takt / maxB) * 100}%"></i></div>
              <span class="num">${secFmt(s)}</span>
            </div>`).join("")}
        </div>
        <div class="legend left"><span><i style="background:var(--g-700)"></i>Укладывается в такт</span>
          <span><i style="background:var(--waste)"></i>Дольше такта</span>
          <span><i class="dash"></i>Такт ${secFmt(r.takt)}</span></div>
        ${r.a ? `<p class="sub">«После кайдзен» — цикл без потерь из найденных проблем анализа «${esc(r.a.title || "")}»; «Только полезная работа» — без всех потерь. Значения пересчитаны пропорционально указанному времени цикла.</p>` : ""}`
        : `<div class="muted">Укажите спрос и время цикла, чтобы сравнить с тактом.</div>`}
      <p class="sub" style="margin-top:10px">Формула: такт = (смена − перерывы − простои) × смены ÷ спрос = ${r.availSec.toLocaleString("ru-RU")} с ÷ ${r.demand || "—"} = <b>${r.takt ? secFmt(r.takt) : "—"}</b></p>
    </div>`;

  box.querySelectorAll("[data-tip]").forEach((el) => {
    el.addEventListener("mousemove", (ev) => showTip(el.dataset.tip, ev));
    el.addEventListener("mouseleave", hideTip);
  });
}

async function saveTakt() {
  const f = state.taktForm;
  const msg = $("taktMsg");
  if (!(Number(f.demand) > 0) || !(Number(f.shiftMin) > 0)) { msg.textContent = "Укажите длительность смены и спрос больше нуля."; return; }
  const now = new Date().toISOString();
  const data = {
    name: String(f.name || "").trim() || `Расчёт от ${new Date().toLocaleDateString("ru-RU")}`,
    shiftMin: Number(f.shiftMin) || 0, shifts: Number(f.shifts) || 1, breakMin: Number(f.breakMin) || 0,
    downtimeMin: Number(f.downtimeMin) || 0, demand: Number(f.demand) || 0, unit: String(f.unit || "").slice(0, 20),
    cycleSec: Number(f.cycleSec) || 0, analysisId: f.analysisId || "", note: String(f.note || "").slice(0, 300),
    updated_at: now,
  };
  try {
    if (state.taktEditId) {
      const old = state.takt.find((x) => x.id === state.taktEditId);
      data.created_at = old?.created_at || now;
      await setDoc(doc(db, "takt", state.taktEditId), own(data));
    } else {
      data.created_at = now;
      const ref = await addDoc(collection(db, "takt"), own(data));
      state.taktEditId = ref.id;
    }
    state.taktForm = { ...TAKT_DEFAULT, ...data };
    await loadTakt();
    state.taktMsg = "";
    renderTakt();
    const m = $("taktMsg"); m.textContent = "✓ Сохранено"; m.classList.add("ok");
  } catch (e) { msg.textContent = "Не удалось сохранить: " + (e.code || e.message); }
}

// ── Обзор ────────────────────────────────────────────────────
const ARROW = `<svg viewBox="0 0 24 24"><path d="M7 17L17 7M9 7h8v8"/></svg>`;
const CAT_SHORT = { motion: "Движения", transport: "Транспорт", inventory: "Запасы", waiting: "Ожидание", defects: "Брак", overprocessing: "Обработка", overproduction: "Избыток", skills: "Навыки", other: "Другое" };
const CAT_ICON = { motion: ["#2e9a62", "Д"], transport: ["#d9a21b", "Т"], inventory: ["#d9607f", "З"], waiting: ["#6f63d6", "О"] };

function gaugeSvg(valuePct) {
  // полукруг: полезная работа (зелёный) + потери (штриховка)
  const v = Math.max(0, Math.min(100, valuePct));
  return `<svg viewBox="0 0 220 125" role="img" aria-label="Полезная работа ${v}%">
    <defs><pattern id="hatch" width="7" height="7" patternUnits="userSpaceOnUse" patternTransform="rotate(45)">
      <rect width="7" height="7" fill="transparent"/><rect width="2.2" height="7" fill="var(--muted)" opacity=".55"/></pattern></defs>
    <path d="M20 110 A90 90 0 0 1 200 110" fill="none" stroke="url(#hatch)" stroke-width="30" stroke-linecap="round"/>
    ${v > 0 ? `<path d="M20 110 A90 90 0 0 1 200 110" fill="none" stroke="var(--g-800)" stroke-width="30" stroke-linecap="round"
      pathLength="100" stroke-dasharray="${v} 100"/>` : ""}
  </svg>`;
}

function renderOverview() {
  const v = $("view");
  const A = state.analyses;
  const allProblems = A.flatMap((a) => (a.problems?.items || []).map((p) => ({ ...p, analysis: a })))
    .sort((p, q) => (q.seconds || 0) - (p.seconds || 0));
  const totalSec = A.reduce((s, a) => s + (a.duration_sec || a.actions?.length || 0), 0);
  const valueSec = A.reduce((s, a) => s + typeSec(a, "value"), 0);
  const wasteSec = A.reduce((s, a) => s + typeSec(a, "waste"), 0);
  const plans = state.diagrams.filter((d) => d.plan?.items?.length);
  const routes = state.diagrams.filter((d) => d.points?.length);
  const latest = A[0];

  const byCat = {};
  for (const p of allProblems) byCat[p.category] = (byCat[p.category] || 0) + (p.seconds || 0);
  const cats = Object.entries(byCat).sort((a, b) => b[1] - a[1]);
  const maxCat = cats[0]?.[1] || 1;
  // всегда показываем основные виды потерь; не найденные — штриховкой
  const shown = [...new Set([...cats.map((c) => c[0]), "motion", "transport", "inventory", "waiting", "defects", "overprocessing", "overproduction"])].slice(0, Math.max(5, cats.length));

  v.innerHTML = `
    <div class="page-head">
      <div><h1>Обзор</h1><p>Разборы операций, потери и улучшения — в одном месте.</p></div>
      <div style="display:flex;gap:10px;flex-wrap:wrap">
        <button class="btn-primary" data-go="kaizen">＋ Кайдзен-предложения</button>
        <button class="btn-outline" data-go="analyses">Открыть анализ</button>
      </div>
    </div>

    <div class="grid grid-4" style="margin-bottom:16px">
      <div class="kpi hero"><button class="arrow" data-go="analyses" aria-label="Анализы">${ARROW}</button>
        <div class="label">Всего анализов</div><div class="num">${A.length}</div>
        <div class="foot"><b>${mmss(totalSec)}</b> снято видео</div></div>
      <div class="kpi"><button class="arrow" data-go="kaizen" aria-label="Проблемы">${ARROW}</button>
        <div class="label">Найдено проблем</div><div class="num">${allProblems.length}</div>
        <div class="foot"><b>${cats.length}</b> вида потерь</div></div>
      <div class="kpi"><button class="arrow" data-go="analyses" aria-label="Потери">${ARROW}</button>
        <div class="label">Потери</div><div class="num">${pct(wasteSec, totalSec)}<small>%</small></div>
        <div class="foot"><b>${mmss(wasteSec)}</b> из ${mmss(totalSec)}</div></div>
      <div class="kpi"><button class="arrow" data-go="diagrams" aria-label="Диаграммы">${ARROW}</button>
        <div class="label">Планировок</div><div class="num">${plans.length}</div>
        <div class="foot"><b>${routes.length}</b> с маршрутом</div></div>
    </div>

    <div class="grid grid-dash" style="margin-bottom:16px">
      <div class="box">
        <h3>Потери по видам <span class="sub">секунды</span></h3>
        <div class="capsules">${shown.map((c) => {
          const s = byCat[c] || 0;
          const h = s ? Math.max(28, (s / maxCat) * 100) : 34;
          return `<div class="capsule-col" data-tip="${esc(catLabel(c))}: ${s ? s + " с" : "не найдено"}">
            <div class="capsule ${s ? (s === maxCat ? "top" : "") : "empty"}" style="height:${h}%">${s === maxCat ? `<span class="flag">${s} с</span>` : ""}</div>
            <span class="cap-label">${esc(CAT_SHORT[c] || catLabel(c))}</span></div>`;
        }).join("")}</div>
      </div>

      <div class="box reminder">
        <h3>Последний разбор</h3>
        ${latest ? `
          <div class="big">${esc(latest.title || "Без названия")}</div>
          <div class="sub">Дата: ${fmtDate(latest.created_at)} · длительность ${mmss(latest.duration_sec || 0)}</div>
          <div style="margin-top:16px"><button class="btn-primary" data-open="${esc(latest.id)}">▶ Открыть разбор</button></div>`
          : `<div class="muted">Разборов пока нет.</div>`}
      </div>

      <div class="box">
        <h3>Планировки <button class="pill-btn" data-go="diagrams">Все</button></h3>
        <div class="rows">${state.diagrams.slice(0, 5).map((d, i) => `
          <div class="row-item" style="cursor:pointer" data-plan="${esc(d.id)}">
            <span class="ic" style="background:${["#1c6b45", "#2e9a62", "#d9a21b", "#d9607f", "#6f63d6"][i % 5]}">${(d.plan?.items?.length || d.points?.length || 0)}</span>
            <span class="txt"><div class="t">${esc(d.title || "Без названия")}</div>
            <div class="d">${(d.plan?.items || []).length} объектов · ${(d.points || []).length} точек</div></span>
          </div>`).join("")}</div>
      </div>
    </div>

    <div class="grid grid-dash-2">
      <div class="box">
        <h3>Главные проблемы <button class="pill-btn" data-go="kaizen">＋ Все</button></h3>
        <div class="rows">${allProblems.slice(0, 5).map((p) => {
          const [col, letter] = CAT_ICON[p.category] || ["#9aa09a", "•"];
          return `<div class="row-item">
            <span class="ic" style="background:${col}">${letter}</span>
            <span class="txt"><div class="t">${esc(p.title)}</div><div class="d">${esc(catLabel(p.category))} · ${esc(p.analysis.title || "")}</div></span>
            <span class="status ${CAT_ICON[p.category] ? esc(p.category) : "other"}">${p.seconds ?? "—"} с</span>
          </div>`;
        }).join("") || `<div class="muted">Проблем не найдено.</div>`}</div>
      </div>

      <div class="box">
        <h3>Полезная работа</h3>
        <div class="gauge">${gaugeSvg(pct(valueSec, totalSec))}
          <div class="center"><b>${pct(valueSec, totalSec)}%</b><span>времени цикла</span></div></div>
        <div class="legend">
          <span><i style="background:var(--g-800)"></i>Полезная работа</span>
          <span><i class="hatch"></i>Потери</span>
        </div>
      </div>

      <div class="dark-tile">
        <h3>Можно сократить</h3>
        <div class="clock">${mmss(allProblems.reduce((s, p) => s + (p.seconds || 0), 0))}</div>
        <div class="sub">потерь найдено в проблемах всех разборов</div>
        <div style="text-align:center;margin-top:14px"><button class="btn-primary" style="background:#fff;color:var(--g-900)" data-go="kaizen">Смотреть предложения</button></div>
      </div>
    </div>`;

  v.querySelectorAll("[data-go]").forEach((b) => b.onclick = () => setTab(b.dataset.go));
  v.querySelectorAll("[data-open]").forEach((b) => b.onclick = () => { state.selA = b.dataset.open; setTab("analyses"); });
  v.querySelectorAll("[data-plan]").forEach((b) => b.onclick = () => { state.selD = b.dataset.plan; setTab("diagrams"); });
  v.querySelectorAll("[data-tip]").forEach((el) => {
    el.addEventListener("mousemove", (ev) => showTip(el.dataset.tip, ev));
    el.addEventListener("mouseleave", hideTip);
  });
}
