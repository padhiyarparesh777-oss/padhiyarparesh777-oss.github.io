// Reet Music — small shared helpers

export const $ = (sel, root = document) => root.querySelector(sel);
export const $$ = (sel, root = document) => Array.from(root.querySelectorAll(sel));

export const icon = (name, cls = "") =>
  `<svg class="${cls}" aria-hidden="true"><use href="#i-${name}"/></svg>`;

const ESC = { "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" };
export const esc = (value = "") => String(value).replace(/[&<>"']/g, (c) => ESC[c]);

export const clamp = (n, min, max) => Math.min(max, Math.max(min, n));

export function fmtTime(seconds) {
  if (!Number.isFinite(seconds) || seconds < 0) seconds = 0;
  const s = Math.floor(seconds % 60);
  const m = Math.floor((seconds / 60) % 60);
  const h = Math.floor(seconds / 3600);
  if (h > 0) return `${h}:${String(m).padStart(2, "0")}:${String(s).padStart(2, "0")}`;
  return `${m}:${String(s).padStart(2, "0")}`;
}

export function fmtBytes(bytes) {
  if (!Number.isFinite(bytes) || bytes <= 0) return "0 MB";
  const mb = bytes / 1048576;
  if (mb < 1) return `${Math.max(1, Math.round(bytes / 1024))} KB`;
  if (mb < 1024) return `${mb.toFixed(mb < 10 ? 1 : 0)} MB`;
  return `${(mb / 1024).toFixed(2)} GB`;
}

export function uid() {
  if (typeof crypto !== "undefined" && crypto.randomUUID) return crypto.randomUUID();
  return "id-" + Date.now().toString(36) + "-" + Math.random().toString(36).slice(2, 10);
}

export function hashString(str = "") {
  let h = 2166136261;
  for (let i = 0; i < str.length; i++) {
    h ^= str.charCodeAt(i);
    h = Math.imul(h, 16777619);
  }
  return Math.abs(h);
}

export function gradientFor(seed = "") {
  const h = hashString(seed) % 360;
  return `linear-gradient(145deg,
    hsl(${h} 48% 26%) 0%,
    hsl(${(h + 45) % 360} 55% 14%) 52%,
    hsl(${(h + 115) % 360} 52% 20%) 100%)`;
}

export function initialOf(name = "?") {
  const clean = String(name).trim();
  return clean ? clean[0].toUpperCase() : "♪";
}

export function debounce(fn, ms = 200) {
  let t;
  return (...args) => {
    clearTimeout(t);
    t = setTimeout(() => fn(...args), ms);
  };
}

export const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

export function shuffleArray(arr) {
  const a = arr.slice();
  for (let i = a.length - 1; i > 0; i--) {
    const j = Math.floor(Math.random() * (i + 1));
    [a[i], a[j]] = [a[j], a[i]];
  }
  return a;
}

// Object URL cache so the same blob is not re-created on every render.
const urlCache = new Map();

export function cachedUrl(key, blob) {
  if (!blob) return "";
  let url = urlCache.get(key);
  if (!url) {
    url = URL.createObjectURL(blob);
    urlCache.set(key, url);
  }
  return url;
}

export function revokeCachedUrl(key) {
  const url = urlCache.get(key);
  if (url) {
    URL.revokeObjectURL(url);
    urlCache.delete(key);
  }
}

export function clearUrlCache() {
  for (const url of urlCache.values()) URL.revokeObjectURL(url);
  urlCache.clear();
}

export function vibrate(pattern = 8) {
  try {
    if (navigator.vibrate) navigator.vibrate(pattern);
  } catch {
    /* ignored */
  }
}

export function normalizeYear(value) {
  if (value == null) return null;
  const m = String(value).match(/(?:19|20)\d{2}/);
  if (!m) return null;
  const y = Number(m[0]);
  const max = new Date().getFullYear() + 1;
  return y >= 1900 && y <= max ? y : null;
}

export function yearFromText(...parts) {
  for (const part of parts) {
    if (!part) continue;
    const m = String(part).match(/(?:^|[^\d])((?:19|20)\d{2})(?:[^\d]|$)/);
    if (!m) continue;
    const y = normalizeYear(m[1]);
    if (y) return y;
  }
  return null;
}

export function isStandalone() {
  try {
    return (
      (window.matchMedia && window.matchMedia("(display-mode: standalone)").matches) ||
      window.navigator.standalone === true
    );
  } catch {
    return false;
  }
}

// True inside the bundled Android WebView shell or an installed home-screen app.
export function isAppShell() {
  if (typeof navigator === "undefined") return false;
  if (/; wv\)/i.test(navigator.userAgent || "")) return true;
  return isStandalone();
}
