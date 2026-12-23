// Reet Music — Android phone-library bridge (auto-import + streaming)
//
// Inside the bundled Android app, MainActivity exposes `window.ReetNative`.
// It handles the runtime audio permission and scans MediaStore on a background
// thread. Songs are streamed straight from the phone library via
// https://appassets.androidplatform.net/__native/audio/<mediaId> (with Range
// support), so nothing is copied into IndexedDB and storage stays free.
// In a normal browser there is no bridge and every function is a safe no-op.

import { state, emit, dbPut, deleteSong, setSetting } from "./store.js";
import { uid, normalizeYear, yearFromText } from "./util.js";

export const NATIVE_ORIGIN = "https://appassets.androidplatform.net";
export const NATIVE_AUDIO_PREFIX = `${NATIVE_ORIGIN}/__native/audio/`;
export const NATIVE_ART_PREFIX = `${NATIVE_ORIGIN}/__native/art/`;

let nativeInited = false;
let activeScan = null;
let scanSeq = 0;
let lastResumeCheck = 0;

const artCache = new Map();
const artPending = new Map();

/* ------------------------------------------------------------------ */
/* bridge helpers                                                      */
/* ------------------------------------------------------------------ */

function getBridge() {
  if (typeof window === "undefined") return null;
  const bridge = window.ReetNative;
  if (!bridge) return null;
  return bridge;
}

export function isNativeAvailable() {
  if (state.native?.available) return true;
  const bridge = getBridge();
  if (!bridge) return false;
  try {
    if (typeof bridge.isAvailable === "function") return !!bridge.isAvailable();
    return typeof bridge.scanAudio === "function" || typeof bridge.hasAudioPermission === "function";
  } catch {
    return false;
  }
}

export function isNativeSong(song) {
  return !!(song && song.native === true && song.mediaId != null && String(song.mediaId) !== "");
}

export function nativeAudioUrl(mediaId) {
  return `${NATIVE_AUDIO_PREFIX}${encodeURIComponent(String(mediaId ?? ""))}`;
}

export function nativeArtUrl(song) {
  if (!isNativeSong(song)) return "";
  if (song.albumId) return `${NATIVE_ART_PREFIX}a${encodeURIComponent(String(song.albumId))}`;
  return `${NATIVE_ART_PREFIX}m${encodeURIComponent(String(song.mediaId))}`;
}

function hasPermissionNow(bridge) {
  try {
    return !!bridge.hasAudioPermission();
  } catch {
    return false;
  }
}

function getNativePermission() {
  return state.native?.permission || "unavailable";
}

export function nativeCount() {
  return state.songs.filter((s) => s && s.native === true).length;
}

export function blockedNativeList() {
  const list = state.settings.nativeBlocked;
  return Array.isArray(list) ? list.filter(Boolean).map(String) : [];
}

function mediaBlockKey(mediaId, size) {
  return `${String(mediaId)}|${Number(size) || 0}`;
}

/* ------------------------------------------------------------------ */
/* album art (probed once per album and cached)                        */
/* ------------------------------------------------------------------ */

export async function getNativeArtUrl(song) {
  if (!isNativeSong(song)) return "";
  const url = nativeArtUrl(song);
  if (!url) return "";
  const key = url;
  if (artCache.has(key)) return artCache.get(key);
  if (artPending.has(key)) return artPending.get(key);
  if (typeof Image === "undefined") return url;
  const probe = new Promise((resolve) => {
    let done = false;
    let img;
    const timer = setTimeout(() => {
      if (done) return;
      done = true;
      resolve("timeout");
    }, 1500);
    const finish = (value) => {
      if (done) return;
      done = true;
      clearTimeout(timer);
      try {
        img.onload = null;
        img.onerror = null;
      } catch {
        /* ignored */
      }
      resolve(value);
    };
    try {
      img = new Image();
      img.onload = () => finish(true);
      img.onerror = () => finish(false);
      img.src = url;
    } catch {
      finish(false);
    }
  })
    .then((result) => {
      if (result === true) {
        artCache.set(key, url);
        return url;
      }
      if (result === false) artCache.set(key, "");
      return "";
    })
    .finally(() => {
      artPending.delete(key);
    });
  artPending.set(key, probe);
  return probe;
}

/* ------------------------------------------------------------------ */
/* permission + lifecycle callbacks from MainActivity                  */
/* ------------------------------------------------------------------ */

async function handlePermission(granted, permanent) {
  const wasGranted = state.native.permission === "granted";
  state.native.permission = granted ? "granted" : permanent ? "permanent" : "denied";
  state.native.error = "";
  if (!granted) state.native.scanning = false;
  if (state.settings.nativePermissionAsked !== true) {
    try {
      await setSetting("nativePermissionAsked", true);
    } catch {
      /* in-memory flag still updated */
    }
  }
  emit("native");
  if (granted && !wasGranted) {
    syncPhoneSongs({ auto: true }).catch(() => {});
  } else if (granted && !activeScan && !state.native.scanning) {
    syncPhoneSongs({ auto: true }).catch(() => {});
  }
}

function handleResume() {
  const bridge = getBridge();
  if (!bridge || !state.native.available) return;
  const now = Date.now();
  if (now - lastResumeCheck < 800) return;
  lastResumeCheck = now;
  const granted = hasPermissionNow(bridge);
  if (granted) {
    if (state.native.permission !== "granted") {
      handlePermission(true, false);
    } else if (!state.native.scanning && !activeScan && now - (state.native.lastScanAt || 0) > 15000) {
      syncPhoneSongs({ auto: true }).catch(() => {});
    }
  } else if (state.native.permission === "granted") {
    // Access was revoked from Android settings while the app was in the background.
    state.native.permission = state.settings.nativePermissionAsked ? "denied" : "prompt";
    state.native.scanning = false;
    emit("native");
  }
}

export function initNative() {
  const bridge = getBridge();
  const available = isNativeAvailable();
  state.native.available = available;
  if (!available) {
    state.native.permission = "unavailable";
    state.native.blockedCount = blockedNativeList().length;
    return;
  }
  state.native.blockedCount = blockedNativeList().length;
  if (state.native.permission === "unavailable" || !state.native.permission) {
    const granted = hasPermissionNow(bridge);
    state.native.permission = granted
      ? "granted"
      : state.settings.nativePermissionAsked
        ? "denied"
        : "prompt";
  }
  if (typeof window !== "undefined") {
    window.__reetNative = {
      _permission: (granted, permanent) => {
        handlePermission(!!granted, !!permanent).catch(() => {});
      },
      _scanChunk: (id, chunk) => {
        if (!activeScan) return;
        const sid = String(id ?? "");
        if (activeScan.id && sid !== activeScan.id) return;
        if (!activeScan.id) activeScan.id = sid;
        activeScan.chunks.push(String(chunk ?? ""));
      },
      _scanDone: (id, count, error) => {
        handleScanDone(String(id ?? ""), count, error);
      },
      _resume: () => handleResume(),
      _ready: () => handleResume(),
    };
  }
  nativeInited = true;
}

/* ------------------------------------------------------------------ */
/* permission requests                                                 */
/* ------------------------------------------------------------------ */

export async function requestPhoneAccess() {
  if (!state.native.available) return false;
  const bridge = getBridge();
  if (!bridge) return false;
  if (hasPermissionNow(bridge)) {
    await handlePermission(true, false);
    return true;
  }
  if (state.native.scanning || activeScan) return true;
  state.native.permission = "asking";
  state.native.error = "";
  emit("native");
  try {
    if (typeof bridge.requestAudioPermission === "function") bridge.requestAudioPermission();
  } catch (err) {
    state.native.permission = "denied";
    state.native.error = "permission_request_failed";
    emit("native");
    return false;
  }
  return true;
}

export function openNativeSettings() {
  const bridge = getBridge();
  if (!bridge) return;
  try {
    if (typeof bridge.openAppSettings === "function") bridge.openAppSettings();
  } catch {
    /* ignored */
  }
}

export async function autoSyncNative(opts = {}) {
  if (!state.native.available) return null;
  if (state.native.scanning || activeScan) return null;
  if (state.native.permission === "granted") {
    return syncPhoneSongs({ auto: true, ...opts });
  }
  if (state.settings.nativePermissionAsked === true) return null;
  await requestPhoneAccess();
  return null;
}

export async function userSyncNative() {
  if (!state.native.available) return null;
  if (state.native.permission !== "granted") {
    await requestPhoneAccess();
    return null;
  }
  const summary = await syncPhoneSongs({ userInitiated: true });
  if (!summary) return null;
  if (summary.added === 0 && summary.removed === 0) {
    emit("toast", { text: "Phone library is up to date" });
  } else if (summary.added === 0 && summary.removed > 0) {
    emit("toast", { text: `Phone library synced · ${summary.removed} missing removed` });
  }
  return summary;
}

/* ------------------------------------------------------------------ */
/* scan                                                                */
/* ------------------------------------------------------------------ */

export function syncPhoneSongs(opts = {}) {
  if (!state.native.available) return Promise.resolve(null);
  if (state.native.permission !== "granted") return Promise.resolve(null);
  if (activeScan) return activeScan.promise;
  const bridge = getBridge();
  if (!bridge || typeof bridge.scanAudio !== "function") return Promise.resolve(null);

  state.native.scanning = true;
  state.native.error = "";
  emit("native");

  let resolveScan;
  const promise = new Promise((resolve) => {
    resolveScan = resolve;
  });
  const scan = { id: "", chunks: [], resolve: resolveScan, promise, opts };
  activeScan = scan;
  let id = "";
  try {
    id = String(bridge.scanAudio() ?? "");
  } catch (err) {
    activeScan = null;
    state.native.scanning = false;
    state.native.error = "scan_failed";
    emit("native");
    scan.resolve(null);
    return promise;
  }
  if (id) scan.id = id;
  else {
    activeScan = null;
    state.native.scanning = false;
    state.native.error = "scan_failed";
    emit("native");
    scan.resolve(null);
  }
  return promise;
}

function handleScanDone(id, count, error) {
  const scan = activeScan;
  if (!scan) return;
  if (scan.id && id && id !== scan.id) return;
  activeScan = null;
  (async () => {
    if (error) {
      state.native.scanning = false;
      state.native.error = String(error);
      if (String(error) === "permission") state.native.permission = "denied";
      emit("native");
      if (scan.opts?.userInitiated) emit("toast", { text: "Could not read phone songs — try again" });
      scan.resolve(null);
      return;
    }
    let list = [];
    try {
      const raw = scan.chunks.join("") || "[]";
      const parsed = JSON.parse(raw);
      list = Array.isArray(parsed) ? parsed : [];
    } catch (err) {
      state.native.scanning = false;
      state.native.error = "bad_scan";
      emit("native");
      scan.resolve(null);
      return;
    }
    let summary = null;
    try {
      summary = await applyNativeScan(list, scan.opts || {});
    } catch (err) {
      console.warn("[native] could not apply scan", err);
      state.native.scanning = false;
      state.native.error = "apply_failed";
      emit("native");
    }
    scan.resolve(summary);
  })();
}

function cleanText(value, fallback = "") {
  const text = String(value ?? "").replace(/\s+/g, " ").trim();
  if (!text || /^<unknown>$/i.test(text)) return fallback;
  return text;
}

function metadataFromScan(meta) {
  const mediaId = String(meta?.mediaId ?? "").trim();
  if (!mediaId) return null;
  const size = Math.max(0, Number(meta.size) || 0);
  // MediaStore reports DURATION in milliseconds; Reet Music stores seconds.
  const rawDuration = Number(meta.duration) || 0;
  const duration = rawDuration > 0 ? Math.round(rawDuration / 100) / 10 : 0;
  const fileName = cleanText(meta.fileName, `Track ${mediaId}`);
  const fallbackTitle = fileName.replace(/\.[a-z0-9]{2,5}$/i, "") || `Track ${mediaId}`;
  const title = cleanText(meta.title, fallbackTitle);
  const artist = cleanText(meta.artist, "Unknown artist");
  const album = cleanText(meta.album, "");
  const genre = cleanText(meta.genre, "");
  const year = normalizeYear(meta.year) || yearFromText(title, album, fileName) || null;
  const type = cleanText(meta.mime, "audio/mpeg");
  const albumId = meta.albumId != null && String(meta.albumId) !== "" && String(meta.albumId) !== "0"
    ? String(meta.albumId)
    : "";
  return {
    mediaId,
    albumId,
    title,
    artist,
    album,
    year,
    genre,
    duration,
    size,
    type,
    fileName,
    dateAdded: Number(meta.dateAdded) || 0,
    mediaKey: mediaBlockKey(mediaId, size),
  };
}

export async function applyNativeScan(list, opts = {}) {
  const rows = Array.isArray(list) ? list : [];
  const blocked = new Set(blockedNativeList());
  const seen = new Set();
  const existingNative = new Map();
  for (const song of state.songs) {
    if (song && song.native === true) existingNative.set(String(song.mediaId), song);
  }
  const manualKeys = new Set();
  for (const song of state.songs) {
    if (song && song.native !== true && song.fileName) {
      manualKeys.add(`${song.fileName}|${Number(song.size) || 0}`);
    }
  }

  const parsed = [];
  for (const raw of rows) {
    const meta = metadataFromScan(raw);
    if (!meta) continue;
    parsed.push(meta);
    seen.add(meta.mediaId);
  }

  let added = 0;
  let updated = 0;
  let skipped = 0;
  let removed = 0;
  let stamp = Date.now();

  for (const meta of parsed) {
    if (blocked.has(meta.mediaKey)) {
      skipped++;
      continue;
    }
    const existing = existingNative.get(meta.mediaId);
    if (existing) {
      const fields = ["title", "artist", "album", "duration", "size", "type", "fileName", "year", "genre", "albumId"];
      let dirty = false;
      for (const field of fields) {
        if (existing[field] !== meta[field]) {
          existing[field] = meta[field];
          dirty = true;
        }
      }
      const sig = `native|${meta.mediaId}|${meta.size}`;
      if (existing.sig !== sig) {
        existing.sig = sig;
        dirty = true;
      }
      if (existing.mediaKey !== meta.mediaKey) {
        existing.mediaKey = meta.mediaKey;
        dirty = true;
      }
      if (!existing.tagScanned) {
        existing.tagScanned = true;
        dirty = true;
      }
      if (dirty) {
        try {
          await dbPut("songs", existing);
        } catch {
          /* keep the in-memory update */
        }
        updated++;
      }
      continue;
    }
    if (manualKeys.has(`${meta.fileName}|${meta.size}`)) {
      skipped++;
      continue;
    }
    const song = {
      id: uid(),
      sig: `native|${meta.mediaId}|${meta.size}`,
      native: true,
      mediaId: meta.mediaId,
      mediaKey: meta.mediaKey,
      albumId: meta.albumId,
      title: meta.title,
      artist: meta.artist,
      album: meta.album,
      year: meta.year,
      genre: meta.genre,
      tagScanned: true,
      duration: meta.duration,
      fileName: meta.fileName,
      size: meta.size,
      type: meta.type,
      addedAt: stamp++,
      playCount: 0,
      lastPlayed: 0,
      favorite: false,
      demo: false,
    };
    try {
      await dbPut("songs", song);
    } catch (err) {
      console.warn("[native] could not save song", meta.title, err);
      continue;
    }
    state.songs.push(song);
    added++;
  }

  if (opts.prune !== false) {
    const stale = state.songs.filter((s) => s && s.native === true && !seen.has(String(s.mediaId)));
    for (const song of stale) {
      try {
        await deleteSong(song.id);
        removed++;
      } catch (err) {
        console.warn("[native] could not prune song", song.title, err);
      }
    }
  }

  state.native.scanning = false;
  state.native.permission = "granted";
  state.native.lastScanAt = Date.now();
  state.native.total = nativeCount();
  state.native.scanned = parsed.length;
  state.native.added = added;
  state.native.updated = updated;
  state.native.removed = removed;
  state.native.blockedCount = blocked.size;
  state.native.error = "";

  if (added || updated || removed) emit("library");
  emit("native");
  if (added > 0 && !opts.silent) {
    emit("toast", {
      text: `${added} song${added === 1 ? "" : "s"} auto-imported from your phone`,
    });
  }
  return { added, updated, removed, skipped, scanned: parsed.length, total: state.native.total };
}

/* ------------------------------------------------------------------ */
/* removed / ignored phone songs                                       */
/* ------------------------------------------------------------------ */

export async function blockNativeSong(song) {
  if (!isNativeSong(song)) return;
  const key = song.mediaKey || mediaBlockKey(song.mediaId, song.size);
  const list = blockedNativeList();
  if (list.includes(key)) return;
  list.push(key);
  const trimmed = list.slice(-3000);
  state.settings.nativeBlocked = trimmed;
  state.native.blockedCount = trimmed.length;
  try {
    await setSetting("nativeBlocked", trimmed);
  } catch {
    /* in-memory list still updated */
  }
  emit("native");
}

export async function unblockNativeSongs() {
  const wasEmpty = blockedNativeList().length === 0;
  state.settings.nativeBlocked = [];
  state.native.blockedCount = 0;
  if (!wasEmpty) {
    try {
      await setSetting("nativeBlocked", []);
    } catch {
      /* ignored */
    }
  }
  emit("native");
  if (state.native.available && state.native.permission === "granted") {
    const summary = await syncPhoneSongs({ userInitiated: true });
    if (summary) {
      emit("toast", {
        text: summary.added
          ? `${summary.added} phone song${summary.added === 1 ? "" : "s"} restored`
          : "Ignored songs restored · nothing new to import",
      });
    }
  }
}

/* ------------------------------------------------------------------ */
/* status text for UI                                                  */
/* ------------------------------------------------------------------ */

export function nativeStatusText() {
  const n = state.native;
  if (!n.available) return "Auto-import works in the Reet Music Android app";
  if (n.scanning) return "Scanning phone songs…";
  if (n.permission === "granted") {
    const count = nativeCount();
    if (n.error) return "Could not read phone songs — try Sync";
    return count
      ? `${count} phone song${count === 1 ? "" : "s"} auto-imported`
      : "Music access allowed · no songs found yet";
  }
  if (n.permission === "permanent") return "Music access is blocked in Android settings";
  if (n.permission === "denied") return "Music access denied · allow it to auto-import";
  if (n.permission === "asking") return "Waiting for music permission…";
  return "Allow music access to auto-import phone songs";
}

export function nativeActionForPermission() {
  const p = getNativePermission();
  if (p === "permanent") return "native-open-settings";
  if (p === "granted") return "native-sync";
  return "native-allow";
}

export function nativeActionLabel() {
  const n = state.native;
  if (n.scanning) return "Scanning…";
  if (n.permission === "granted") return "Sync";
  if (n.permission === "permanent") return "Open settings";
  if (n.permission === "asking") return "Waiting…";
  return "Allow";
}

export function resetNativeState() {
  activeScan = null;
  artCache.clear();
  artPending.clear();
  lastResumeCheck = 0;
  if (!state.native) return;
  state.native.scanning = false;
  state.native.total = 0;
  state.native.scanned = 0;
  state.native.added = 0;
  state.native.updated = 0;
  state.native.removed = 0;
  state.native.lastScanAt = 0;
  state.native.error = "";
  state.native.blockedCount = 0;
}

// Kept for future scan ids / debugging without changing the public surface.
export function nativeScanSeq() {
  return ++scanSeq;
}
