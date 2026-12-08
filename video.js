// Разбор видео: берём каждый N-й кадр, отправляем кадры в Claude, собираем хронометраж и проблемы.
import { collection, addDoc } from "https://www.gstatic.com/firebasejs/10.12.2/firebase-firestore.js";
import { own } from "./data.js";
import { mountManual, MAX_FRAMES_HINT } from "./manual.js";

// Библиотека Claude грузится с jsdelivr только при запуске платного разбора:
// если этот сайт недоступен, ручной режим и остальная программа продолжают работать.
const SDK_URL = "https://cdn.jsdelivr.net/npm/@anthropic-ai/sdk@0.39.0/+esm";
import { t, locale, aiLanguage } from "./i18n.js";

const MODEL = "claude-opus-5-5";
const KEY_STORE = "kaizen.anthropicKey";
const FRAMES_PER_REQUEST = 30;   // сколько кадров в одном запросе к Claude
const PARALLEL = 3;              // сколько запросов идут одновременно
const FRAME_WIDTH = 512;         // ширина кадра, который уходит в Claude (px)
const EST_TOKENS_PER_FRAME = 230;

const CATEGORIES = ["motion", "transport", "inventory", "waiting", "defects", "overprocessing", "overproduction", "skills", "other"];

const readKey = () => { try { return localStorage.getItem(KEY_STORE) || ""; } catch { return ""; } };
const writeKey = (k) => { try { k ? localStorage.setItem(KEY_STORE, k) : localStorage.removeItem(KEY_STORE); } catch { /* приватный режим */ } };

const job = { mode: "manual", file: null, url: "", duration: 0, fps: 30, step: 5, running: false, cancel: false, result: null, log: "" };

export function renderNewAnalysis(ctx) {
  const { view, esc, mmss } = ctx;
  const key = readKey();
  const stepSec = job.step / (job.fps || 30);
  const frames = job.duration ? Math.floor(job.duration / stepSec) + 1 : 0;
  const requests = Math.ceil(frames / FRAMES_PER_REQUEST);
  const estUsd = frames ? ((frames * EST_TOKENS_PER_FRAME + requests * 900) * 4 + requests * 2500 * 20) / 1e6 : 0;

  const every = stepSec.toFixed(2).replace(".", ",");
  view.innerHTML = `
    <div class="page-head">
      <div><h1>${t("Новый разбор")}</h1><p>${job.mode === "manual"
        ? t("Загрузите видео — приложение покажет каждый {n}-й кадр, а вы отметите, что на нём происходит. Бесплатно.", { n: job.step })
        : t("Загрузите видео — Claude опишет каждый {n}-й кадр и найдёт потери. Платно, нужен API-ключ.", { n: job.step })}</p></div>
      <div class="seg" role="tablist">
        <button data-mode="manual" class="${job.mode === "manual" ? "on" : ""}" ${job.running ? "disabled" : ""}>${t("Вручную · бесплатно")}</button>
        <button data-mode="ai" class="${job.mode === "ai" ? "on" : ""}" ${job.running ? "disabled" : ""}>${t("Claude · платно")}</button>
      </div>
    </div>

    <div class="grid takt-grid">
      <div>
        <div class="box">
          <h3>1. ${t("Видео")}</h3>
          <label class="drop" id="drop">
            <input type="file" id="videoFile" accept="video/*" hidden>
            <span>${job.file ? `<b>${esc(job.file.name)}</b><br><span class="sub">${mmss(job.duration)} · ${(job.file.size / 1048576).toFixed(1)} ${t("МБ")}</span>` : `${t("Нажмите, чтобы выбрать видео")}<br><span class='sub'>${t("или перетащите файл сюда")}</span>`}</span>
          </label>
          <video id="vid" ${job.url ? `src="${job.url}"` : ""} muted playsinline preload="auto" class="vid" ${job.url && job.mode !== "manual" ? "" : "hidden"}></video>
          <div class="field-row" style="margin-top:12px">
            <label class="field"><span>${t("Кадров в секунду в видео")}</span>
              <input id="fps" type="number" min="1" max="240" step="1" value="${job.fps}"><small id="fpsHint">${t("определяется автоматически")}</small></label>
            <label class="field"><span>${t("Брать каждый N-й кадр")}</span>
              <input id="step" type="number" min="1" max="300" step="1" value="${job.step}"></label>
          </div>
          <div class="sub">${!frames ? t("Выберите видео, чтобы увидеть количество кадров.")
            : job.mode === "manual" ? t("Для разметки: <b>{n}</b> кадров (1 кадр каждые {s} с). Если кадров слишком много — увеличьте шаг.", { n: frames, s: every })
              + (frames > MAX_FRAMES_HINT ? `<div class="verdict bad" style="margin-top:8px">⚠ ${t("Кадров много: разбор может не поместиться в базу (предел 1 МБ на разбор). Увеличьте шаг хотя бы до {n}.", { n: Math.ceil((job.step * frames) / MAX_FRAMES_HINT) })}</div>` : "")
            : t("Будет разобрано <b>{n}</b> кадров (1 кадр каждые {s} с), запросов к Claude: {r}. Примерная стоимость: <b>≈ ${u}</b>.", { n: frames, s: every, r: requests, u: estUsd.toFixed(2) })}</div>
        </div>

        ${job.mode === "manual" ? `
        <div class="box" style="margin-top:16px">
          <h3>${t("Как размечать")}</h3>
          <ol class="howto">
            <li>${t("Впишите, что делает сотрудник, и выберите <b>Полезная работа</b> или <b>Потери</b>.")}</li>
            <li>${t("Жмите <b>Пробел</b> на каждом кадре, пока это действие продолжается (<b>Shift+Пробел</b> — сразу 1 секунда).")}</li>
            <li>${t("Действие сменилось — впишите новое или нажмите на подсказку с прошлым действием.")}</li>
            <li>${t("Нажмите «Готово → итоги», при желании добавьте проблемы и сохраните.")}</li>
          </ol>
          <p class="sub">${t("Разметка сохраняется в браузере сама — можно закрыть страницу и продолжить позже с тем же видео.")}</p>
        </div>` : `
        <div class="box" style="margin-top:16px">
          <h3>2. ${t("Ключ Claude API")}</h3>
          ${key ? `<div class="sub">${t("Ключ сохранён на этом компьютере (…{k}).", { k: esc(key.slice(-4)) })} <button class="pill-btn danger" id="forgetKey">${t("Удалить ключ")}</button></div>`
            : `<label class="field"><span>${t("API-ключ Anthropic")}</span>
                <input id="apiKey" type="password" autocomplete="off" placeholder="sk-ant-…"><small>${t("Хранится только в этом браузере и отправляется только в Anthropic. Получить: console.anthropic.com → API Keys.")}</small></label>
               <button class="btn-outline" id="saveKey">${t("Сохранить ключ")}</button>`}
        </div>

        <div style="margin-top:16px;display:flex;gap:10px;flex-wrap:wrap">
          <button class="btn-primary" id="startBtn" ${job.running || !job.file || !key ? "disabled" : ""}>▶ ${t("Начать разбор")}</button>
          ${job.running ? `<button class="btn-outline" id="cancelBtn">${t("Остановить")}</button>` : ""}
        </div>`}
      </div>

      ${job.mode === "manual" ? `
      <div id="manualBox">${job.file && job.duration ? "" : `<div class="box empty">${t("Выберите видео слева — здесь появятся кадры для разметки.")}</div>`}</div>` : `
      <div>
        <div class="box">
          <h3>${t("Ход разбора")}</h3>
          <div class="progress"><div class="progress-bar" id="pbar" style="width:0%"></div></div>
          <div class="sub" id="pstatus">${job.running ? t("Идёт разбор…") : job.result ? t("Готово.") : t("Ожидание.")}</div>
          <div class="frame-strip" id="strip"></div>
          <pre class="log" id="log">${esc(job.log)}</pre>
        </div>
        <div id="resultBox"></div>
      </div>`}
    </div>`;

  const vid = view.querySelector("#vid");
  const fileInput = view.querySelector("#videoFile");
  const drop = view.querySelector("#drop");

  const pickFile = (f) => {
    if (!f || !f.type.startsWith("video/")) return;
    if (job.url) URL.revokeObjectURL(job.url);
    job.file = f; job.url = URL.createObjectURL(f); job.result = null; job.log = "";
    vid.src = job.url; vid.hidden = job.mode === "manual";
    vid.onloadedmetadata = async () => {
      job.duration = vid.duration;
      const fps = await detectFps(vid);
      if (fps) job.fps = fps;
      renderNewAnalysis(ctx);
      const hint = view.querySelector("#fpsHint");
      if (hint) hint.textContent = fps ? t("определено: ≈{n} к/с", { n: fps }) : t("не удалось определить — проверьте");
    };
  };
  fileInput.onchange = () => pickFile(fileInput.files[0]);
  drop.addEventListener("dragover", (e) => { e.preventDefault(); drop.classList.add("over"); });
  drop.addEventListener("dragleave", () => drop.classList.remove("over"));
  drop.addEventListener("drop", (e) => { e.preventDefault(); drop.classList.remove("over"); pickFile(e.dataTransfer.files[0]); });

  view.querySelector("#fps").onchange = (e) => { job.fps = Math.max(1, Number(e.target.value) || 30); renderNewAnalysis(ctx); };
  view.querySelector("#step").onchange = (e) => { job.step = Math.max(1, Math.round(Number(e.target.value) || 5)); renderNewAnalysis(ctx); };

  const saveKey = view.querySelector("#saveKey");
  if (saveKey) saveKey.onclick = () => {
    const v = view.querySelector("#apiKey").value.trim();
    if (v) { writeKey(v); renderNewAnalysis(ctx); }
  };
  const forget = view.querySelector("#forgetKey");
  if (forget) forget.onclick = () => { writeKey(""); renderNewAnalysis(ctx); };

  view.querySelectorAll("[data-mode]").forEach((b) => b.onclick = () => { if (!job.running) { job.mode = b.dataset.mode; renderNewAnalysis(ctx); } });
  const startBtn = view.querySelector("#startBtn");
  if (startBtn) startBtn.onclick = () => runAnalysis(ctx);
  const cancelBtn = view.querySelector("#cancelBtn");
  if (cancelBtn) cancelBtn.onclick = () => { job.cancel = true; cancelBtn.disabled = true; cancelBtn.textContent = t("Останавливаю…"); };

  if (job.mode === "ai" && job.result) renderResult(ctx);
  if (job.mode === "manual" && job.file && job.duration) {
    const mount = () => mountManual(ctx, job, vid, view.querySelector("#manualBox"));
    if (vid.readyState >= 1) mount(); else vid.addEventListener("loadedmetadata", mount, { once: true });
  }
}

// Оценка частоты кадров через requestVideoFrameCallback
function detectFps(vid) {
  if (!("requestVideoFrameCallback" in HTMLVideoElement.prototype)) return Promise.resolve(0);
  return new Promise((resolve) => {
    const times = [];
    let done = false;
    const finish = () => {
      if (done) return; done = true;
      vid.pause(); vid.currentTime = 0;
      const diffs = [];
      for (let i = 1; i < times.length; i++) { const d = times[i] - times[i - 1]; if (d > 0.001 && d < 0.2) diffs.push(d); }
      if (diffs.length < 3) return resolve(0);
      diffs.sort((a, b) => a - b);
      const med = diffs[Math.floor(diffs.length / 2)];
      const raw = 1 / med;
      const common = [24, 25, 30, 48, 50, 60, 90, 120];
      const near = common.find((c) => Math.abs(c - raw) / c < 0.06);
      resolve(near || Math.round(raw));
    };
    const cb = (_, meta) => { times.push(meta.mediaTime); if (times.length >= 20) finish(); else vid.requestVideoFrameCallback(cb); };
    vid.requestVideoFrameCallback(cb);
    vid.play().catch(() => finish());
    setTimeout(finish, 2500);
  });
}

function seek(vid, time) {
  return new Promise((resolve, reject) => {
    const on = () => { vid.removeEventListener("seeked", on); resolve(); };
    vid.addEventListener("seeked", on);
    vid.onerror = () => reject(new Error(t("Не удалось прочитать кадр видео")));
    vid.currentTime = Math.min(time, Math.max(0, vid.duration - 0.001));
  });
}

async function grabFrame(vid, canvas) {
  const w = FRAME_WIDTH, h = Math.round((vid.videoHeight / vid.videoWidth) * w) || 288;
  canvas.width = w; canvas.height = h;
  canvas.getContext("2d").drawImage(vid, 0, 0, w, h);
  return canvas.toDataURL("image/jpeg", 0.7).split(",")[1];
}

const FRAME_SYSTEM = `Ты — инженер по бережливому производству (lean, кайдзен). Тебе дают кадры видео с рабочего места (кухня, цех) в порядке времени. Для каждого кадра опиши, что делает сотрудник, и классифицируй действие.

Правила:
- d — короткое описание действия на языке: ${aiLanguage}, 3–8 слов, в настоящем времени, от третьего лица («Нарезает морковь ножом»).
- Если на соседних кадрах продолжается то же действие, пиши одинаковую формулировку, чтобы кадры потом объединились.
- t = "value", если действие прямо меняет продукт и за него готов платить клиент: резка, смешивание, налив ингредиента, жарка, формовка, упаковка.
- t = "support", если действие нужно для работы, но продукт не меняет и его нельзя просто убрать: отмерить или взвесить ингредиент, подготовить посуду, включить плиту, накрыть плёнкой или тканью, помыть руки.
- t = "waste" для всего остального: ходьба, поиск, перенос, ожидание, повторная проверка, лишние движения, перекладывание, разговоры.
- Если человека не видно или ничего не происходит — d = «Сотрудника нет в кадре» или «Ожидает» (на языке: ${aiLanguage}), t = "waste".
- Верни ровно один элемент на каждый кадр, с тем же номером i, что указан перед кадром.`;

const FRAME_SCHEMA = {
  type: "object",
  properties: {
    frames: {
      type: "array",
      items: {
        type: "object",
        properties: {
          i: { type: "integer" },
          d: { type: "string" },
          t: { type: "string", enum: ["value", "support", "waste"] },
        },
        required: ["i", "d", "t"],
        additionalProperties: false,
      },
    },
  },
  required: ["frames"],
  additionalProperties: false,
};

const PROBLEM_SCHEMA = {
  type: "object",
  properties: {
    items: {
      type: "array",
      items: {
        type: "object",
        properties: {
          title: { type: "string" },
          category: { type: "string", enum: CATEGORIES },
          note: { type: "string" },
          seconds: { type: "integer" },
          ranges: {
            type: "array",
            items: {
              type: "object",
              properties: { start: { type: "integer" }, end: { type: "integer" } },
              required: ["start", "end"],
              additionalProperties: false,
            },
          },
        },
        required: ["title", "category", "note", "seconds", "ranges"],
        additionalProperties: false,
      },
    },
  },
  required: ["items"],
  additionalProperties: false,
};

async function makeClient() {
  let Anthropic;
  try { ({ default: Anthropic } = await import(SDK_URL)); }
  catch { throw new Error(t("Не удалось загрузить библиотеку Claude. Проверьте интернет и попробуйте снова.")); }
  return new Anthropic({ apiKey: readKey(), dangerouslyAllowBrowser: true, maxRetries: 4 });
}

async function askJson(client, params) {
  const res = await client.beta.messages.create({
    model: MODEL,
    max_tokens: 16000,
    betas: ["server-side-fallback-2026-07-01"],
    fallbacks: "default",
    ...params,
  });
  if (res.stop_reason === "refusal") throw new Error(t("Claude отказался обрабатывать этот фрагмент") + (res.stop_details?.explanation ? `: ${res.stop_details.explanation}` : ""));
  if (res.stop_reason === "max_tokens") throw new Error(t("Ответ Claude оборвался (слишком длинный)"));
  const text = res.content.filter((b) => b.type === "text").map((b) => b.text).join("");
  return { data: JSON.parse(text), usage: res.usage };
}

async function runAnalysis(ctx) {
  const { view, mmss } = ctx;
  if (job.running) return;
  const vid = view.querySelector("#vid");
  const canvas = document.createElement("canvas");
  let client;
  const stepSec = job.step / job.fps;
  const times = [];
  for (let t = 0; t <= job.duration - 0.001; t += stepSec) times.push(Math.round(t * 1000) / 1000);
  const total = times.length;
  const chunks = [];
  for (let i = 0; i < total; i += FRAMES_PER_REQUEST) chunks.push(times.slice(i, i + FRAMES_PER_REQUEST).map((t, k) => ({ i: i + k, t })));

  job.running = true; job.cancel = false; job.result = null; job.log = "";
  renderNewAnalysis(ctx);
  const pbar = () => view.querySelector("#pbar");
  const pstatus = () => view.querySelector("#pstatus");
  const log = (m) => { job.log += m + "\n"; const el = view.querySelector("#log"); if (el) { el.textContent = job.log; el.scrollTop = el.scrollHeight; } };
  const strip = () => view.querySelector("#strip");
  const usage = { input: 0, output: 0 };
  const actions = new Array(total);

  try {
    client = await makeClient();
    // 1. Кадры: вырезаем последовательно (видео одно), отправляем пачками параллельно
    log(t("Кадров: {n}, шаг {s} кадров ({sec} с), запросов: {r}", { n: total, s: job.step, sec: stepSec.toFixed(3), r: chunks.length }));
    let doneFrames = 0, nextChunk = 0, prevDesc = "";
    const inFlight = new Set();
    const send = async (chunk, images) => {
      const content = [];
      if (prevDesc) content.push({ type: "text", text: `Для связности: перед этим фрагментом сотрудник делал «${prevDesc}».` });
      chunk.forEach((f, k) => {
        content.push({ type: "text", text: `Кадр i=${f.i}, время ${f.t.toFixed(2)} с` });
        content.push({ type: "image", source: { type: "base64", media_type: "image/jpeg", data: images[k] } });
      });
      content.push({ type: "text", text: `Опиши каждый из ${chunk.length} кадров (i от ${chunk[0].i} до ${chunk[chunk.length - 1].i}).` });
      const { data, usage: u } = await askJson(client, {
        system: FRAME_SYSTEM,
        output_config: { effort: "low", format: { type: "json_schema", schema: FRAME_SCHEMA } },
        messages: [{ role: "user", content }],
      });
      usage.input += u.input_tokens || 0; usage.output += u.output_tokens || 0;
      const byI = new Map(data.frames.map((x) => [x.i, x]));
      for (const f of chunk) {
        const x = byI.get(f.i);
        actions[f.i] = { s: f.t, d: (x?.d || t("Не распознано")).slice(0, 140), t: x?.t === "value" || x?.t === "support" ? x.t : "waste" };
      }
      doneFrames += chunk.length;
      pbar().style.width = `${Math.round((doneFrames / total) * 90)}%`;
      pstatus().textContent = t("Разобрано кадров: {a} из {n} · видео до {v}", { a: doneFrames, n: total, v: mmss(chunk[chunk.length - 1].t) });
    };

    while (nextChunk < chunks.length) {
      if (job.cancel) throw new Error(t("Разбор остановлен"));
      const chunk = chunks[nextChunk++];
      const images = [];
      for (const f of chunk) {
        if (job.cancel) throw new Error(t("Разбор остановлен"));
        await seek(vid, f.t);
        images.push(await grabFrame(vid, canvas));
      }
      const s = strip();
      if (s) s.innerHTML = images.slice(0, 6).map((b) => `<img src="data:image/jpeg;base64,${b}" alt="">`).join("");
      const p = send(chunk, images);
      inFlight.add(p);
      p.then(() => inFlight.delete(p), () => {}); // ошибку поймает Promise.race / Promise.all ниже
      if (inFlight.size >= PARALLEL) await Promise.race(inFlight);
      // для связности берём последнее уже известное описание
      for (let k = actions.length - 1; k >= 0; k--) if (actions[k]) { prevDesc = actions[k].d; break; }
    }
    await Promise.all(inFlight);
    log(t("Кадры описаны. Токенов: вход {i}, выход {o}", { i: usage.input, o: usage.output }));

    // 2. Проблемы: отдаём Claude сжатый хронометраж
    pstatus().textContent = t("Ищу проблемы и предложения по улучшению…");
    const segs = [];
    for (const a of actions) {
      const last = segs[segs.length - 1];
      if (last && last.d === a.d && last.t === a.t) last.end = a.s + stepSec;
      else segs.push({ d: a.d, t: a.t, start: a.s, end: a.s + stepSec });
    }
    const timeline = segs.map((s) => `${s.start.toFixed(1)}–${s.end.toFixed(1)} с [${s.t === "value" ? "ценность" : s.t === "support" ? "вспомогательное" : "потери"}] ${s.d}`).join("\n");
    const { data: pr, usage: u2 } = await askJson(client, {
      system: `Ты — эксперт по бережливому производству. По хронометражу операции найди главные потери и предложи улучшения (кайдзен). Пиши на языке: ${aiLanguage}, конкретно, с цифрами из хронометража.
Для каждой проблемы: title — суть проблемы одной фразой; category — вид потерь (motion — лишние движения, transport — транспортировка/переноска, inventory — запасы/хранение/поиск материалов, waiting — ожидание, defects — брак/переделка, overprocessing — лишняя обработка/проверки, overproduction — перепроизводство, skills — неиспользованные навыки, other — другое); note — 1–2 предложения: что происходит, сколько секунд теряется и что предлагается изменить; ranges — интервалы в целых секундах; seconds — сколько секунд теряется. Не больше 10 проблем, самые крупные первыми. Интервалы разных проблем по возможности не пересекаются.`,
      output_config: { effort: "high", format: { type: "json_schema", schema: PROBLEM_SCHEMA } },
      messages: [{ role: "user", content: `Длительность видео: ${job.duration.toFixed(1)} с. Хронометраж:\n${timeline}` }],
    });
    usage.input += u2.input_tokens || 0; usage.output += u2.output_tokens || 0;
    const items = (pr.items || []).slice(0, 12).map((p) => ({
      id: crypto.randomUUID(),
      title: String(p.title).slice(0, 200),
      category: CATEGORIES.includes(p.category) ? p.category : "other",
      note: String(p.note).slice(0, 600),
      seconds: Math.max(0, Math.round(p.seconds)),
      ranges: (p.ranges || []).slice(0, 20).map((r) => ({ start: Math.max(0, Math.round(r.start)), end: Math.max(0, Math.round(r.end)) })),
    }));
    pbar().style.width = "100%";
    log(t("Найдено проблем: {n}. Всего токенов: вход {i}, выход {o} (≈ ${u})", { n: items.length, i: usage.input, o: usage.output, u: ((usage.input * 4 + usage.output * 20) / 1e6).toFixed(2) }));

    const now = new Date().toISOString();
    job.result = {
      title: t("Разбор от {d}", { d: new Date().toLocaleDateString(locale) }),
      created_at: now, updated_at: now, status: "ready", error: null,
      video_file: job.file.name.slice(0, 200),
      duration_sec: Math.round(job.duration * 10) / 10,
      frames_total: total, fps: job.fps, frame_step: job.step, step_sec: Math.round(stepSec * 10000) / 10000,
      model: MODEL, source: "kaizen-web",
      actions: actions.map((a) => ({ s: Math.round(a.s * 1000) / 1000, d: a.d, t: a.t })),
      problems: { foundAt: now, items },
    };
    pstatus().textContent = t("Готово. Проверьте результат и сохраните.");
  } catch (e) {
    job.cancel = true;
    const msg = e?.status === 401 ? t("Неверный API-ключ (401). Проверьте ключ.") : e?.status === 429 ? t("Слишком много запросов (429): подождите и попробуйте снова.") : (e?.message || String(e));
    log(t("Ошибка:") + " " + msg);
    const s = pstatus(); if (s) s.textContent = t("Ошибка:") + " " + msg;
  } finally {
    job.running = false;
    const st = view.querySelector("#startBtn"); if (st) st.disabled = false;
    const cb = view.querySelector("#cancelBtn"); if (cb) cb.remove();
    if (job.result) renderResult(ctx);
  }
}

function renderResult(ctx) {
  const { view, esc, mmss, db, onSaved } = ctx;
  const box = view.querySelector("#resultBox");
  const r = job.result;
  if (!box || !r) return;
  const stepSec = r.step_sec;
  const valueSec = r.actions.filter((a) => a.t === "value").length * stepSec;
  const pct = Math.round((valueSec / r.duration_sec) * 100) || 0;
  box.innerHTML = `
    <div class="box" style="margin-top:16px">
      <h3>${t("Результат")}</h3>
      <label class="field"><span>${t("Название разбора")}</span><input id="resTitle" value="${esc(r.title)}" maxlength="120"></label>
      <div class="sub">${t("Длительность {d} · кадров {f} · полезная работа {p}% · проблем {n}", { d: mmss(r.duration_sec), f: r.frames_total, p: pct, n: r.problems.items.length })}</div>
      <div class="rows" style="margin-top:12px">${r.problems.items.slice(0, 5).map((p) => `
        <div class="row-item"><span class="txt"><div class="t">${esc(p.title)}</div><div class="d">${esc(p.note)}</div></span><span class="status other">${p.seconds} ${t("с")}</span></div>`).join("")}</div>
      <div style="margin-top:14px;display:flex;gap:10px;flex-wrap:wrap">
        <button class="btn-primary" id="saveRes">${t("Сохранить в базу")}</button>
      </div>
      <p class="error" id="saveMsg"></p>
    </div>`;
  box.querySelector("#saveRes").onclick = async (e) => {
    const btn = e.currentTarget; btn.disabled = true; btn.textContent = t("Сохраняю…");
    r.title = box.querySelector("#resTitle").value.trim() || r.title;
    try {
      const ref = await addDoc(collection(db, "analyses"), own(r));
      job.result = null;
      onSaved(ref.id);
    } catch (err) {
      btn.disabled = false; btn.textContent = t("Сохранить в базу");
      box.querySelector("#saveMsg").textContent = t("Не удалось сохранить:") + " " + (err.code || err.message);
    }
  };
}
