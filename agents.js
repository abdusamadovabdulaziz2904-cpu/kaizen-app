// «Офис агентов»: кто в команде, в каком состоянии и что сделал.
// Журнал берётся из разборов: поле agent_log (новые записи) или выводится из того, как разбор был сделан (старые).
import { t } from "./i18n.js";

// Команда. status: work — работает, test — проверяется, plan — в плане.
const TEAM = [
  { id: "orchestrator", icon: "◎", name: () => t("Оркестратор"), role: () => t("Раздаёт задачи агентам по шагам и проверяет их ответы"),
    engine: () => t("код программы"), status: "plan" },
  { id: "motion", icon: "◉", name: () => t("Модуль движений"), role: () => t("Смотрит каждый кадр и делит видео на отрезки по движению"),
    engine: () => "MediaPipe", status: "test",
    note: () => t("Проверка 08.12.2026: 26–30 кадров в секунду. На камере наблюдения человек найден только на 3–13 % кадров — нужна съёмка ближе.") },
  { id: "describer", icon: "✎", name: () => t("Описатель действий"), role: () => t("Подписывает, что делает сотрудник в каждом отрезке"),
    engine: () => "Gemini Flash", status: "plan", stand: () => t("Пока вместо него: Claude в чате или разметка вручную") },
  { id: "takt", icon: "⏱", name: () => t("Расчёт такта"), role: () => t("Считает время такта по формуле"),
    engine: () => t("код программы"), status: "work", note: () => t("Работает на странице «Время такта»") },
  { id: "stages", icon: "▤", name: () => t("Сборщик этапов"), role: () => t("Складывает действия в этапы и считает время"),
    engine: () => t("код программы"), status: "plan" },
  { id: "charts", icon: "▥", name: () => t("Диаграммы"), role: () => t("Рисует хронометраж, загрузку и линию такта"),
    engine: () => t("код программы"), status: "work" },
  { id: "advisor", icon: "★", name: () => t("Советник по процессу"), role: () => t("Находит проблемы и предлагает, что изменить"),
    engine: () => "Gemini Flash", status: "plan", stand: () => t("Пока вместо него: Claude в чате") },
  { id: "draftsman", icon: "▦", name: () => t("Чертёжник"), role: () => t("Строит план помещения по фото или образцу"),
    engine: () => "Gemini Flash", status: "plan" },
];
const STATUS = {
  work: { label: () => t("работает"), cls: "ok" },
  test: { label: () => t("проверяется"), cls: "mid" },
  plan: { label: () => t("в плане"), cls: "off" },
};
const PIPELINE = ["motion", "describer", "takt", "stages", "charts", "advisor"];
const AGENT_IDS = new Set(TEAM.map((a) => a.id));

// Записи журнала по одному разбору
const okDate = (x) => (typeof x === "string" && !Number.isNaN(Date.parse(x)) ? x : "");
function runsOf(a) {
  const acts = Array.isArray(a.actions) ? a.actions.filter(Boolean) : [];
  const base = { analysisId: a.id, analysisTitle: a.title || "", at: okDate(a.created_at) };
  if (Array.isArray(a.agent_log) && a.agent_log.length) {
    return a.agent_log.filter((r) => AGENT_IDS.has(r?.agent)).map((r) => ({
      ...base, agent: r.agent, engine: String(r.engine || ""), task: String(r.task || ""),
      status: r.status === "failed" ? "failed" : r.status === "need_info" ? "need_info" : "done",
      at: okDate(r.at) || base.at, sec: Number(r.sec) || 0, summary: String(r.summary || ""),
    }));
  }
  const n = acts.length, p = Array.isArray(a.problems?.items) ? a.problems.items.length : 0;
  if (a.source === "kaizen-claude-chat") {
    const share = (x) => (n ? Math.round((acts.filter((y) => y.t === x).length / n) * 100) : 0);
    const segs = acts.reduce((k, y, i, arr) => k + (i === 0 || arr[i - 1].d !== y.d || arr[i - 1].t !== y.t ? 1 : 0), 0);
    const chat = t("Claude в чате");
    return [
      { ...base, agent: "describer", engine: chat, task: t("Подписать действия по секундам"), status: "done", sec: 0,
        summary: t("действий: {s} · полезная {v} %, вспомогательная {h} %, потери {w} %", { s: segs, v: share("value"), h: share("support"), w: share("waste") }) },
      { ...base, agent: "advisor", engine: chat, task: t("Найти проблемы"), status: "done", sec: 0, summary: t("проблем: {n}", { n: p }) },
      { ...base, agent: "charts", engine: t("код программы"), task: t("Построить хронометраж"), status: "done", sec: 0, summary: t("секунд на шкале: {n}", { n }) },
    ];
  }
  if (a.source === "kaizen-web") return [
    { ...base, agent: "describer", engine: "Claude API", task: t("Подписать кадры"), status: a.status === "error" ? "failed" : "done", sec: 0, summary: t("кадров: {n}", { n }) },
    { ...base, agent: "advisor", engine: "Claude API", task: t("Найти проблемы"), status: a.status === "error" ? "failed" : "done", sec: 0, summary: t("проблем: {n}", { n: p }) },
  ];
  if (a.source === "kaizen-web-manual") return [
    { ...base, agent: "describer", engine: t("человек вручную"), task: t("Разметить кадры"), status: "done", sec: 0, summary: t("кадров: {n}", { n }) },
  ];
  return [];
}

export function renderAgents({ view, esc, analyses, fmtDate, onOpen }) {
  const runs = analyses.flatMap(runsOf).sort((x, y) => String(y.at).localeCompare(String(x.at)));
  let filter = "";
  const byAgent = new Map();
  runs.forEach((r) => {
    const s = byAgent.get(r.agent) || { n: 0, last: "" };
    s.n++; if (!s.last || String(r.at) > s.last) s.last = String(r.at);
    byAgent.set(r.agent, s);
  });
  const nameOf = (id) => TEAM.find((a) => a.id === id)?.name() || id;
  const working = TEAM.filter((a) => a.status === "work").length;
  // доля потерь по всем разборам — для экрана на стене
  let allSec = 0, wasteSec = 0;
  analyses.forEach((a) => {
    const acts = Array.isArray(a.actions) ? a.actions.filter(Boolean) : [], st = Math.max(0, Number(a.step_sec)) || 1;
    allSec += acts.length * st; wasteSec += acts.filter((y) => y.t === "waste").length * st;
  });

  view.innerHTML = `
    <h2>${t("Офис агентов")}</h2>
    <p class="sub">${t("Кто из агентов что делает и как поработал. Каждый агент отвечает за свой шаг разбора.")}</p>
    <div class="o3d-wrap" id="o3dWrap">
      <div class="o3d" id="o3d"></div>
      <div class="o3d-title"><b>${t("Офис агентов")}</b><span>${t("агентов: {n} · работают: {w}", { n: TEAM.length, w: working })}</span></div>
      <div class="o3d-btns"><button type="button" id="o3dRot">${t("Обход")}</button><button type="button" id="o3dReset">${t("Сбросить вид")}</button></div>
      <div class="o3d-info" id="o3dInfo" hidden></div>
      <div class="o3d-hint">${t("Нажмите на робота — увидите, что он делает. Мышью можно вращать, колёсиком — приближать.")}</div>
      <div class="o3d-load" id="o3dLoad">${t("Загружаю 3D-офис…")}</div>
    </div>
    <div id="agBody"></div>`;
  const body = view.querySelector("#agBody");
  let office = null;

  const showInfo = (id) => {
    const box = view.querySelector("#o3dInfo"), a = TEAM.find((x) => x.id === id);
    if (!box) return;
    if (!a) { box.hidden = true; return; }
    const s = byAgent.get(a.id), st = STATUS[a.status];
    box.innerHTML = `
      <button type="button" class="o3d-x" aria-label="${t("Закрыть")}">×</button>
      <div class="ag-head"><span class="ag-ico ${st.cls}">${a.icon}</span>
        <span><b>${esc(a.name())}</b><small>${esc(a.engine())}</small></span>
        <span class="ag-pill ${st.cls}">${esc(st.label())}</span></div>
      <div class="ag-role">${esc(a.role())}</div>
      ${a.stand ? `<div class="ag-note">${esc(a.stand())}</div>` : ""}
      ${a.note ? `<div class="ag-note">${esc(a.note())}</div>` : ""}
      <div class="ag-foot">${s ? t("Выполнено задач: {n} · последняя {d}", { n: s.n, d: fmtDate(s.last) }) : t("Задач пока не было")}</div>`;
    box.hidden = false;
    box.querySelector(".o3d-x").onclick = () => { box.hidden = true; office?.select(""); filter = ""; draw(); };
  };
  const choose = (id) => { filter = id; office?.select(id); showInfo(id); draw(); };

  const draw = () => {
    const shown = filter ? runs.filter((r) => r.agent === filter) : runs;
    body.innerHTML = `
      <div class="stats">
        <div class="stat"><div class="label">${t("Агентов в команде")}</div><div class="num">${TEAM.length}</div></div>
        <div class="stat"><div class="label">${t("Работают")}</div><div class="num">${working}</div></div>
        <div class="stat"><div class="label">${t("Записей в журнале")}</div><div class="num">${runs.length}</div></div>
      </div>

      <div class="card">
        <h3>${t("Порядок работы")}</h3>
        <div class="ag-flow">${PIPELINE.map((id, i) => {
          const a = TEAM.find((x) => x.id === id);
          return `${i ? '<span class="ag-arrow">→</span>' : ""}<span class="ag-step ${STATUS[a.status].cls}"><b>${i + 1}</b> ${esc(a.name())}</span>`;
        }).join("")}</div>
        <p class="sub">${t("Задачи раздаёт оркестратор. Чертёжник работает отдельно, когда загружено фото помещения.")}</p>
      </div>

      <div class="ag-grid">${TEAM.map((a) => {
        const s = byAgent.get(a.id), st = STATUS[a.status];
        return `
        <button class="ag-card ${filter === a.id ? "on" : ""}" data-agent="${esc(a.id)}">
          <div class="ag-head"><span class="ag-ico ${st.cls}">${a.icon}</span>
            <span><b>${esc(a.name())}</b><small>${esc(a.engine())}</small></span>
            <span class="ag-pill ${st.cls}">${esc(st.label())}</span></div>
          <div class="ag-role">${esc(a.role())}</div>
          ${a.stand ? `<div class="ag-note">${esc(a.stand())}</div>` : ""}
          ${a.note ? `<div class="ag-note">${esc(a.note())}</div>` : ""}
          <div class="ag-foot">${s ? t("Выполнено задач: {n} · последняя {d}", { n: s.n, d: fmtDate(s.last) }) : t("Задач пока не было")}</div>
        </button>`;
      }).join("")}</div>

      <div class="card">
        <h3>${t("Журнал работы")} ${filter ? `<span class="sub">· ${esc(nameOf(filter))} <button class="pill-btn" id="agAll">${t("Показать всех")}</button></span>` : ""}</h3>
        ${shown.length ? `<div class="scroll"><table class="ag-log">
          <thead><tr><th>${t("Когда")}</th><th>${t("Агент")}</th><th>${t("Задача")}</th><th>${t("Разбор")}</th><th>${t("Итог")}</th></tr></thead>
          <tbody>${shown.map((r) => `
            <tr>
              <td class="when">${esc(fmtDate(r.at))}</td>
              <td><b>${esc(nameOf(r.agent))}</b><br><small class="muted">${esc(r.engine)}</small></td>
              <td>${esc(r.task)}</td>
              <td><button class="link-btn" data-open="${esc(r.analysisId)}">${esc(r.analysisTitle || t("Без названия"))}</button></td>
              <td><span class="ag-pill ${r.status === "done" ? "ok" : r.status === "failed" ? "bad" : "mid"}">${r.status === "done" ? t("готово") : r.status === "failed" ? t("ошибка") : t("нужны данные")}</span>
                ${r.summary ? `<div class="sub">${esc(r.summary)}</div>` : ""}</td>
            </tr>`).join("")}</tbody></table></div>`
          : `<div class="muted">${t("Записей пока нет.")}</div>`}
      </div>`;

    body.querySelectorAll("[data-agent]").forEach((b) => b.onclick = () => {
      if (filter === b.dataset.agent) { filter = ""; office?.select(""); const i = view.querySelector("#o3dInfo"); if (i) i.hidden = true; draw(); }
      else choose(b.dataset.agent);
    });
    body.querySelector("#agAll")?.addEventListener("click", () => { filter = ""; office?.select(""); const i = view.querySelector("#o3dInfo"); if (i) i.hidden = true; draw(); });
    body.querySelectorAll("[data-open]").forEach((b) => b.onclick = () => onOpen(b.dataset.open));
  };
  draw();

  // 3D-сцена: библиотека грузится только здесь; без WebGL или интернета остаются карточки и журнал
  const wrap = view.querySelector("#o3dWrap");
  import("./office3d.js").then(({ mountOffice3D }) => {
    if (!wrap.isConnected) return;
    office = mountOffice3D(view.querySelector("#o3d"), {
      team: TEAM.map((a) => ({ id: a.id, name: a.name(), status: a.status, statusLabel: STATUS[a.status].label() })),
      stats: { analyses: analyses.length, wastePct: allSec ? Math.round((wasteSec / allSec) * 100) : 0, working, total: TEAM.length, logs: runs.length },
      onPick: choose,
    });
    if (!office) throw new Error("webgl");
    view.querySelector("#o3dLoad")?.remove();
    const rot = view.querySelector("#o3dRot");
    rot.onclick = () => rot.classList.toggle("on", office.toggleRotate());
    view.querySelector("#o3dReset").onclick = () => { office.reset(); rot.classList.remove("on"); };
    if (filter) office.select(filter);
  }).catch((e) => {
    console.warn("3D-офис:", e?.message);
    if (!wrap.isConnected) return;
    wrap.classList.add("o3d-off");
    wrap.innerHTML = `<div class="muted" style="padding:16px">${t("3D-офис не загрузился (нет интернета или браузер не поддерживает 3D). Ниже — те же агенты списком.")}</div>`;
  });
}
