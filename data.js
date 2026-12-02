// Доступ к данным: у каждой записи есть владелец (owner = uid пользователя),
// каждый пользователь читает и меняет только свои записи.
import { getAuth } from "https://www.gstatic.com/firebasejs/10.12.2/firebase-auth.js";
import { collection, getDocs, getDoc, query, where, doc, updateDoc }
  from "https://www.gstatic.com/firebasejs/10.12.2/firebase-firestore.js";

export const uid = () => getAuth().currentUser?.uid || "";

// записи текущего пользователя из коллекции
export const myDocs = (db, name) => getDocs(query(collection(db, name), where("owner", "==", uid())));

// добавить владельца к сохраняемой записи
export const own = (data) => ({ ...data, owner: uid() });

// Кто вошёл: администратор (может читать список участников), участник (его email есть в списке) или никто.
export async function accessOf(db, email) {
  try { await getDocs(collection(db, "members")); return "admin"; } catch { /* не администратор */ }
  try {
    const m = await getDoc(doc(db, "members", String(email || "").toLowerCase()));
    return m.exists() ? "member" : "none";
  } catch { return "none"; }
}

// Однократно: старым записям без владельца назначить владельцем администратора.
export async function claimLegacy(db) {
  const key = "kaizen.legacyClaimed." + uid();
  try { if (localStorage.getItem(key)) return; } catch { /* нет хранилища */ }
  let done = true;
  for (const name of ["analyses", "diagrams", "takt", "charts"]) {
    try {
      const s = await getDocs(collection(db, name));
      for (const d of s.docs) if (!d.data().owner) await updateDoc(d.ref, { owner: uid() });
    } catch { done = false; }
  }
  if (done) try { localStorage.setItem(key, "1"); } catch { /* нет хранилища */ }
}
