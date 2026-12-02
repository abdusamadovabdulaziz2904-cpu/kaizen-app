// Страница «Доступ» (только для владельца программы): список людей, которым разрешено пользоваться программой.
// Документ коллекции «members» — это email участника (id документа), у каждого участника свои данные.
import { collection, getDocs, setDoc, deleteDoc, doc } from "https://www.gstatic.com/firebasejs/10.12.2/firebase-firestore.js";

const st = { list: [], msg: "", ok: false, pendingDel: null };
const EMAIL = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;

async function load(db) {
  try {
    const s = await getDocs(collection(db, "members"));
    st.list = s.docs.map((x) => ({ email: x.id, ...x.data() })).sort((a, b) => a.email.localeCompare(b.email));
  } catch (e) { st.list = []; st.msg = "Не удалось загрузить список: " + (e.code || e.message); st.ok = false; }
}

export async function renderMembers(ctx) {
  ctx.view.innerHTML = `<div class="empty">Загружаю…</div>`;
  await load(ctx.db);
  draw(ctx);
}

function draw(ctx) {
  const { view, db, esc, me } = ctx;
  view.innerHTML = `
    <div class="page-head">
      <div><h1>Доступ</h1><p>Люди, которые могут пользоваться программой. У каждого свои разборы, расчёты и диаграммы — чужие данные никто не видит.</p></div>
    </div>
    <div class="grid takt-grid">
      <div class="box">
        <h3>Добавить человека</h3>
        <label class="field"><span>Адрес Google-аккаунта</span>
          <input id="mEmail" type="email" placeholder="name@gmail.com" autocomplete="off" maxlength="120"></label>
        <label class="field"><span>Кто это <small>необязательно</small></span>
          <input id="mNote" placeholder="Например: мастер участка" maxlength="80"></label>
        <button class="btn-primary" id="mAdd">＋ Добавить</button>
        <p class="${st.ok ? "sub ok-msg" : "error"}" id="mMsg">${esc(st.msg)}</p>
        <p class="sub">Отправьте человеку ссылку на программу. Он войдёт через Google с этим адресом и начнёт с чистого листа.</p>
      </div>
      <div class="box">
        <h3>Есть доступ <span class="sub">${st.list.length + 1}</span></h3>
        <div class="rows">
          <div class="row-item"><span class="txt"><div class="t">${esc(me)}</div><div class="d">Вы — владелец программы</div></span><span class="status ok">владелец</span></div>
          ${st.list.map((m) => `
          <div class="row-item"><span class="txt"><div class="t">${esc(m.email)}</div><div class="d">${esc(m.note || "Добавлен " + new Date(m.added_at || Date.now()).toLocaleDateString("ru-RU"))}</div></span>
            <button class="btn-outline small ${st.pendingDel === m.email ? "danger" : ""}" data-del="${esc(m.email)}">${st.pendingDel === m.email ? "Точно убрать?" : "Убрать"}</button></div>`).join("")}
        </div>
        ${st.list.length ? `<p class="sub" style="margin-top:12px">Если убрать человека, он больше не сможет войти. Его записи останутся в базе и вернутся, если добавить его снова.</p>` : ""}
      </div>
    </div>`;

  const msg = (t, ok = false) => { st.msg = t; st.ok = ok; const m = view.querySelector("#mMsg"); m.textContent = t; m.className = ok ? "sub ok-msg" : "error"; };
  const add = async () => {
    const email = view.querySelector("#mEmail").value.trim().toLowerCase();
    const note = view.querySelector("#mNote").value.trim().slice(0, 80);
    if (!EMAIL.test(email)) return msg("Введите адрес почты, например name@gmail.com.");
    if (email === String(me).toLowerCase()) return msg("Это ваш адрес — у вас доступ уже есть.");
    if (st.list.some((m) => m.email === email)) return msg("Этот адрес уже в списке.");
    try {
      await setDoc(doc(db, "members", email), { note, added_at: new Date().toISOString() });
      st.pendingDel = null;
      await load(db); msg("✓ Добавлен " + email, true); draw(ctx);
    } catch (e) { msg("Не удалось добавить: " + (e.code || e.message)); }
  };
  view.querySelector("#mAdd").onclick = add;
  view.querySelector("#mEmail").onkeydown = (e) => { if (e.key === "Enter") add(); };
  view.querySelectorAll("[data-del]").forEach((b) => b.onclick = async () => {
    const email = b.dataset.del;
    if (st.pendingDel !== email) { st.pendingDel = email; return draw(ctx); }
    try {
      await deleteDoc(doc(db, "members", email));
      st.pendingDel = null; await load(db); msg("Доступ убран: " + email, true); draw(ctx);
    } catch (e) { msg("Не удалось убрать: " + (e.code || e.message)); }
  });
}
