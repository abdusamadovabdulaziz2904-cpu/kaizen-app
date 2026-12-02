// Ручная разметка кадров: бесплатно, без ИИ.
// Приложение показывает каждый N-й кадр, человек отмечает действие и тип (полезная работа / потери).
import { collection, addDoc } from "https://www.gstatic.com/firebasejs/10.12.2/firebase-firestore.js";
import { own } from "./data.js";

const CATEGORIES = {
  motion: "Лишние движения", transport: "Транспортировка", inventory: "Запасы", waiting: "Ожидание",
  defects: "Брак", overprocessing: "Лишняя обработка", overproduction: "Перепроизводство", skills: "Неиспользованные навыки", other: "Другое",
};
const DRAFT_PREFIX = "kaizen.manualDraft.";
// время с сотыми: 1:05.33
export const preciseTime = (t) => {
  const cs = Math.floor(t * 100 + 1e-6);
  const s = Math.floor(cs / 100);
  return `${Math.floor(s / 60)}:${String(s % 60).padStart(2, "0")}.${String(cs % 100).padStart(2, "0")}`;
};

const m = {
  key: "",          // ключ черновика (имя+размер файла+шаг)
  times: [],        // время каждого кадра, с
  labels: [],       // {d, t} или null
  cur: 0,
  brush: { d: "", t: "waste" },
  problems: [],
  showFinish: false,
  saving: false,
};

const loadDraft = (k) => { try { return JSON.parse(localStorage.getItem(DRAFT_PREFIX + k) || "null"); } catch { return null; } };
const saveDraft = () => {
  try { localStorage.setItem(DRAFT_PREFIX + m.key, JSON.stringify({ labels: m.labels, cur: m.cur, brush: m.brush, problems: m.problems })); } catch { /* нет места или приватный режим */ }
};
const clearDraft = () => { try { localStorage.removeItem(DRAFT_PREFIX + m.key); } catch { /* ничего */ } };

export function mountManual(ctx, job, vid, box) {
  const { esc, mmss } = ctx;
  const stepSec = job.step / job.fps;
  const key = `${job.file.name}|${job.file.size}|${job.step}|${job.fps}`;
  if (m.key !== key) {
    m.key = key;
    m.times = [];
    for (let t = 0; t <= job.duration - 0.001; t += stepSec) m.times.push(Math.round(t * 1000) / 1000);
    const d = loadDraft(key);
    m.labels = d?.labels?.length === m.times.length ? d.labels : new Array(m.times.length).fill(null);
    m.cur = Math.min(d?.cur || 0, m.times.length - 1);
    m.brush = d?.brush || { d: "", t: "waste" };
    m.problems = d?.problems || [];
    m.showFinish = false;
  }
  const total = m.times.length;
  const labeled = () => m.labels.filter(Boolean).length;
  const used = () => {
    const counts = new Map();
    for (const l of m.labels) if (l) counts.set(l.d + "\u0000" + l.t, (counts.get(l.d + "\u0000" + l.t) || 0) + 1);
    return [...counts.entries()].sort((a, b) => b[1] - a[1]).slice(0, 10).map(([k]) => { const [d, t] = k.split("\u0000"); return { d, t }; });
  };

  box.innerHTML = `
    <div class="box labeler">
      <h3>Разметка кадров <span class="sub" id="lbCount"></span></h3>
      <div class="frame-view"><canvas id="lbCanvas"></canvas><div class="frame-badge" id="lbBadge"></div></div>
      <svg class="lb-strip" id="lbStrip" viewBox="0 0 ${total} 10" preserveAspectRatio="none" aria-label="Размеченные кадры"></svg>

      <div class="lb-nav">
        <button class="pill-btn" id="lbPrev" title="Предыдущий кадр (←)">← Назад</button>
        <span class="sub" id="lbPos"></span>
        <button class="pill-btn" id="lbNextUnl" title="К первому неразмеченному">К неразмеченному</button>
      </div>

      <label class="field"><span>Что делает сотрудник</span>
        <input id="lbDesc" list="lbList" maxlength="140" placeholder="Например: Нарезает морковь" value="${esc(m.brush.d)}" autocomplete="off">
        <datalist id="lbList"></datalist></label>
      <div class="chips" id="lbChips"></div>

      <div class="type-switch">
        <button id="lbValue" class="${m.brush.t === "value" ? "on value" : ""}">Полезная работа <kbd>1</kbd></button>
        <button id="lbWaste" class="${m.brush.t === "waste" ? "on waste" : ""}">Потери <kbd>2</kbd></button>
      </div>

      <div class="lb-actions">
        <button class="btn-primary" id="lbMark">Отметить и дальше <kbd>Пробел</kbd></button>
        <button class="btn-outline" id="lbMarkSec">Отметить 1 секунду <kbd>Shift+Пробел</kbd></button>
      </div>
      <p class="sub">Подсказка: впишите действие, выберите тип и жмите <b>Пробел</b> на каждом кадре, пока действие продолжается. Когда действие сменилось — поменяйте текст или нажмите на подсказку выше. <b>←/→</b> — листать без отметки.</p>
      <div style="display:flex;gap:10px;flex-wrap:wrap;margin-top:6px">
        <button class="btn-primary" id="lbFinish">Готово → итоги</button>
        <button class="pill-btn danger" id="lbReset">Начать разметку заново</button>
      </div>
    </div>
    <div id="lbFinishBox"></div>`;

  const canvas = box.querySelector("#lbCanvas");
  const g = canvas.getContext("2d");
  const descEl = box.querySelector("#lbDesc");
  let seekToken = 0;

  const drawStrip = () => {
    box.querySelector("#lbStrip").innerHTML = m.labels.map((l, i) =>
      `<rect x="${i}" y="0" width="1.02" height="10" fill="${l ? (l.t === "value" ? "var(--value)" : "var(--waste)") : "var(--line)"}"/>`).join("")
      + `<rect x="${m.cur}" y="0" width="${Math.max(1, total / 300)}" height="10" fill="var(--ink)"/>`;
  };
  const drawChips = () => {
    const list = used();
    box.querySelector("#lbChips").innerHTML = list.map((u, i) =>
      `<button class="chip ${u.t}" data-i="${i}" title="${u.t === "value" ? "Полезная работа" : "Потери"}">${esc(u.d)}</button>`).join("");
    box.querySelector("#lbList").innerHTML = list.map((u) => `<option value="${esc(u.d)}">`).join("");
    box.querySelectorAll("#lbChips .chip").forEach((b) => b.onclick = () => { setBrush(list[+b.dataset.i]); });
  };
  const setBrush = (b) => {
    m.brush = { d: b.d ?? m.brush.d, t: b.t ?? m.brush.t };
    descEl.value = m.brush.d;
    box.querySelector("#lbValue").className = m.brush.t === "value" ? "on value" : "";
    box.querySelector("#lbWaste").className = m.brush.t === "waste" ? "on waste" : "";
  };
  const show = async () => {
    const i = m.cur, t = m.times[i], l = m.labels[i];
    box.querySelector("#lbPos").textContent = `Кадр ${i + 1} из ${total} · ${preciseTime(t)}`;
    box.querySelector("#lbCount").textContent = `размечено ${labeled()} из ${total}`;
    const badge = box.querySelector("#lbBadge");
    badge.className = "frame-badge " + (l ? l.t : "");
    badge.textContent = l ? `${l.t === "value" ? "Полезная работа" : "Потери"}: ${l.d}` : "Не размечен";
    drawStrip();
    const my = ++seekToken;
    await new Promise((res) => {
      const on = () => { vid.removeEventListener("seeked", on); res(); };
      vid.addEventListener("seeked", on);
      vid.currentTime = Math.min(t, Math.max(0, vid.duration - 0.001));
    });
    if (my !== seekToken) return; // пользователь уже ушёл дальше
    const w = canvas.clientWidth || 640;
    canvas.width = w * (window.devicePixelRatio || 1);
    canvas.height = Math.round(canvas.width * (vid.videoHeight / vid.videoWidth || 9 / 16));
    g.drawImage(vid, 0, 0, canvas.width, canvas.height);
  };
  const go = (i) => { m.cur = Math.max(0, Math.min(total - 1, i)); saveDraft(); show(); };
  const mark = (n = 1) => {
    m.brush.d = descEl.value.trim();
    if (!m.brush.d) { descEl.focus(); descEl.classList.add("need"); return; }
    descEl.classList.remove("need");
    for (let k = 0; k < n && m.cur + k < total; k++) m.labels[m.cur + k] = { d: m.brush.d.slice(0, 140), t: m.brush.t };
    const next = Math.min(total - 1, m.cur + n);
    drawChips();
    if (next === m.cur) { saveDraft(); show(); return; }
    go(next);
  };

  box.querySelector("#lbPrev").onclick = () => go(m.cur - 1);
  box.querySelector("#lbNextUnl").onclick = () => { const i = m.labels.findIndex((l) => !l); if (i >= 0) go(i); };
  box.querySelector("#lbValue").onclick = () => setBrush({ t: "value" });
  box.querySelector("#lbWaste").onclick = () => setBrush({ t: "waste" });
  box.querySelector("#lbMark").onclick = () => mark(1);
  box.querySelector("#lbMarkSec").onclick = () => mark(Math.max(1, Math.round(1 / stepSec)));
  box.querySelector("#lbStrip").addEventListener("click", (e) => {
    const r = e.currentTarget.getBoundingClientRect();
    go(Math.floor(((e.clientX - r.left) / r.width) * total));
  });
  box.querySelector("#lbReset").onclick = (e) => {
    const b = e.currentTarget;
    if (b.dataset.confirm !== "1") { b.dataset.confirm = "1"; b.textContent = "Точно стереть разметку?"; return; }
    m.labels = new Array(total).fill(null); m.cur = 0; m.problems = []; clearDraft(); mountManual(ctx, job, vid, box);
  };
  box.querySelector("#lbFinish").onclick = () => { m.showFinish = true; renderFinish(ctx, job, box); box.querySelector("#lbFinishBox").scrollIntoView({ behavior: "smooth" }); };
  descEl.addEventListener("input", () => { m.brush.d = descEl.value; descEl.classList.remove("need"); });
  descEl.addEventListener("keydown", (e) => { if (e.key === "Enter") { e.preventDefault(); mark(1); descEl.blur(); } });

  // Горячие клавиши (когда курсор не в поле ввода)
  if (window.__kaizenKeys) document.removeEventListener("keydown", window.__kaizenKeys);
  window.__kaizenKeys = (e) => {
    if (!document.body.contains(box.querySelector?.("#lbCanvas") || null)) return;
    const tag = (e.target.tagName || "").toLowerCase();
    if (tag === "input" || tag === "textarea" || tag === "select") return;
    if (e.code === "Space") { e.preventDefault(); mark(e.shiftKey ? Math.max(1, Math.round(1 / stepSec)) : 1); }
    else if (e.key === "ArrowRight") { e.preventDefault(); go(m.cur + (e.shiftKey ? Math.round(1 / stepSec) : 1)); }
    else if (e.key === "ArrowLeft") { e.preventDefault(); go(m.cur - (e.shiftKey ? Math.round(1 / stepSec) : 1)); }
    else if (e.key === "1") setBrush({ t: "value" });
    else if (e.key === "2") setBrush({ t: "waste" });
  };
  document.addEventListener("keydown", window.__kaizenKeys);

  drawChips();
  show();
  if (m.showFinish) renderFinish(ctx, job, box);
}

function renderFinish(ctx, job, box) {
  const { esc, mmss, db, onSaved } = ctx;
  const host = box.querySelector("#lbFinishBox");
  const stepSec = job.step / job.fps;
  const total = m.times.length;
  const done = m.labels.filter(Boolean).length;
  const valueSec = m.labels.filter((l) => l?.t === "value").length * stepSec;
  const wasteSec = m.labels.filter((l) => l?.t === "waste").length * stepSec;

  // сводка по действиям: сколько секунд заняло каждое
  const byAct = new Map();
  m.labels.forEach((l) => { if (l) { const k = l.d + "\u0000" + l.t; byAct.set(k, (byAct.get(k) || 0) + stepSec); } });
  const acts = [...byAct.entries()].sort((a, b) => b[1] - a[1]).slice(0, 12);

  host.innerHTML = `
    <div class="box" style="margin-top:16px">
      <h3>Итоги разметки</h3>
      ${done < total ? `<div class="verdict bad">Размечено ${done} из ${total} кадров. Неразмеченные кадры в разбор не попадут.</div>` : `<div class="verdict ok">✓ Все ${total} кадров размечены.</div>`}
      <div class="stats" style="margin-top:12px">
        <div class="stat"><div class="label">Полезная работа</div><div class="num">${Math.round((valueSec / (valueSec + wasteSec || 1)) * 100)}% <small>${mmss(valueSec)}</small></div></div>
        <div class="stat"><div class="label">Потери</div><div class="num">${Math.round((wasteSec / (valueSec + wasteSec || 1)) * 100)}% <small>${mmss(wasteSec)}</small></div></div>
      </div>
      <table><thead><tr><th>Действие</th><th>Тип</th><th class="num">Время</th></tr></thead><tbody>
        ${acts.map(([k, s]) => { const [d, t] = k.split("\u0000"); return `<tr><td>${esc(d)}</td><td><span class="pill"><i style="background:${t === "value" ? "var(--value)" : "var(--waste)"}"></i>${t === "value" ? "Полезная работа" : "Потери"}</span></td><td class="num">${(Math.round(s * 10) / 10).toString().replace(".", ",")} с</td></tr>`; }).join("")}
      </tbody></table>

      <h3 style="margin-top:18px">Проблемы и предложения <span class="sub">необязательно</span></h3>
      <div id="pbList">${m.problems.map((p, i) => `
        <div class="problem"><div class="head"><strong>${esc(p.title)}</strong><span class="sec-lost">${p.seconds} с</span></div>
          <span class="pill">${esc(CATEGORIES[p.category] || p.category)}</span><p>${esc(p.note)}</p>
          <button class="pill-btn danger" data-del="${i}">Убрать</button></div>`).join("") || `<div class="muted" style="margin-bottom:10px">Пока нет. Добавьте, что заметили, — или оставьте пустым и попросите Claude в чате найти проблемы по готовому хронометражу.</div>`}
      </div>
      <div class="pb-form">
        <label class="field"><span>Проблема</span><input id="pbTitle" maxlength="200" placeholder="Например: Ящики с овощами далеко от весов"></label>
        <div class="field-row">
          <label class="field"><span>Вид потерь</span><select id="pbCat">${Object.entries(CATEGORIES).map(([k, v]) => `<option value="${k}">${v}</option>`).join("")}</select></label>
          <label class="field"><span>Теряется, сек</span><input id="pbSec" type="number" min="0" step="1" value="0"></label>
        </div>
        <label class="field"><span>Что предлагаем</span><input id="pbNote" maxlength="600" placeholder="Например: Поставить ящики на стеллаж рядом с весами"></label>
        <button class="btn-outline" id="pbAdd">＋ Добавить проблему</button>
      </div>

      <h3 style="margin-top:18px">Сохранение</h3>
      <label class="field"><span>Название разбора</span><input id="resTitle" maxlength="120" value="${esc(`Разбор от ${new Date().toLocaleDateString("ru-RU")}`)}"></label>
      <button class="btn-primary" id="saveManual" ${done ? "" : "disabled"}>Сохранить в базу</button>
      <p class="error" id="saveMsg"></p>
    </div>`;

  host.querySelectorAll("[data-del]").forEach((b) => b.onclick = () => { m.problems.splice(+b.dataset.del, 1); saveDraft(); renderFinish(ctx, job, box); });
  host.querySelector("#pbAdd").onclick = () => {
    const title = host.querySelector("#pbTitle").value.trim();
    if (!title) { host.querySelector("#pbTitle").focus(); return; }
    m.problems.push({
      id: crypto.randomUUID(), title: title.slice(0, 200), category: host.querySelector("#pbCat").value,
      seconds: Math.max(0, Math.round(Number(host.querySelector("#pbSec").value) || 0)),
      note: host.querySelector("#pbNote").value.trim().slice(0, 600), ranges: [],
    });
    saveDraft(); renderFinish(ctx, job, box);
  };
  host.querySelector("#saveManual").onclick = async (e) => {
    const btn = e.currentTarget; btn.disabled = true; btn.textContent = "Сохраняю…";
    const now = new Date().toISOString();
    const actions = [];
    m.labels.forEach((l, i) => { if (l) actions.push({ s: m.times[i], d: l.d, t: l.t }); });
    const doc = {
      title: host.querySelector("#resTitle").value.trim() || `Разбор от ${new Date().toLocaleDateString("ru-RU")}`,
      created_at: now, updated_at: now, status: "ready", error: null,
      video_file: job.file.name.slice(0, 200),
      duration_sec: Math.round(job.duration * 10) / 10,
      frames_total: total, fps: job.fps, frame_step: job.step, step_sec: Math.round(stepSec * 10000) / 10000,
      model: "manual", source: "kaizen-web-manual",
      actions,
      problems: { foundAt: now, items: m.problems },
    };
    try {
      const ref = await addDoc(collection(db, "analyses"), own(doc));
      clearDraft(); m.key = "";
      onSaved(ref.id);
    } catch (err) {
      btn.disabled = false; btn.textContent = "Сохранить в базу";
      host.querySelector("#saveMsg").textContent = "Не удалось сохранить: " + (err.code || err.message);
    }
  };
}
