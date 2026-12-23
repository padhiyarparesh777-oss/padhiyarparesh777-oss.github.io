// Reet Music — importing songs & photos, media URLs

import {
  state,
  emit,
  dbGet,
  dbPut,
  songById,
  photoById,
} from "./store.js";
import { readTags, parseFilename } from "./tags.js";
import { getNativeArtUrl, isNativeSong } from "./native.js";
import { uid, cachedUrl, revokeCachedUrl, shuffleArray, normalizeYear, yearFromText } from "./util.js";

const MAX_PHOTOS = 300;
const FULL_EDGE = 1600;
const THUMB_EDGE = 420;

const artUrls = new Map();
const thumbUrls = new Map();
const fullUrls = new Map();

/* ------------------------------------------------------------------ */
/* progress                                                            */
/* ------------------------------------------------------------------ */

function setImporting(patch) {
  state.importing = patch ? { ...patch } : null;
  emit("import", state.importing);
}

/* ------------------------------------------------------------------ */
/* songs                                                               */
/* ------------------------------------------------------------------ */

function probeDuration(blob) {
  return new Promise((resolve) => {
    const url = URL.createObjectURL(blob);
    const audio = new Audio();
    let settled = false;
    const finish = (value) => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      audio.removeAttribute("src");
      audio.load();
      URL.revokeObjectURL(url);
      resolve(value);
    };
    const timer = setTimeout(() => finish(0), 8000);
    audio.preload = "metadata";
    audio.onloadedmetadata = () =>
      finish(Number.isFinite(audio.duration) ? audio.duration : 0);
    audio.onerror = () => finish(0);
    audio.src = url;
  });
}

async function buildSong(file, meta) {
  const tags = meta ? {} : await readTags(file);
  const fallback = parseFilename(file.name);
  const title = meta?.title || tags.title || fallback.title;
  const artist = meta?.artist || tags.artist || fallback.artist || "Unknown artist";
  const album = meta?.album || tags.album || "";
  const duration = meta?.duration || (await probeDuration(file));
  const id = uid();
  // Year: trust embedded tags / supplied meta first, then look in title, album, filename.
  const year =
    normalizeYear(meta?.year) ||
    normalizeYear(tags.year) ||
    yearFromText(title, album, fallback.title, file.name);
  const genre = String(meta?.genre || tags.genre || "").replace(/\s+/g, " ").trim();

  const song = {
    id,
    sig: `${file.name}|${file.size}`,
    title: title.trim(),
    artist: artist.trim(),
    album: album.trim(),
    year,
    genre,
    tagScanned: true,
    duration,
    fileName: file.name,
    size: file.size,
    type: file.type || "audio/mpeg",
    addedAt: Date.now(),
    playCount: 0,
    lastPlayed: 0,
    favorite: false,
    demo: !!meta?.demo,
  };

  await dbPut("songFiles", { id, blob: file });
  const artBlob = meta?.art || tags.art;
  if (artBlob) await dbPut("songArt", { id, blob: artBlob });
  await dbPut("songs", song);
  state.songs.push(song);
  return song;
}

export async function importSongs(fileList, opts = {}) {
  const files = Array.from(fileList || []).filter(Boolean);
  if (!files.length) return [];

  const added = [];
  let skipped = 0;
  setImporting({ type: "songs", done: 0, total: files.length, label: "Reading songs…" });

  for (let i = 0; i < files.length; i++) {
    const file = files[i];
    const sig = `${file.name}|${file.size}`;
    if (
      state.songs.some(
        (s) =>
          s.sig === sig ||
          (s.native === true && s.fileName === file.name && Number(s.size) === file.size)
      )
    ) {
      skipped++;
      setImporting({
        type: "songs",
        done: i + 1,
        total: files.length,
        label: `Skipped duplicate: ${file.name}`,
      });
      continue;
    }
    setImporting({
      type: "songs",
      done: i,
      total: files.length,
      label: `Reading ${file.name}`,
    });
    try {
      const song = await buildSong(file, opts.metaFor ? opts.metaFor(file) : null);
      added.push(song);
    } catch (err) {
      console.warn("Could not import", file.name, err);
    }
    setImporting({
      type: "songs",
      done: i + 1,
      total: files.length,
      label: `Imported ${i + 1} of ${files.length}`,
    });
    emit("library");
  }

  setImporting(null);
  emit("library");
  if (added.length) {
    emit("toast", {
      text: `${added.length} song${added.length > 1 ? "s" : ""} added${skipped ? ` · ${skipped} duplicate skipped` : ""}`,
    });
  } else if (skipped) {
    emit("toast", { text: "Those songs are already in your library" });
  }
  return added;
}

/* ------------------------------------------------------------------ */
/* background metadata scan for songs saved before year/genre existed  */
/* ------------------------------------------------------------------ */

let enriching = null;

export function songsNeedingEnrichment() {
  return state.songs.filter((s) => !s.native && !s.tagScanned && (s.year == null || !s.genre));
}

export function enrichSongMetadata() {
  if (enriching) return enriching;
  enriching = (async () => {
    const pending = songsNeedingEnrichment();
    if (!pending.length) return 0;
    let changed = 0;
    const total = pending.length;
    emit("enrich", { done: 0, total });
    for (let i = 0; i < pending.length; i++) {
      const song = pending[i];
      if (!songById(song.id)) continue;
      let dirty = false;
      try {
        const blob = await getSongBlob(song.id);
        if (blob) {
          const file =
            typeof File !== "undefined" && blob instanceof File
              ? blob
              : new File([blob], song.fileName || "track", {
                  type: song.type || blob.type || "audio/mpeg",
                });
          const tags = await readTags(file);
          const year =
            normalizeYear(song.year) ||
            normalizeYear(tags.year) ||
            yearFromText(song.title, song.album, song.fileName || "");
          const genre = String(song.genre || tags.genre || "").replace(/\s+/g, " ").trim();
          if (year && song.year !== year) {
            song.year = year;
            dirty = true;
          }
          if (genre && song.genre !== genre) {
            song.genre = genre;
            dirty = true;
          }
        }
      } catch (err) {
        console.warn("Could not scan tags for", song.title, err);
      }
      if (!song.tagScanned) {
        song.tagScanned = true;
        dirty = true;
      }
      if (dirty) {
        try {
          await dbPut("songs", song);
        } catch {
          /* keep the in-memory value even if storage is busy */
        }
        changed++;
      }
      emit("enrich", { done: i + 1, total });
    }
    if (changed) emit("ai:update");
    return changed;
  })().finally(() => {
    enriching = null;
  });
  return enriching;
}

/* ------------------------------------------------------------------ */
/* photos                                                              */
/* ------------------------------------------------------------------ */

function canvasToBlob(canvas, type, quality) {
  return new Promise((resolve) => {
    canvas.toBlob((blob) => resolve(blob), type, quality);
  });
}

async function loadBitmap(file) {
  try {
    return await createImageBitmap(file, { imageOrientation: "from-image" });
  } catch {
    return await new Promise((resolve, reject) => {
      const url = URL.createObjectURL(file);
      const img = new Image();
      img.onload = () => {
        URL.revokeObjectURL(url);
        resolve(img);
      };
      img.onerror = (e) => {
        URL.revokeObjectURL(url);
        reject(e);
      };
      img.src = url;
    });
  }
}

async function compressPhoto(file) {
  const bitmap = await loadBitmap(file);
  const w = bitmap.width || bitmap.naturalWidth;
  const h = bitmap.height || bitmap.naturalHeight;
  if (!w || !h) throw new Error("Invalid image");

  const scale = Math.min(1, FULL_EDGE / Math.max(w, h));
  const fw = Math.max(1, Math.round(w * scale));
  const fh = Math.max(1, Math.round(h * scale));

  const fullCanvas = document.createElement("canvas");
  fullCanvas.width = fw;
  fullCanvas.height = fh;
  const fctx = fullCanvas.getContext("2d");
  fctx.imageSmoothingQuality = "high";
  fctx.drawImage(bitmap, 0, 0, fw, fh);

  const tScale = Math.min(1, THUMB_EDGE / Math.max(fw, fh));
  const tw = Math.max(1, Math.round(fw * tScale));
  const th = Math.max(1, Math.round(fh * tScale));
  const thumbCanvas = document.createElement("canvas");
  thumbCanvas.width = tw;
  thumbCanvas.height = th;
  const tctx = thumbCanvas.getContext("2d");
  tctx.imageSmoothingQuality = "high";
  tctx.drawImage(fullCanvas, 0, 0, tw, th);

  const full =
    (await canvasToBlob(fullCanvas, "image/jpeg", 0.85)) ||
    (await canvasToBlob(fullCanvas, "image/webp", 0.85));
  const thumb =
    (await canvasToBlob(thumbCanvas, "image/webp", 0.78)) ||
    (await canvasToBlob(thumbCanvas, "image/jpeg", 0.78));

  if (bitmap.close) bitmap.close();
  if (!full || !thumb) throw new Error("Could not encode image");
  return { full, thumb, width: fw, height: fh };
}

export async function importPhotos(fileList, opts = {}) {
  const files = Array.from(fileList || []).filter(Boolean);
  if (!files.length) return [];

  const added = [];
  const room = Math.max(0, MAX_PHOTOS - state.photos.length);
  const batch = files.slice(0, room);

  setImporting({ type: "photos", done: 0, total: batch.length, label: "Optimising photos…" });
  for (let i = 0; i < batch.length; i++) {
    const file = batch[i];
    setImporting({
      type: "photos",
      done: i,
      total: batch.length,
      label: `Photo ${i + 1} of ${batch.length}`,
    });
    try {
      const { full, thumb, width, height } = await compressPhoto(file);
      const photo = {
        id: uid(),
        name: file.name || `Photo ${i + 1}`,
        width,
        height,
        size: full.size,
        addedAt: Date.now(),
      };
      await dbPut("photoFiles", { id: photo.id, blob: full });
      await dbPut("photoThumbs", { id: photo.id, blob: thumb });
      await dbPut("photos", photo);
      state.photos.push(photo);
      added.push(photo);
    } catch (err) {
      console.warn("Could not import photo", file.name, err);
    }
    setImporting({
      type: "photos",
      done: i + 1,
      total: batch.length,
      label: `Photo ${i + 1} of ${batch.length}`,
    });
    emit("photos");
  }
  setImporting(null);
  emit("photos");
  if (added.length) {
    emit("toast", {
      text: `${added.length} photo${added.length > 1 ? "s" : ""} added`,
    });
  }
  if (files.length > room) {
    emit("toast", { text: `Photo limit reached (${MAX_PHOTOS})` });
  }
  return added;
}

export async function importDemoPhotoFromUrl(url) {
  const res = await fetch(url);
  if (!res.ok) throw new Error(`Missing ${url}`);
  const blob = await res.blob();
  const href = typeof url === "string" ? url : String(url);
  const name = href.split("?")[0].split("/").pop() || "photo.jpg";
  const file = new File([blob], name, { type: blob.type });
  const [photo] = await importPhotos([file]);
  return photo;
}

/* ------------------------------------------------------------------ */
/* demo library                                                        */
/* ------------------------------------------------------------------ */

export async function seedDemo() {
  const base = new URL("../assets/demo/", import.meta.url);
  const res = await fetch(new URL("demo.json", base));
  if (!res.ok) throw new Error("Demo data not found");
  const data = await res.json();

  setImporting({ type: "demo", done: 0, total: data.songs.length, label: "Preparing demo…" });

  for (let i = 0; i < data.songs.length; i++) {
    const item = data.songs[i];
    if (state.songs.some((s) => s.demo && s.title === item.title)) continue;
    const audioRes = await fetch(new URL(item.file, base));
    if (!audioRes.ok) continue;
    const audioBlob = await audioRes.blob();
    const file = new File([audioBlob], item.file, { type: audioBlob.type || "audio/mpeg" });
    let art = null;
    if (item.art) {
      const artRes = await fetch(new URL(item.art, base));
      if (artRes.ok) art = await artRes.blob();
    }
    const meta = { ...item, art, demo: true, duration: 28 };
    delete meta.file;
    try {
      await buildSong(file, meta);
    } catch (err) {
      console.warn("Demo song failed", item.title, err);
    }
    setImporting({
      type: "demo",
      done: i + 1,
      total: data.songs.length,
      label: `Adding ${item.title}`,
    });
    emit("library");
  }

  for (let i = 0; i < data.photos.length; i++) {
    setImporting({
      type: "demo",
      done: i,
      total: data.photos.length,
      label: `Adding photo ${i + 1} of ${data.photos.length}`,
    });
    try {
      await importDemoPhotoFromUrl(new URL(data.photos[i], base));
    } catch (err) {
      console.warn("Demo photo failed", data.photos[i], err);
    }
  }

  setImporting(null);
  emit("library");
  emit("photos");
  emit("toast", { text: "Demo library ready — press play" });
}

/* ------------------------------------------------------------------ */
/* media urls                                                          */
/* ------------------------------------------------------------------ */

export async function getArtUrl(songId) {
  if (artUrls.has(songId)) return artUrls.get(songId);
  const song = songById(songId);
  if (isNativeSong(song)) {
    const nativeUrl = await getNativeArtUrl(song);
    if (nativeUrl) artUrls.set(songId, nativeUrl);
    return nativeUrl || "";
  }
  const row = await dbGet("songArt", songId);
  if (!row?.blob) return "";
  const url = cachedUrl(`art:${songId}`, row.blob);
  artUrls.set(songId, url);
  return url;
}

export async function getPhotoThumb(photoId) {
  if (thumbUrls.has(photoId)) return thumbUrls.get(photoId);
  const row = await dbGet("photoThumbs", photoId);
  if (!row?.blob) return "";
  const url = cachedUrl(`thumb:${photoId}`, row.blob);
  thumbUrls.set(photoId, url);
  return url;
}

export async function getPhotoFull(photoId) {
  if (fullUrls.has(photoId)) return fullUrls.get(photoId);
  const row = await dbGet("photoFiles", photoId);
  if (!row?.blob) return "";
  const url = cachedUrl(`photo:${photoId}`, row.blob);
  fullUrls.set(photoId, url);
  return url;
}

export function forgetPhotoUrls(photoId) {
  thumbUrls.delete(photoId);
  fullUrls.delete(photoId);
  revokeCachedUrl(`thumb:${photoId}`);
  revokeCachedUrl(`photo:${photoId}`);
}

export function forgetArtUrl(songId) {
  artUrls.delete(songId);
  revokeCachedUrl(`art:${songId}`);
}

export async function getSongBlob(songId) {
  const row = await dbGet("songFiles", songId);
  return row?.blob || null;
}

export function photosShuffled() {
  return shuffleArray(state.photos.map((p) => p.id));
}

export function songCount() {
  return state.songs.length;
}

export function photoCount() {
  return state.photos.length;
}

export function photoLimit() {
  return MAX_PHOTOS;
}

export function songExists(id) {
  return !!songById(id);
}

export function photoExists(id) {
  return !!photoById(id);
}
