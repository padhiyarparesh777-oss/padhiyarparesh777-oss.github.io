// Reet Music — audio engine (queue, shuffle, EQ, sleep timer, media session)

import {
  state,
  setSetting,
  songById,
  dbPut,
  emit,
  addHistory,
  trimHistory,
} from "./store.js";
import { getSongBlob, getArtUrl } from "./library.js";
import { isNativeSong, nativeAudioUrl } from "./native.js";
import { onTrack as photosOnTrack } from "./photos.js";
import {
  noteSkip,
  noteCompleted,
  findDriveReplacement,
  getDriveMoods,
} from "./ai.js";
import { clamp } from "./util.js";

const audio = new Audio();
audio.preload = "auto";
audio.crossOrigin = "anonymous";

let queue = [];
let index = -1;
let contextLabel = "Your library";
let shuffle = false;
let repeat = "off";
let bag = [];
let currentSong = null;
let currentUrl = "";
let loadToken = 0;
let atEnd = false;

let audioCtx = null;
let sourceNode = null;
let filters = [];
let masterGain = null;
let analyserNode = null;
let sleepTimer = null;
let sleepEndsAt = 0;
let sleepEndOfTrack = false;

export const EQ_FREQS = [60, 240, 1000, 4000, 12000];
export const EQ_LABELS = ["60", "240", "1k", "4k", "12k"];
export const EQ_PRESETS = {
  flat: [0, 0, 0, 0, 0],
  bass: [7, 3, 0, -1, 0],
  vocal: [-2, 0, 3, 4, 1],
  rock: [5, 2, -1, 3, 5],
  chill: [3, 1, 0, 1, -2],
};

/* ------------------------------------------------------------------ */
/* setup                                                               */
/* ------------------------------------------------------------------ */

export function initPlayer() {
  shuffle = !!state.settings.shuffle;
  repeat = state.settings.repeat || "off";
  audio.volume = clamp(state.settings.volume ?? 0.9, 0, 1);

  audio.addEventListener("play", () => {
    atEnd = false;
    emit("player:state", { playing: true });
    updatePlaybackState();
  });
  audio.addEventListener("pause", () => {
    emit("player:state", { playing: false });
    updatePlaybackState();
  });
  audio.addEventListener("timeupdate", () => {
    emit("player:time", { time: audio.currentTime, duration: audio.duration || 0 });
  });
  audio.addEventListener("loadedmetadata", () => {
    emit("player:time", { time: audio.currentTime, duration: audio.duration || 0 });
  });
  audio.addEventListener("ended", handleEnded);
  audio.addEventListener("error", () => {
    if (!currentSong) return;
    console.warn("Audio error", audio.error);
    emit("toast", {
      text: isNativeSong(currentSong)
        ? `Could not play ${currentSong.title} — file moved or unsupported`
        : `Could not play ${currentSong.title}`,
    });
  });

  if ("mediaSession" in navigator) {
    const ms = navigator.mediaSession;
    try {
      ms.setActionHandler("play", () => resume());
      ms.setActionHandler("pause", () => pause());
      ms.setActionHandler("nexttrack", () => next());
      ms.setActionHandler("previoustrack", () => prev());
      ms.setActionHandler("seekto", (d) => {
        if (typeof d.seekTime === "number") seekTo(d.seekTime);
      });
      ms.setActionHandler("seekbackward", () => seekBy(-10));
      ms.setActionHandler("seekforward", () => seekBy(10));
    } catch {
      /* unsupported */
    }
  }
}

/* ------------------------------------------------------------------ */
/* web audio graph                                                     */
/* ------------------------------------------------------------------ */

function ensureAudioGraph() {
  if (audioCtx) return;
  const AC = window.AudioContext || window.webkitAudioContext;
  if (!AC) return;
  try {
    audioCtx = new AC();
    sourceNode = audioCtx.createMediaElementSource(audio);
    filters = EQ_FREQS.map((freq, i) => {
      const node = audioCtx.createBiquadFilter();
      node.type = i === 0 ? "lowshelf" : i === EQ_FREQS.length - 1 ? "highshelf" : "peaking";
      node.frequency.value = freq;
      node.Q.value = 0.9;
      node.gain.value = state.settings.eqBands?.[i] || 0;
      return node;
    });
    masterGain = audioCtx.createGain();
    analyserNode = audioCtx.createAnalyser();
    analyserNode.fftSize = 256;
    analyserNode.smoothingTimeConstant = 0.82;

    let node = sourceNode;
    for (const filter of filters) {
      node.connect(filter);
      node = filter;
    }
    node.connect(masterGain);
    masterGain.connect(analyserNode);
    analyserNode.connect(audioCtx.destination);
    applyEq();
  } catch (err) {
    console.warn("Web Audio unavailable, using plain audio", err);
    audioCtx = null;
  }
}

export function getAnalyser() {
  return analyserNode;
}

function applyEq() {
  if (!filters.length) return;
  const bands = state.settings.eqBands || [0, 0, 0, 0, 0];
  const bass = state.settings.bass || 0;
  filters.forEach((filter, i) => {
    filter.gain.value = clamp((bands[i] || 0) + (i === 0 ? bass : 0), -12, 12);
  });
}

export function setEqBand(bandIndex, value, persist = true) {
  const bands = [...(state.settings.eqBands || [0, 0, 0, 0, 0])];
  bands[bandIndex] = clamp(Number(value) || 0, -12, 12);
  state.settings.eqBands = bands;
  state.settings.eqPreset = "custom";
  applyEq();
  if (!persist) return;
  setSetting("eqBands", bands);
  setSetting("eqPreset", "custom");
  emit("eq");
}

export function setBass(value, persist = true) {
  const bass = clamp(Number(value) || 0, -6, 12);
  state.settings.bass = bass;
  applyEq();
  if (!persist) return;
  setSetting("bass", bass);
  emit("eq");
}

export function setEqPreset(name) {
  const preset = EQ_PRESETS[name];
  if (!preset) return;
  state.settings.eqBands = [...preset];
  state.settings.eqPreset = name;
  applyEq();
  setSetting("eqBands", [...preset]);
  setSetting("eqPreset", name);
  emit("eq");
}

/* ------------------------------------------------------------------ */
/* playback core                                                       */
/* ------------------------------------------------------------------ */

export const isPlaying = () => !audio.paused && !audio.ended && !!currentSong;
export const getCurrent = () => currentSong;
export const getQueue = () => queue;
export const getIndex = () => index;
export const getContextLabel = () => contextLabel;
export const getPosition = () => audio.currentTime || 0;
export const getDuration = () =>
  Number.isFinite(audio.duration) && audio.duration > 0 ? audio.duration : currentSong?.duration || 0;
export const isShuffled = () => shuffle;
export const getRepeat = () => repeat;
export const isMuted = () => audio.muted;

export function getSleep() {
  if (sleepEndOfTrack) return { endOfTrack: true, endsAt: 0 };
  if (sleepEndsAt) return { endOfTrack: false, endsAt: sleepEndsAt };
  return null;
}

function persistQueue() {
  setSetting("lastQueue", queue);
  setSetting("lastIndex", index);
  if (currentSong) setSetting("lastSongId", currentSong.id);
}

async function playAudio() {
  ensureAudioGraph();
  if (audioCtx?.state === "suspended") {
    try {
      await audioCtx.resume();
    } catch {
      /* ignored */
    }
  }
  try {
    await audio.play();
  } catch (err) {
    console.warn("Playback blocked", err);
    emit("player:state", { playing: false });
  }
}

function recordEarlySkip() {
  const song = currentSong;
  if (!song || atEnd || audio.ended) return;
  const pos = Number(audio.currentTime) || 0;
  if (pos >= 30) return;
  const duration = getDuration();
  if (duration && pos >= duration - 1) return;
  noteSkip(song).catch(() => {});
  if (state.settings.driveMode) appendDriveReplacement();
}

// In Drive Mode the ride keeps going: add a fresh smart pick when the queue runs dry.
// 1) prefer a song that is not queued at all, 2) then avoid the last few tracks,
// 3) then recycle the best picks that are not currently being skipped.
function appendDriveReplacement() {
  if (!state.settings.driveMode || !state.songs.length) return false;
  const moods = getDriveMoods();
  let pick = findDriveReplacement(state.songs, queue, moods);
  if (!pick) {
    const recent = queue.slice(-5);
    if (currentSong && !recent.includes(currentSong.id)) recent.push(currentSong.id);
    pick = findDriveReplacement(state.songs, recent, moods);
  }
  if (!pick) pick = findDriveReplacement(state.songs, [], moods);
  if (!pick) return false;
  queue.push(pick);
  emit("queue");
  persistQueue();
  return true;
}

function leaveDriveModeFor(label) {
  if (!state.settings.driveMode || label === "Drive Mode") return;
  state.settings.driveMode = false;
  setSetting("driveMode", false).catch(() => {});
  emit("drive");
}

export async function playNow(songId, ids = null, label = "Your library") {
  leaveDriveModeFor(label);
  const source = (ids && ids.length ? ids : state.songs.map((s) => s.id)).filter((id) => songById(id));
  if (!source.length) return;
  let target = source.indexOf(songId);
  if (target === -1) {
    if (!songById(songId)) return;
    source.unshift(songId);
    target = 0;
  }
  queue = source;
  index = target;
  contextLabel = label;
  bag = shuffle ? shuffleBag(songId) : [];
  emit("queue");
  await loadCurrent(true);
}

export async function loadCurrent(autoplay, opts = {}) {
  const countPlay = opts.countPlay !== false;
  const song = songById(queue[index]);
  if (!song) return;
  const token = ++loadToken;
  currentSong = song;
  atEnd = false;

  emit("player:track-pending", song);

  let sourceUrl = "";
  if (isNativeSong(song)) {
    if (token !== loadToken) return;
    if (currentUrl) {
      URL.revokeObjectURL(currentUrl);
      currentUrl = "";
    }
    sourceUrl = nativeAudioUrl(song.mediaId);
  } else {
    const blob = await getSongBlob(song.id);
    if (token !== loadToken) return;
    if (!blob) {
      emit("toast", { text: "Audio file missing — re-import this song" });
      return;
    }
    if (currentUrl) URL.revokeObjectURL(currentUrl);
    currentUrl = URL.createObjectURL(blob);
    sourceUrl = currentUrl;
  }
  audio.src = sourceUrl;
  audio.currentTime = 0;

  // Restoring the last session should not inflate play counts or history.
  if (countPlay) {
    song.lastPlayed = Date.now();
    song.playCount = (song.playCount || 0) + 1;
    dbPut("songs", song).catch(() => {});
    addHistory(song.id).then(() => trimHistory(200)).catch(() => {});
  }

  photosOnTrack(song);
  updateMediaSession(song);
  persistQueue();
  emit("player:track", song);
  emit("player:time", { time: 0, duration: song.duration || 0 });

  if (autoplay) await playAudio();
}

function shuffleBag(excludeId) {
  const ids = queue.filter((id) => id !== excludeId);
  for (let i = ids.length - 1; i > 0; i--) {
    const j = Math.floor(Math.random() * (i + 1));
    [ids[i], ids[j]] = [ids[j], ids[i]];
  }
  return ids;
}

export async function toggle() {
  if (!currentSong) {
    const lastId = state.settings.lastSongId;
    const startId = lastId && songById(lastId) ? lastId : state.songs[0]?.id;
    if (startId) await playNow(startId, null, state.settings.driveMode ? "Drive Mode" : "Your library");
    return;
  }
  if (audio.paused) {
    if (atEnd || audio.ended) audio.currentTime = 0;
    await playAudio();
  } else {
    pause();
  }
}

export function pause() {
  audio.pause();
}

export async function resume() {
  if (!currentSong) return toggle();
  if (audio.paused) await playAudio();
}

function stopAtEnd() {
  atEnd = true;
  audio.pause();
  emit("player:state", { playing: false });
}

export async function next(auto = false) {
  if (!queue.length) return;
  if (!auto) recordEarlySkip();
  if (auto && repeat === "one") {
    audio.currentTime = 0;
    await playAudio();
    return;
  }

  if (shuffle) {
    if (!bag.length) {
      if (auto && repeat !== "all" && !state.settings.driveMode) {
        stopAtEnd();
        return;
      }
      if (state.settings.driveMode) appendDriveReplacement();
      bag = shuffleBag(currentSong?.id);
    }
    const nextId = bag.shift();
    const nextIndex = queue.indexOf(nextId);
    if (nextIndex >= 0) {
      index = nextIndex;
      await loadCurrent(true);
      return;
    }
  }

  let target = index + 1;
  if (target >= queue.length) {
    if (state.settings.driveMode && appendDriveReplacement()) target = index + 1;
    if (target >= queue.length) {
      if (auto && repeat !== "all") {
        stopAtEnd();
        return;
      }
      target = 0;
    }
  }
  index = target;
  await loadCurrent(true);
}

export async function prev() {
  if (!queue.length) return;
  if (audio.currentTime > 3) {
    seekTo(0);
    return;
  }
  let target = index - 1;
  if (target < 0) target = queue.length - 1;
  index = target;
  await loadCurrent(true);
}

export function seekTo(seconds) {
  const duration = getDuration();
  if (!duration) return;
  audio.currentTime = clamp(seconds, 0, duration);
  emit("player:time", { time: audio.currentTime, duration });
}

export async function playAt(position) {
  if (position < 0 || position >= queue.length) return;
  if (position !== index) recordEarlySkip();
  index = position;
  emit("queue");
  await loadCurrent(true);
}

export function seekRatio(ratio) {
  seekTo(clamp(ratio, 0, 1) * getDuration());
}

export function seekBy(delta) {
  seekTo(getPosition() + delta);
}

export function setVolume(value, persist = true) {
  const vol = clamp(Number(value) || 0, 0, 1);
  audio.volume = vol;
  audio.muted = vol === 0;
  state.settings.volume = vol;
  if (persist) setSetting("volume", vol);
  emit("volume", vol);
}

export function toggleMute() {
  audio.muted = !audio.muted;
  emit("volume", audio.muted ? 0 : audio.volume);
  return audio.muted;
}

export async function setShuffle(enabled) {
  shuffle = !!enabled;
  state.settings.shuffle = shuffle;
  bag = shuffle ? shuffleBag(currentSong?.id) : [];
  setSetting("shuffle", shuffle);
  emit("player:mode");
  emit("toast", { text: shuffle ? "Shuffle on" : "Shuffle off" });
}

export async function cycleRepeat() {
  repeat = repeat === "off" ? "all" : repeat === "all" ? "one" : "off";
  state.settings.repeat = repeat;
  setSetting("repeat", repeat);
  emit("player:mode");
  emit("toast", {
    text: repeat === "off" ? "Repeat off" : repeat === "all" ? "Repeat queue" : "Repeat one song",
  });
}

/* ------------------------------------------------------------------ */
/* queue editing                                                       */
/* ------------------------------------------------------------------ */

export function addToQueue(songId, playNext = false) {
  if (!songById(songId)) return;
  const existing = queue.indexOf(songId);
  if (existing >= 0) {
    if (!playNext) {
      emit("toast", { text: "Already in queue" });
      return;
    }
    queue.splice(existing, 1);
    if (existing < index) index--;
  }
  if (playNext) {
    const at = Math.max(0, index + 1);
    queue.splice(at, 0, songId);
    emit("toast", { text: "Playing next" });
  } else {
    queue.push(songId);
    emit("toast", { text: "Added to queue" });
  }
  emit("queue");
  persistQueue();
}

export async function removeFromQueue(position) {
  if (position < 0 || position >= queue.length) return;
  const wasCurrent = position === index;
  queue.splice(position, 1);
  if (position < index) index--;
  if (wasCurrent) {
    if (!queue.length) {
      audio.pause();
      audio.removeAttribute("src");
      currentSong = null;
      index = -1;
      emit("player:track", null);
      emit("queue");
      return;
    }
    index = Math.min(index, queue.length - 1);
    await loadCurrent(!audio.paused);
  }
  emit("queue");
  persistQueue();
}

export function moveInQueue(from, to) {
  if (from === to || from < 0 || to < 0 || from >= queue.length || to >= queue.length) return;
  const currentId = queue[index];
  const [item] = queue.splice(from, 1);
  queue.splice(to, 0, item);
  index = queue.indexOf(currentId);
  emit("queue");
  persistQueue();
}

export function clearQueue() {
  const currentId = currentSong?.id;
  queue = currentId ? [currentId] : [];
  index = currentId ? 0 : -1;
  bag = shuffle ? shuffleBag(currentId) : [];
  emit("queue");
  persistQueue();
}

/* ------------------------------------------------------------------ */
/* sleep timer                                                         */
/* ------------------------------------------------------------------ */

export function setSleep(minutes) {
  clearSleepTimer();
  if (minutes === "end") {
    sleepEndOfTrack = true;
    emit("sleep", { endOfTrack: true });
    emit("toast", { text: "Sleep timer: end of this song" });
    return;
  }
  if (!minutes || minutes <= 0) {
    emit("sleep", null);
    emit("toast", { text: "Sleep timer off" });
    return;
  }
  sleepEndsAt = Date.now() + minutes * 60000;
  sleepTimer = setTimeout(() => {
    sleepEndsAt = 0;
    sleepTimer = null;
    emit("sleep", null);
    fadeOutAndPause(5);
    emit("toast", { text: "Sleep timer finished — good night" });
  }, minutes * 60000);
  emit("sleep", { endsAt: sleepEndsAt });
  emit("toast", { text: `Sleep timer: ${minutes} min` });
}

function clearSleepTimer() {
  if (sleepTimer) clearTimeout(sleepTimer);
  sleepTimer = null;
  sleepEndsAt = 0;
  sleepEndOfTrack = false;
}

function handleEnded() {
  if (currentSong) noteCompleted(currentSong).catch(() => {});
  if (sleepEndOfTrack) {
    sleepEndOfTrack = false;
    emit("sleep", null);
    emit("toast", { text: "Sleep timer finished — good night" });
    return;
  }
  next(true);
}

function fadeOutAndPause(seconds) {
  ensureAudioGraph();
  if (masterGain && audioCtx) {
    const now = audioCtx.currentTime;
    masterGain.gain.cancelScheduledValues(now);
    masterGain.gain.setValueAtTime(Math.max(masterGain.gain.value, 0.0001), now);
    masterGain.gain.linearRampToValueAtTime(0.0001, now + seconds);
    setTimeout(() => {
      audio.pause();
      if (masterGain) masterGain.gain.value = 1;
    }, seconds * 1000 + 120);
  } else {
    const startVol = audio.volume;
    const steps = Math.max(1, Math.floor(seconds * 10));
    let step = 0;
    const timer = setInterval(() => {
      step++;
      audio.volume = Math.max(0, startVol * (1 - step / steps));
      if (step >= steps) {
        clearInterval(timer);
        audio.pause();
        audio.volume = startVol;
      }
    }, 100);
  }
}

/* ------------------------------------------------------------------ */
/* media session                                                       */
/* ------------------------------------------------------------------ */

function updateMediaSession(song) {
  if (!("mediaSession" in navigator) || !song) return;
  const meta = new MediaMetadata({
    title: song.title,
    artist: song.artist,
    album: song.album || "Reet Music",
  });
  navigator.mediaSession.metadata = meta;
  getArtUrl(song.id)
    .then((url) => {
      if (!url || currentSong?.id !== song.id) return;
      navigator.mediaSession.metadata = new MediaMetadata({
        title: song.title,
        artist: song.artist,
        album: song.album || "Reet Music",
        artwork: [{ src: url, sizes: "512x512", type: "image/jpeg" }],
      });
    })
    .catch(() => {});
  updatePlaybackState();
}

function updatePlaybackState() {
  if (!("mediaSession" in navigator)) return;
  navigator.mediaSession.playbackState = isPlaying() ? "playing" : "paused";
}

/* ------------------------------------------------------------------ */
/* restore                                                             */
/* ------------------------------------------------------------------ */

export async function restoreLast() {
  if (!state.songs.length) return;
  const saved = (state.settings.lastQueue || []).filter((id) => songById(id));
  const list = saved.length ? saved : state.songs.map((s) => s.id);
  let idx = Number(state.settings.lastIndex);
  if (!Number.isInteger(idx) || idx < 0 || idx >= list.length || list[idx] !== state.settings.lastSongId) {
    idx = list.indexOf(state.settings.lastSongId);
  }
  if (idx < 0) idx = 0;
  queue = list;
  index = idx;
  contextLabel = state.settings.driveMode ? "Drive Mode" : "Your library";
  bag = shuffle ? shuffleBag(list[idx]) : [];
  emit("queue");
  await loadCurrent(false, { countPlay: false });
}
