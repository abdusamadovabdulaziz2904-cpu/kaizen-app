// Ручная разметка кадров: бесплатно, без ИИ.
// Приложение показывает каждый N-й кадр, человек отмечает действие и тип (полезная работа / потери).
import { collection, addDoc } from "https://www.gstatic.com/firebasejs/10.12.2/firebase-firestore.js";
import { own } from "./data.js";
import { t, locale } from "./i18n.js";

const CATEGORIES = {
  motion: t("Лишние движения"), transport: t("Транспортировка"), inventory: t("Запасы"), waiting: t("Ожидание"),
  defects: t("Брак"), overprocessing: t("Лишняя обработка"), overproduction: t("Перепроизводство"), skills: t("Неиспользованные навыки"), other: t("Другое"),
};
const VALUE = t("Полезная работа"), WASTE = t("Потери"), SUPPORT = t("Вспомогательная работа");
const typeName = (x) => (x === "value" ? VALUE : x === "support" ? SUPPORT : WASTE);
const typeKey = (x) => (["value", "support", "waste"].includes(x) ? x : "waste");
const typeColor = (x) => (x === "value" ? "var(--value)" : x === "support" ? "var(--support)" : "var(--waste)");
const defaultTitle = () => t("Разбор от {d}", { d: new Date().toLocaleDateString(locale) });
const DRAFT_PREFIX = "kaizen.manualDraft.";
// Firestore хранит не больше 1 МБ в одной записи. Размер считаем по JSON — он чуть больше,
// чем в базе, поэтому проверка с запасом.
const SAVE_LIMIT = 1_000_000;
// примерно 80 байт на размеченный кадр — после стольких кадров предупреждаем заранее
export const MAX_FRAMES_HINT = 10_000;
const sizeOf = (x) => new TextEncoder().encode(JSON.stringify(x)).length;
const mb = (b) => (b / 1048576).toFixed(2).replace(".", ",");
// время с сотыми: 1:05.33
const mmssPlain = (sec) => { const v = Math.round(Number(sec) || 0); return `${Math.floor(v / 60)}:${String(v % 60).padStart(2, "0")}`; };
// «1:05», «1:05.5», «65», «65,5» → секунды; непонятное → null
export const parseTime = (txt) => {
  const s = String(txt || "").trim().replace(",", ".");
  const mm = s.match(/^(\d{1,3}):([0-5]?\d(?:\.\d+)?)$/);
  if (mm) return Number(mm[1]) * 60 + Number(mm[2]);
  return /^\d+(\.\d+)?$/.test(s) ? Number(s) : null;
};
export const preciseTime = (sec) => {
  const cs = Math.floor(sec * 100 + 1e-6);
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
  const { esc } = ctx;
  const stepSec = job.step / job.fps;
  const key = `${job.file.name}|${job.file.size}|${job.step}|${job.fps}`;
  if (m.key !== key) {
    m.key = key;
    m.times = [];
    for (let x = 0; x <= job.duration - 0.001; x += stepSec) m.times.push(Math.round(x * 1000) / 1000);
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
    return [...counts.entries()].sort((a, b) => b[1] - a[1]).slice(0, 10).map(([k]) => { const [d, x] = k.split("\u0000"); return { d, t: x }; });
  };
  const SPACE = t("Пробел");

  box.innerHTML = `
    <div class="box labeler">
      <h3>${t("Разметка кадров")} <span class="sub" id="lbCount"></span></h3>
      <div class="frame-view"><canvas id="lbCanvas"></canvas><div class="frame-badge" id="lbBadge"></div></div>
      <svg class="lb-strip" id="lbStrip" viewBox="0 0 ${total} 10" preserveAspectRatio="none" aria-label="${t("Размеченные кадры")}"></svg>

      <div class="lb-nav">
        <button class="pill-btn" id="lbPrev" title="${t("Предыдущий кадр (←)")}">← ${t("Назад")}</button>
        <span class="sub" id="lbPos"></span>
        <button class="pill-btn" id="lbNextUnl" title="${t("К первому неразмеченному")}">${t("К неразмеченному")}</button>
      </div>

      <label class="field"><span>${t("Что делает сотрудник")}</span>
        <input id="lbDesc" list="lbList" maxlength="140" placeholder="${esc(t("Например: Нарезает морковь"))}" value="${esc(m.brush.d)}" autocomplete="off">
        <datalist id="lbList"></datalist></label>
      <div class="chips" id="lbChips"></div>

      <div class="type-switch">
        <button id="lbValue" class="${m.brush.t === "value" ? "on value" : ""}">${VALUE} <kbd>1</kbd></button>
        <button id="lbWaste" class="${m.brush.t === "waste" ? "on waste" : ""}">${WASTE} <kbd>2</kbd></button>
        <button id="lbSupport" class="${m.brush.t === "support" ? "on support" : ""}" title="${esc(t("Нужна для работы, но сам продукт не меняет: отмерить, подготовить, накрыть"))}">${SUPPORT} <kbd>3</kbd></button>
      </div>

      <div class="lb-actions">
        <button class="btn-primary" id="lbMark">${t("Отметить и дальше")} <kbd>${SPACE}</kbd></button>
        <button class="btn-outline" id="lbMarkSec">${t("Отметить 1 секунду")} <kbd>Shift+${SPACE}</kbd></button>
      </div>
      <p class="sub">${t("Подсказка: впишите действие, выберите тип и жмите <b>Пробел</b> на каждом кадре, пока действие продолжается. Когда действие сменилось — поменяйте текст или нажмите на подсказку выше. <b>←/→</b> — листать без отметки.")}</p>
      <div style="display:flex;gap:10px;flex-wrap:wrap;margin-top:6px">
        <button class="btn-primary" id="lbFinish">${t("Готово → итоги")}</button>
        <button class="pill-btn danger" id="lbReset">${t("Начать разметку заново")}</button>
      </div>
    </div>
    <div id="lbFinishBox"></div>`;

  const canvas = box.querySelector("#lbCanvas");
  const g = canvas.getContext("2d");
  const descEl = box.querySelector("#lbDesc");
  let seekToken = 0;

  const drawStrip = () => {
    box.querySelector("#lbStrip").innerHTML = m.labels.map((l, i) =>
      `<rect x="${i}" y="0" width="1.02" height="10" fill="${l ? typeColor(l.t) : "var(--line)"}"/>`).join("")
      + `<rect x="${m.cur}" y="0" width="${Math.max(1, total / 300)}" height="10" fill="var(--ink)"/>`;
  };
  const drawChips = () => {
    const list = used();
    box.querySelector("#lbChips").innerHTML = list.map((u, i) =>
      `<button class="chip ${typeKey(u.t)}" data-i="${i}" title="${typeName(u.t)}">${esc(u.d)}</button>`).join("");
    box.querySelector("#lbList").innerHTML = list.map((u) => `<option value="${esc(u.d)}">`).join("");
    box.querySelectorAll("#lbChips .chip").forEach((b) => b.onclick = () => { setBrush(list[+b.dataset.i]); });
  };
  const setBrush = (b) => {
    m.brush = { d: b.d ?? m.brush.d, t: b.t ?? m.brush.t };
    descEl.value = m.brush.d;
    box.querySelector("#lbValue").className = m.brush.t === "value" ? "on value" : "";
    box.querySelector("#lbWaste").className = m.brush.t === "waste" ? "on waste" : "";
    box.querySelector("#lbSupport").className = m.brush.t === "support" ? "on support" : "";
  };
  const show = async () => {
    const i = m.cur, tm = m.times[i], l = m.labels[i];
    box.querySelector("#lbPos").textContent = t("Кадр {i} из {n} · {t}", { i: i + 1, n: total, t: preciseTime(tm) });
    box.querySelector("#lbCount").textContent = t("размечено {a} из {n}", { a: labeled(), n: total });
    const badge = box.querySelector("#lbBadge");
    badge.className = "frame-badge " + (l ? typeKey(l.t) : "");
    badge.textContent = l ? `${typeName(l.t)}: ${l.d}` : t("Не размечен");
    drawStrip();
    const my = ++seekToken;
    await new Promise((res) => {
      const on = () => { vid.removeEventListener("seeked", on); res(); };
      vid.addEventListener("seeked", on);
      vid.currentTime = Math.min(tm, Math.max(0, vid.duration - 0.001));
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
  box.querySelector("#lbSupport").onclick = () => setBrush({ t: "support" });
  box.querySelector("#lbMark").onclick = () => mark(1);
  box.querySelector("#lbMarkSec").onclick = () => mark(Math.max(1, Math.round(1 / stepSec)));
  box.querySelector("#lbStrip").addEventListener("click", (e) => {
    const r = e.currentTarget.getBoundingClientRect();
    go(Math.floor(((e.clientX - r.left) / r.width) * total));
  });
  box.querySelector("#lbReset").onclick = (e) => {
    const b = e.currentTarget;
    if (b.dataset.confirm !== "1") { b.dataset.confirm = "1"; b.textContent = t("Точно стереть разметку?"); return; }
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
    else if (e.key === "3") setBrush({ t: "support" });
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
  const supportSec = m.labels.filter((l) => l?.t === "support").length * stepSec;
  const markedSec = valueSec + wasteSec + supportSec || 1;

  // сводка по действиям: сколько секунд заняло каждое
  const byAct = new Map();
  m.labels.forEach((l) => { if (l) { const k = l.d + "\u0000" + l.t; byAct.set(k, (byAct.get(k) || 0) + stepSec); } });
  const acts = [...byAct.entries()].sort((a, b) => b[1] - a[1]).slice(0, 12);

  // каждая потеря отдельно, по порядку: соседние кадры с одним и тем же действием — одна потеря
  const losses = [];
  m.labels.forEach((l, i) => {
    if (l?.t !== "waste") return;
    const last = losses[losses.length - 1];
    if (last && last.i === i - 1 && last.d === l.d) { last.end = m.times[i] + stepSec; last.i = i; }
    else losses.push({ d: l.d, start: m.times[i], end: m.times[i] + stepSec, i });
  });
  const tf = (s) => (stepSec < 1 ? preciseTime(s) : mmssPlain(s));
  const rng = (r) => `${tf(r.start)} – ${tf(r.end)}`;
  const sec1 = (s) => (Math.round(s * 10) / 10).toString().replace(".", ",");

  const buildDoc = (title) => {
    const now = new Date().toISOString();
    const actions = [];
    m.labels.forEach((l, i) => { if (l) actions.push({ s: m.times[i], d: l.d, t: l.t }); });
    return {
      title: title || defaultTitle(),
      created_at: now, updated_at: now, status: "ready", error: null,
      video_file: job.file.name.slice(0, 200),
      duration_sec: Math.round(job.duration * 10) / 10,
      frames_total: total, fps: job.fps, frame_step: job.step, step_sec: Math.round(stepSec * 10000) / 10000,
      model: "manual", source: "kaizen-web-manual",
      actions,
      problems: { foundAt: now, items: m.problems },
    };
  };
  const tooBig = (d) => { const b = sizeOf(d); return b > SAVE_LIMIT ? t("Разбор слишком большой для базы: {s} МБ при пределе 1 МБ. Увеличьте шаг кадров (разметка начнётся заново) или сократите описания действий.", { s: mb(b) }) : ""; };
  const sizeErr = done ? tooBig(buildDoc("")) : "";

  host.innerHTML = `
    <div class="box" style="margin-top:16px">
      <h3>${t("Итоги разметки")}</h3>
      ${done < total ? `<div class="verdict bad">${t("Размечено {a} из {n} кадров. Неразмеченные кадры в разбор не попадут.", { a: done, n: total })}</div>` : `<div class="verdict ok">✓ ${t("Все {n} кадров размечены.", { n: total })}</div>`}
      <div class="stats" style="margin-top:12px">
        <div class="stat"><div class="label">${VALUE}</div><div class="num">${Math.round((valueSec / markedSec) * 100)}% <small>${mmss(valueSec)}</small></div></div>
        <div class="stat"><div class="label">${WASTE}</div><div class="num">${Math.round((wasteSec / markedSec) * 100)}% <small>${mmss(wasteSec)}</small></div></div>
        ${supportSec ? `<div class="stat"><div class="label">${SUPPORT}</div><div class="num">${Math.round((supportSec / markedSec) * 100)}% <small>${mmss(supportSec)}</small></div></div>` : ""}
      </div>
      <table><thead><tr><th>${t("Действие")}</th><th>${t("Тип")}</th><th class="num">${t("Время")}</th></tr></thead><tbody>
        ${acts.map(([k, s]) => { const [d, x] = k.split("\u0000"); return `<tr><td>${esc(d)}</td><td><span class="pill"><i style="background:${typeColor(x)}"></i>${typeName(x)}</span></td><td class="num">${(Math.round(s * 10) / 10).toString().replace(".", ",")} ${t("с")}</td></tr>`; }).join("")}
      </tbody></table>

      <h3 style="margin-top:18px">${t("Все потери по порядку")} (${losses.length})</h3>
      ${losses.length ? `<div class="scroll"><table class="loss-list">
        <thead><tr><th>${t("Когда")}</th><th>${t("Что происходило")}</th><th class="num">${t("Длится, с")}</th><th></th></tr></thead>
        <tbody>${losses.map((s, i) => `<tr><td class="when">${rng(s)}</td><td>${esc(s.d)}</td><td class="num">${sec1(s.end - s.start)}</td>
          <td><button class="pill-btn" data-lp="${i}">＋ ${t("В проблемы")}</button></td></tr>`).join("")}</tbody></table></div>`
        : `<div class="muted">${t("Потерь в разметке нет.")}</div>`}

      <h3 style="margin-top:18px">${t("Проблемы и предложения")} <span class="sub">${t("необязательно")}</span></h3>
      <div id="pbList">${m.problems.map((p, i) => `
        <div class="problem"><div class="head"><strong>${esc(p.title)}</strong><span class="sec-lost">${p.seconds} ${t("с")}</span></div>
          <span class="pill">${esc(CATEGORIES[p.category] || p.category)}${(p.ranges || []).length ? " · " + p.ranges.map(rng).join(", ") : ""}</span><p>${esc(p.note)}</p>
          <button class="pill-btn danger" data-del="${i}">${t("Убрать")}</button></div>`).join("") || `<div class="muted" style="margin-bottom:10px">${t("Пока нет. Добавьте, что заметили, — или оставьте пустым и попросите Claude в чате найти проблемы по готовому хронометражу.")}</div>`}
      </div>
      <div class="pb-form">
        <label class="field"><span>${t("Проблема")}</span><input id="pbTitle" maxlength="200" placeholder="${esc(t("Например: Ящики с овощами далеко от весов"))}"></label>
        <div class="field-row">
          <label class="field"><span>${t("Вид потерь")}</span><select id="pbCat">${Object.entries(CATEGORIES).map(([k, v]) => `<option value="${k}">${v}</option>`).join("")}</select></label>
          <label class="field"><span>${t("Теряется, сек")}</span><input id="pbSec" type="number" min="0" step="1" value="0"></label>
        </div>
        <div class="field-row">
          <label class="field"><span>${t("С какой секунды")}</span><input id="pbFrom" maxlength="12" placeholder="0:20" inputmode="decimal"></label>
          <label class="field"><span>${t("По какую секунду")}</span><input id="pbTo" maxlength="12" placeholder="0:22" inputmode="decimal"></label>
        </div>
        <p class="error" id="pbErr"></p>
        <label class="field"><span>${t("Что предлагаем")}</span><input id="pbNote" maxlength="600" placeholder="${esc(t("Например: Поставить ящики на стеллаж рядом с весами"))}"></label>
        <button class="btn-outline" id="pbAdd">＋ ${t("Добавить проблему")}</button>
      </div>

      <h3 style="margin-top:18px">${t("Сохранение")}</h3>
      <label class="field"><span>${t("Название разбора")}</span><input id="resTitle" maxlength="120" value="${esc(defaultTitle())}"></label>
      ${sizeErr ? `<div class="verdict bad" style="margin-bottom:10px">⚠ ${esc(sizeErr)}</div>` : ""}
      <button class="btn-primary" id="saveManual" ${done && !sizeErr ? "" : "disabled"}>${t("Сохранить в базу")}</button>
      <p class="error" id="saveMsg"></p>
    </div>`;

  host.querySelectorAll("[data-del]").forEach((b) => b.onclick = () => { m.problems.splice(+b.dataset.del, 1); saveDraft(); renderFinish(ctx, job, box); });
  // «＋ В проблемы» у потери: подставить её время и описание в форму
  host.querySelectorAll("[data-lp]").forEach((b) => b.onclick = () => {
    const s = losses[+b.dataset.lp];
    host.querySelector("#pbFrom").value = tf(s.start);
    host.querySelector("#pbTo").value = tf(s.end);
    host.querySelector("#pbSec").value = Math.max(1, Math.round(s.end - s.start));
    const ti = host.querySelector("#pbTitle");
    if (!ti.value.trim()) ti.value = s.d;
    ti.scrollIntoView({ behavior: "smooth", block: "center" }); ti.focus({ preventScroll: true });
  });
  host.querySelector("#pbAdd").onclick = () => {
    const err = host.querySelector("#pbErr");
    const title = host.querySelector("#pbTitle").value.trim();
    if (!title) { host.querySelector("#pbTitle").focus(); return; }
    const fromTxt = host.querySelector("#pbFrom").value.trim(), toTxt = host.querySelector("#pbTo").value.trim();
    const from = parseTime(fromTxt), to = toTxt ? parseTime(toTxt) : from + stepSec;
    let ranges = [];
    if (fromTxt) {
      if (from == null || to == null || to <= from) { err.textContent = t("Время укажите так: 0:20 или 1:05.5. «По» должно быть позже «с»."); return; }
      ranges = [{ start: Math.round(from * 100) / 100, end: Math.round(to * 100) / 100 }];
    }
    const typed = Math.max(0, Math.round(Number(host.querySelector("#pbSec").value) || 0));
    m.problems.push({
      id: crypto.randomUUID(), title: title.slice(0, 200), category: host.querySelector("#pbCat").value,
      seconds: typed || (ranges.length ? Math.max(1, Math.round(ranges[0].end - ranges[0].start)) : 0),
      note: host.querySelector("#pbNote").value.trim().slice(0, 600), ranges,
    });
    saveDraft(); renderFinish(ctx, job, box);
  };
  host.querySelector("#saveManual").onclick = async (e) => {
    const btn = e.currentTarget;
    const doc = buildDoc(host.querySelector("#resTitle").value.trim());
    const big = tooBig(doc);
    if (big) { host.querySelector("#saveMsg").textContent = big; return; }
    btn.disabled = true; btn.textContent = t("Сохраняю…");
    try {
      const ref = await addDoc(collection(db, "analyses"), own(doc));
      clearDraft(); m.key = "";
      onSaved(ref.id);
    } catch (err) {
      btn.disabled = false; btn.textContent = t("Сохранить в базу");
      host.querySelector("#saveMsg").textContent = t("Не удалось сохранить:") + " " + (err.code || err.message);
    }
  };
}
