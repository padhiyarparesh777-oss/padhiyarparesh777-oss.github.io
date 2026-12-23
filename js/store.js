// Reet Music — IndexedDB storage + reactive app state

import { uid } from "./util.js";

const DB_NAME = "reet-music";
const DB_VERSION = 1;

const STORES = {
  songs: { keyPath: "id" },
  songFiles: { keyPath: "id" },
  songArt: { keyPath: "id" },
  photos: { keyPath: "id" },
  photoFiles: { keyPath: "id" },
  photoThumbs: { keyPath: "id" },
  playlists: { keyPath: "id" },
  pins: { keyPath: "songId" },
  lyrics: { keyPath: "songId" },
  settings: { keyPath: "key" },
  history: { keyPath: "id", autoIncrement: true },
};

let dbPromise = null;

function openDB() {
  if (dbPromise) return dbPromise;
  dbPromise = new Promise((resolve, reject) => {
    const req = indexedDB.open(DB_NAME, DB_VERSION);
    req.onupgradeneeded = () => {
      const db = req.result;
      for (const [name, opts] of Object.entries(STORES)) {
        if (!db.objectStoreNames.contains(name)) db.createObjectStore(name, opts);
      }
    };
    req.onsuccess = () => resolve(req.result);
    req.onerror = () => reject(req.error);
    req.onblocked = () => reject(new Error("Database is blocked by another tab"));
  });
  return dbPromise;
}

async function tx(store, mode, fn) {
  const db = await openDB();
  return new Promise((resolve, reject) => {
    const t = db.transaction(store, mode);
    const os = t.objectStore(store);
    let result;
    try {
      result = fn(os);
    } catch (err) {
      reject(err);
      return;
    }
    t.oncomplete = () => resolve(result && result.__req ? result.__req.result : result);
    t.onerror = () => reject(t.error);
    t.onabort = () => reject(t.error || new Error("Transaction aborted"));
  });
}

const req = (r) => ({ __req: r });

export const dbGet = (store, key) => tx(store, "readonly", (os) => req(os.get(key)));
export const dbGetAll = (store) => tx(store, "readonly", (os) => req(os.getAll()));
export const dbPut = (store, value) => tx(store, "readwrite", (os) => req(os.put(value)));
export const dbDelete = (store, key) => tx(store, "readwrite", (os) => req(os.delete(key)));
export const dbClear = (store) => tx(store, "readwrite", (os) => req(os.clear()));
export const dbCount = (store) => tx(store, "readonly", (os) => req(os.count()));

export const dbPutMany = async (store, values) => {
  for (const v of values) await dbPut(store, v);
};

/* ------------------------------------------------------------------ */
/* state                                                               */
/* ------------------------------------------------------------------ */

export const DEFAULT_SETTINGS = {
  onboarded: false,
  accent: "aqua",
  theme: "midnight",
  fx: "full",
  perf: false,
  volume: 0.9,
  shuffle: false,
  repeat: "off",
  lastSongId: null,
  lastQueue: [],
  lastIndex: -1,
  eqPreset: "flat",
  eqBands: [0, 0, 0, 0, 0],
  bass: 0,
  demo: false,
  photoMode: "rotate",
  view: "home",
  driveMode: false,
  driveMoods: ["old", "sad"],
  nativePermissionAsked: false,
  nativeBlocked: [],
  aiOnline: true,
};

export const ONLINE_AI_DEFAULT = {
  query: "",
  status: "idle",
  answer: "",
  answerSource: "",
  tracks: [],
  pages: [],
  local: [],
  error: "",
  online: true,
  previewId: "",
  previewPlaying: false,
};

export const NATIVE_DEFAULT = {
  available: false,
  permission: "unavailable",
  scanning: false,
  total: 0,
  scanned: 0,
  added: 0,
  updated: 0,
  removed: 0,
  lastScanAt: 0,
  error: "",
  blockedCount: 0,
};

export const state = {
  ready: false,
  view: "home",
  songs: [],
  photos: [],
  playlists: [],
  settings: { ...DEFAULT_SETTINGS },
  playlistId: null,
  search: "",
  sort: "added",
  importing: null,
  native: { ...NATIVE_DEFAULT },
  online: { ...ONLINE_AI_DEFAULT },
};

/* tiny event bus */
const listeners = new Map();

export function on(event, fn) {
  if (!listeners.has(event)) listeners.set(event, new Set());
  listeners.get(event).add(fn);
  return () => listeners.get(event)?.delete(fn);
}

export function emit(event, detail) {
  listeners.get(event)?.forEach((fn) => {
    try {
      fn(detail);
    } catch (err) {
      console.error(`[bus:${event}]`, err);
    }
  });
  listeners.get("*")?.forEach((fn) => fn({ event, detail }));
}

/* ------------------------------------------------------------------ */
/* boot                                                                */
/* ------------------------------------------------------------------ */

export async function initStore() {
  const [songRows, photoRows, playlistRows, settingRows] = await Promise.all([
    dbGetAll("songs"),
    dbGetAll("photos"),
    dbGetAll("playlists"),
    dbGetAll("settings"),
  ]);

  const settings = { ...DEFAULT_SETTINGS };
  for (const row of settingRows) settings[row.key] = row.value;

  state.settings = settings;
  state.songs = songRows.sort((a, b) => (a.addedAt || 0) - (b.addedAt || 0));
  state.photos = photoRows.sort((a, b) => (a.addedAt || 0) - (b.addedAt || 0));
  state.playlists = playlistRows.sort((a, b) => (a.createdAt || 0) - (b.createdAt || 0));
  state.view = settings.view || "home";
  state.ready = true;

  applyTheme(settings);
  emit("library");
  emit("photos");
  emit("playlists");
  return state;
}

export function applyTheme(settings = state.settings) {
  const root = document.documentElement;
  const theme = settings.theme === "white" ? "white" : "midnight";
  root.dataset.accent = settings.accent || "aqua";
  root.dataset.theme = theme;
  root.dataset.fx = settings.fx || "full";
  root.classList.toggle("fx-low", settings.perf === true);
  const meta = document.querySelector('meta[name="theme-color"]');
  if (meta) meta.setAttribute("content", theme === "white" ? "#eef4f6" : "#04080e");
}

export async function setSetting(key, value) {
  state.settings[key] = value;
  await dbPut("settings", { key, value });
  if (key === "accent" || key === "fx" || key === "perf" || key === "theme") applyTheme();
  emit("settings", { key, value });
}

export async function saveSettings(partial) {
  for (const [key, value] of Object.entries(partial)) {
    state.settings[key] = value;
    await dbPut("settings", { key, value });
  }
  applyTheme();
  emit("settings", partial);
}

/* ------------------------------------------------------------------ */
/* lookups                                                             */
/* ------------------------------------------------------------------ */

export const songById = (id) => state.songs.find((s) => s.id === id) || null;
export const photoById = (id) => state.photos.find((p) => p.id === id) || null;
export const playlistById = (id) => state.playlists.find((p) => p.id === id) || null;

export async function addHistory(songId) {
  await dbPut("history", { songId, at: Date.now() });
  emit("history", songId);
}

export async function recentSongIds(limit = 12) {
  const rows = await dbGetAll("history");
  const seen = new Set();
  const ids = [];
  for (const row of rows.sort((a, b) => b.at - a.at)) {
    if (seen.has(row.songId)) continue;
    if (!songById(row.songId)) continue;
    seen.add(row.songId);
    ids.push(row.songId);
    if (ids.length >= limit) break;
  }
  return ids;
}

export async function trimHistory(max = 200) {
  const rows = await dbGetAll("history");
  if (rows.length <= max) return;
  rows.sort((a, b) => a.at - b.at);
  for (const row of rows.slice(0, rows.length - max)) await dbDelete("history", row.id);
}

export async function storageUsage() {
  try {
    const est = await navigator.storage.estimate();
    return { usage: est.usage || 0, quota: est.quota || 0 };
  } catch {
    return { usage: 0, quota: 0 };
  }
}

export async function requestPersistence() {
  try {
    if (navigator.storage?.persist) return await navigator.storage.persist();
  } catch {
    /* ignored */
  }
  return false;
}

/* ------------------------------------------------------------------ */
/* mutations                                                           */
/* ------------------------------------------------------------------ */

export async function createPlaylist(name) {
  const playlist = {
    id: uid(),
    name: name.trim() || "New playlist",
    songIds: [],
    createdAt: Date.now(),
    updatedAt: Date.now(),
  };
  await dbPut("playlists", playlist);
  state.playlists.push(playlist);
  emit("playlists");
  return playlist;
}

export async function updatePlaylist(playlist) {
  playlist.updatedAt = Date.now();
  await dbPut("playlists", playlist);
  emit("playlists");
}

export async function deletePlaylist(id) {
  await dbDelete("playlists", id);
  state.playlists = state.playlists.filter((p) => p.id !== id);
  emit("playlists");
}

export async function deleteSong(id) {
  const song = songById(id);
  await Promise.all([
    dbDelete("songs", id),
    dbDelete("songFiles", id),
    dbDelete("songArt", id),
    dbDelete("lyrics", id),
    dbDelete("pins", id),
  ]);
  state.songs = state.songs.filter((s) => s.id !== id);
  for (const playlist of state.playlists) {
    if (playlist.songIds.includes(id)) {
      playlist.songIds = playlist.songIds.filter((sid) => sid !== id);
      await dbPut("playlists", playlist);
    }
  }
  if (song) emit("song-removed", song);
  emit("library");
  emit("playlists");
}

export async function deletePhoto(id) {
  await Promise.all([
    dbDelete("photos", id),
    dbDelete("photoFiles", id),
    dbDelete("photoThumbs", id),
  ]);
  const pins = await dbGetAll("pins");
  for (const pin of pins) {
    if (pin.photoId === id) await dbDelete("pins", pin.songId);
  }
  state.photos = state.photos.filter((p) => p.id !== id);
  emit("photos");
  emit("pins");
}

export async function resetEverything() {
  const stores = Object.keys(STORES);
  for (const store of stores) await dbClear(store);
  state.songs = [];
  state.photos = [];
  state.playlists = [];
  state.settings = { ...DEFAULT_SETTINGS };
  const keepNative = {
    available: state.native.available,
    permission: state.native.permission,
  };
  state.native = { ...NATIVE_DEFAULT, ...keepNative };
  state.online = { ...ONLINE_AI_DEFAULT };
  applyTheme();
  emit("library");
  emit("photos");
  emit("playlists");
  emit("settings", state.settings);
}
