// Перевод интерфейса: русский (исходный текст), казахский, английский, узбекский.
// Ключ перевода — сам русский текст; {имя} — место для подстановки значения.
import DICT from "./i18n-dict.js";

const LANGS = {
  ru: { label: "Русский", locale: "ru-RU", ai: "русский" },
  // для дат и чисел в Казахстане и Узбекистане привычен формат 06.11.2026 — берём его
  kk: { label: "Қазақша", locale: "ru-KZ", ai: "казахский (кириллица)" },
  en: { label: "English", locale: "en-GB", ai: "английский" },
  uz: { label: "Oʻzbekcha", locale: "ru-UZ", ai: "узбекский (латиница)" },
};
const COL = { kk: 0, en: 1, uz: 2 }; // порядок переводов в словаре
const STORE = "kaizen.lang";

function detect() {
  try { const l = localStorage.getItem(STORE); if (LANGS[l]) return l; } catch { /* нет хранилища */ }
  const n = (navigator.language || "ru").slice(0, 2).toLowerCase();
  return LANGS[n] ? n : "ru";
}

export const lang = detect();
export const locale = LANGS[lang].locale;
export const aiLanguage = LANGS[lang].ai;
document.documentElement.lang = lang;

export function t(key, vars) {
  let s = lang === "ru" ? key : (DICT[key]?.[COL[lang]] || key);
  if (vars) s = s.replace(/\{(\w+)\}/g, (m, k) => (k in vars ? String(vars[k]) : m));
  return s;
}

// Тексты в index.html: data-i18n (текст), data-i18n-ph (подсказка в поле), data-i18n-aria (описание для экранного диктора)
export function applyStatic(root = document) {
  root.querySelectorAll("[data-i18n]").forEach((el) => { el.textContent = t(el.dataset.i18n); });
  root.querySelectorAll("[data-i18n-ph]").forEach((el) => { el.placeholder = t(el.dataset.i18nPh); });
  root.querySelectorAll("[data-i18n-aria]").forEach((el) => { el.setAttribute("aria-label", t(el.dataset.i18nAria)); });
  document.title = t("Кайдзен");
}

// Переключатель языка. Смена языка перезагружает страницу: так все разделы гарантированно перерисуются.
export function mountLangSelect(host) {
  if (!host) return;
  const sel = document.createElement("select");
  sel.className = "lang-select";
  sel.setAttribute("aria-label", t("Язык"));
  sel.innerHTML = Object.entries(LANGS).map(([k, v]) => `<option value="${k}" ${k === lang ? "selected" : ""}>${v.label}</option>`).join("");
  sel.onchange = () => {
    try { localStorage.setItem(STORE, sel.value); } catch { /* нет хранилища */ }
    location.reload();
  };
  host.replaceChildren(sel);
}
