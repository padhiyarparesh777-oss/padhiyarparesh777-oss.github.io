// Reet Music — the photo engine: a new photo for every song, no repeats

import { state, photoById, dbGet, dbPut, dbDelete, emit } from "./store.js";
import { getPhotoFull, getPhotoThumb } from "./library.js";
import { shuffleArray, gradientFor, initialOf } from "./util.js";

let bgA;
let bgB;
let npA;
let npB;
let npArt;
let activeBg = 0;
let activeNp = 0;
let bag = [];
let lastPhotoId = null;
let currentPhoto = null;
let currentSongId = null;
let currentUrl = "";
let currentBackdropUrl = "";
let token = 0;
const pinCache = new Map();

export function initPhotos() {
  bgA = document.getElementById("bgPhotoA");
  bgB = document.getElementById("bgPhotoB");
  npA = document.getElementById("npPhotoA");
  npB = document.getElementById("npPhotoB");
  npArt = document.getElementById("npArtPhoto");
  resetBag();
}

function resetBag() {
  bag = shuffleArray(state.photos.map((p) => p.id));
  if (bag.length > 1 && bag[0] === lastPhotoId) {
    [bag[0], bag[bag.length - 1]] = [bag[bag.length - 1], bag[0]];
  }
}

function drawFromBag() {
  if (!state.photos.length) return null;
  if (!bag.length) resetBag();
  while (bag.length) {
    const id = bag.pop();
    const photo = photoById(id);
    if (photo) return photo;
  }
  return null;
}

export async function onTrack(song) {
  currentSongId = song?.id || null;
  const myToken = ++token;
  if (!song) return;

  let photo = null;
  let pinned = false;

  let pinId = pinCache.has(song.id) ? pinCache.get(song.id) : (await dbGet("pins", song.id))?.photoId;
  if (pinId && !photoById(pinId)) {
    pinId = null;
    pinCache.delete(song.id);
  }
  if (pinId) pinCache.set(song.id, pinId);

  if (pinId) {
    photo = photoById(pinId);
    pinned = !!photo;
  }
  if (!photo) photo = drawFromBag();

  if (myToken !== token) return;

  if (!photo) {
    showFallback(song);
    return;
  }
  await showPhoto(photo, song, pinned);
}

export async function showPhoto(photo, song, pinned = false) {
  if (!photo) return;
  // Full 1600px image only for the sharp artwork; the blurred scene/backdrop/
  // hero/mini all use the 420px thumb — far less decode + GPU texture memory.
  const [fullUrl, thumbUrl] = await Promise.all([
    getPhotoFull(photo.id).catch(() => ""),
    getPhotoThumb(photo.id).catch(() => ""),
  ]);
  const url = fullUrl || thumbUrl;
  if (!url) return;
  const backdropUrl = thumbUrl || url;

  lastPhotoId = photo.id;
  currentPhoto = photo;
  currentUrl = url;
  currentBackdropUrl = backdropUrl;

  // background: crossfade between two layers
  const bgLayer = activeBg === 0 ? bgA : bgB;
  const bgPrev = activeBg === 0 ? bgB : bgA;
  if (bgLayer) {
    bgLayer.style.backgroundImage = `url("${backdropUrl}")`;
    bgLayer.classList.add("is-on");
    bgPrev?.classList.remove("is-on");
    activeBg = 1 - activeBg;
  }

  // now playing backdrop
  const npLayer = activeNp === 0 ? npA : npB;
  const npPrev = activeNp === 0 ? npB : npA;
  if (npLayer) {
    npLayer.style.backgroundImage = `url("${backdropUrl}")`;
    npLayer.classList.add("is-on");
    npPrev?.classList.remove("is-on");
    activeNp = 1 - activeNp;
  }

  // sharp artwork
  if (npArt) {
    npArt.classList.remove("is-gradient");
    npArt.style.backgroundImage = `url("${url}")`;
    npArt.dataset.initial = "";
    npArt.dataset.photoId = photo.id;
  }

  emit("photo:change", {
    photo,
    url,
    backdropUrl,
    song,
    pinned,
    gradient: false,
    initial: "",
  });
}

function showFallback(song) {
  const gradient = gradientFor(`${song?.title || ""}${song?.artist || ""}`);
  const initial = initialOf(song?.title);
  currentPhoto = null;
  currentUrl = "";
  currentBackdropUrl = "";

  const bgLayer = activeBg === 0 ? bgA : bgB;
  const bgPrev = activeBg === 0 ? bgB : bgA;
  if (bgLayer) {
    bgLayer.style.backgroundImage = gradient;
    bgLayer.classList.add("is-on");
    bgPrev?.classList.remove("is-on");
    activeBg = 1 - activeBg;
  }
  const npLayer = activeNp === 0 ? npA : npB;
  const npPrev = activeNp === 0 ? npB : npA;
  if (npLayer) {
    npLayer.style.backgroundImage = gradient;
    npLayer.classList.add("is-on");
    npPrev?.classList.remove("is-on");
    activeNp = 1 - activeNp;
  }
  if (npArt) {
    npArt.classList.add("is-gradient");
    npArt.style.backgroundImage = gradient;
    npArt.dataset.initial = initial;
    npArt.dataset.photoId = "";
  }
  emit("photo:change", {
    photo: null,
    url: "",
    song,
    pinned: false,
    gradient: true,
    initial,
  });
}

export async function manualNext() {
  if (!state.photos.length) {
    emit("toast", { text: "Add photos to bring this screen to life" });
    return null;
  }
  const photo = drawFromBag();
  if (!photo) return null;
  const song = currentSongId ? state.songs.find((s) => s.id === currentSongId) : null;
  await showPhoto(photo, song, false);
  emit("toast", { text: "New photo" });
  return photo;
}

export async function pinPhoto(songId, photoId) {
  if (!songId || !photoId) return;
  await dbPut("pins", { songId, photoId });
  pinCache.set(songId, photoId);
  const photo = photoById(photoId);
  if (photo && songId === currentSongId) {
    await showPhoto(photo, state.songs.find((s) => s.id === songId), true);
  }
  emit("pins");
  emit("toast", { text: "Photo pinned to this song" });
}

export async function unpinPhoto(songId) {
  if (!songId) return;
  await dbDelete("pins", songId);
  pinCache.delete(songId);
  emit("pins");
  emit("toast", { text: "Photo unpinned — rotation back on" });
  if (songId === currentSongId) {
    const song = state.songs.find((s) => s.id === songId);
    if (song) await onTrack(song);
  }
}

export async function getPin(songId) {
  if (!songId) return null;
  if (pinCache.has(songId)) {
    const cached = pinCache.get(songId);
    if (cached && photoById(cached)) return cached;
    pinCache.delete(songId);
  }
  const row = await dbGet("pins", songId);
  const rawId = row?.photoId || null;
  const photoId = rawId && photoById(rawId) ? rawId : null;
  if (photoId) pinCache.set(songId, photoId);
  return photoId;
}

export function currentPhotoInfo() {
  return {
    photo: currentPhoto,
    url: currentUrl,
    backdropUrl: currentBackdropUrl,
    songId: currentSongId,
  };
}

export function onPhotosChanged() {
  resetBag();
}
