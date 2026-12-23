// Reet Music — Now Playing UI, queue, lyrics, sleep timer, ticker

import { state, songById, dbPut, emit, on } from "./store.js";
import { getArtUrl } from "./library.js";
import {
  getCurrent,
  isPlaying,
  toggle,
  next,
  prev,
  seekTo,
  seekRatio,
  getPosition,
  getDuration,
  setShuffle,
  cycleRepeat,
  isShuffled,
  getRepeat,
  setVolume,
  toggleMute,
  isMuted,
  getQueue,
  getIndex,
  getContextLabel,
  playAt,
  playNow,
  removeFromQueue,
  moveInQueue,
  clearQueue,
  setSleep,
  getSleep,
} from "./player.js";
import { currentPhotoInfo } from "./photos.js";
import { getLyrics, removeLyrics, activeLineIndex } from "./lyrics.js";
import {
  refs,
  ui,
  registerActions,
  openSheet,
  closeSheet,
  setSheetHead,
  runAction,
  toast,
  confirmDialog,
  hydrateMedia,
} from "./dom.js";
import { openSongMenu, openPhotoSheet } from "./sheets.js";
import {
  $,
  $$,
  esc,
  icon,
  gradientFor,
  fmtTime,
  clamp,
  vibrate,
  debounce,
} from "./util.js";

let npHistory = false;
let lastPct = -1;
let lastTimeLabel = "";
let lastDurLabel = "";
let tickId = 0;
let miniDown = null;
let artDown = null;
let lastArtTap = 0;

/* ------------------------------------------------------------------ */
/* now playing open / close                                             */
/* ------------------------------------------------------------------ */

export function openNP() {
  if (!getCurrent()) {
    if (!state.songs.length) {
      toast("Import songs first");
      return;
    }
    const last = songById(state.settings.lastSongId) || state.songs[0];
    playNow(last.id, null, "Your library");
  }
  refs.np.classList.add("is-open");
  refs.np.setAttribute("aria-hidden", "false");
  document.body.classList.add("np-open");
  if (refs.app) {
    refs.app.inert = true;
    refs.app.setAttribute("inert", "");
  }
  if (!npHistory) {
    history.pushState({ np: true }, "");
    npHistory = true;
  }
  if (getCurrent()) updateTrackUI(getCurrent());
}

export function closeNP(fromPop = false) {
  if (!refs.np.classList.contains("is-open")) return;
  refs.np.classList.remove("is-open");
  refs.np.setAttribute("aria-hidden", "true");
  document.body.classList.remove("np-open");
  if (refs.app) {
    refs.app.inert = false;
    refs.app.removeAttribute("inert");
  }
  if (npHistory && !fromPop) {
    npHistory = false;
    history.back();
  } else {
    npHistory = false;
  }
}

/* ------------------------------------------------------------------ */
/* rendering bits                                                       */
/* ------------------------------------------------------------------ */

function updateSource() {
  if (refs.npSource) refs.npSource.textContent = getContextLabel();
}

export function updateMini(song = getCurrent()) {
  document.body.classList.toggle("has-mini", !!song);
  if (!song) {
    refs.mini.hidden = true;
    refs.mini.setAttribute("aria-hidden", "true");
    return;
  }
  refs.mini.hidden = false;
  refs.mini.setAttribute("aria-hidden", "false");
  const info = currentPhotoInfo();
  const thumb = info.backdropUrl || info.url;
  if (info.songId === song.id && thumb) {
    refs.miniThumb.style.backgroundImage = `url("${thumb}")`;
  } else {
    refs.miniThumb.style.backgroundImage = gradientFor(song.id + song.title);
  }
  refs.miniTitle.textContent = song.title;
  refs.miniArtist.textContent = song.artist;
}

export function updateHero() {
  const hero = refs.view?.querySelector("[data-hero]");
  const song = getCurrent();
  if (!hero || !song) return;
  const info = currentPhotoInfo();
  const thumb = info.backdropUrl || info.url;
  const bg =
    info.songId === song.id && thumb
      ? `url("${thumb}")`
      : gradientFor(song.id + song.title);
  const bgEl = hero.querySelector("[data-hero-bg]");
  if (bgEl) bgEl.style.backgroundImage = bg;
  const title = hero.querySelector("[data-hero-title]");
  if (title) title.textContent = song.title;
  const sub = hero.querySelector("[data-hero-sub]");
  if (sub) sub.textContent = song.artist;
  const tag = hero.querySelector(".hero-tag");
  if (tag) tag.innerHTML = `${icon("wave")} Now playing`;
  const play = hero.querySelector(".hero-play");
  if (play) {
    play.innerHTML = icon(isPlaying() ? "pause" : "play");
    play.setAttribute("aria-label", isPlaying() ? "Pause" : "Play");
  }
}

export function syncPlayingRows() {
  const id = getCurrent()?.id || "";
  $$("[data-song-row]").forEach((row) => {
    row.classList.toggle("is-playing", row.dataset.songRow === id);
  });
}

export function updatePlayState() {
  const playing = isPlaying();
  refs.btnPlay.classList.toggle("is-playing", playing);
  refs.btnPlay.innerHTML = icon(playing ? "pause" : "play");
  refs.btnPlay.setAttribute("aria-label", playing ? "Pause" : "Play");
  refs.miniPlay.innerHTML = icon(playing ? "pause" : "play");
  refs.miniPlay.setAttribute("aria-label", playing ? "Pause" : "Play");
  const heroPlay = refs.view?.querySelector(".hero-play");
  if (heroPlay) {
    heroPlay.innerHTML = icon(playing ? "pause" : "play");
    heroPlay.setAttribute("aria-label", playing ? "Pause" : "Play");
  }
  wakeTicker();
}

export function updateModeUI() {
  refs.btnShuffle.classList.toggle("is-on", isShuffled());
  refs.btnShuffle.setAttribute("aria-pressed", String(isShuffled()));
  const repeat = getRepeat();
  refs.btnRepeat.classList.toggle("is-on", repeat !== "off");
  refs.btnRepeat.innerHTML = icon(repeat === "one" ? "repeat-one" : "repeat");
  refs.btnRepeat.setAttribute(
    "aria-label",
    repeat === "off" ? "Repeat off" : repeat === "all" ? "Repeat queue" : "Repeat one song"
  );
  if (refs.btnDrive) {
    const driveOn = state.settings.driveMode === true;
    refs.btnDrive.classList.toggle("is-on", driveOn);
    refs.btnDrive.setAttribute("aria-pressed", String(driveOn));
  }
}

export function updateVolumeUI() {
  const muted = isMuted();
  const raw = state.settings.volume ?? 0.9;
  const shown = muted ? 0 : Math.round(raw * 100);
  refs.volume.value = shown;
  refs.volume.style.setProperty("--fill", `${shown}%`);
  refs.volVal.textContent = shown;
  refs.btnMute.innerHTML = icon(shown === 0 ? "volume-x" : "volume");
  refs.btnMute.setAttribute("aria-label", shown === 0 ? "Unmute" : "Mute");
}

export function updateSleepLabel() {
  const sleep = getSleep();
  if (!refs.btnSleep) return;
  const label = refs.btnSleep.querySelector("span");
  refs.btnSleep.classList.toggle("is-on", !!sleep);
  if (!label) return;
  if (!sleep) {
    label.textContent = "Timer";
  } else if (sleep.endOfTrack) {
    label.textContent = "Song end";
  } else {
    const mins = Math.max(0, Math.ceil((sleep.endsAt - Date.now()) / 60000));
    label.textContent = mins >= 60 ? `${Math.floor(mins / 60)}h ${mins % 60}m` : `${mins}m`;
  }
}

export function updateTrackUI(song = getCurrent()) {
  updateMini(song);
  updatePlayState();
  syncPlayingRows();
  updateSource();
  updateHero();
  if (!song) {
    refs.npTitle.textContent = "Nothing playing";
    refs.npArtist.textContent = "Pick a song from your library";
    refs.tTotal.textContent = "0:00";
    refs.npFav.classList.remove("is-on");
    refs.npArtBadge.hidden = true;
    document.title = "Reet Music";
    return;
  }
  refs.npTitle.textContent = song.title;
  refs.npArtist.textContent = [song.artist, song.album].filter(Boolean).join(" · ");
  refs.npFav.classList.toggle("is-on", !!song.favorite);
  refs.npFav.setAttribute("aria-label", song.favorite ? "Remove from favourites" : "Add to favourites");
  refs.tTotal.textContent = fmtTime(song.duration);
  document.title = `${song.title} — Reet Music`;

  getArtUrl(song.id)
    .then((url) => {
      if (getCurrent()?.id !== song.id) return;
      if (url) {
        refs.npArtBadge.hidden = false;
        refs.npArtBadgeImg.src = url;
      } else {
        refs.npArtBadge.hidden = true;
        refs.npArtBadgeImg.removeAttribute("src");
      }
    })
    .catch(() => {});
}

async function favCurrent() {
  const song = getCurrent();
  if (!song) return;
  song.favorite = !song.favorite;
  await dbPut("songs", song);
  emit("song-updated", song);
  toast(song.favorite ? "Added to favourites" : "Removed from favourites");
  vibrate(10);
}

/* ------------------------------------------------------------------ */
/* ticker + seek                                                        */
/* ------------------------------------------------------------------ */

function ratioFromEvent(event) {
  const rect = refs.seekTrack.getBoundingClientRect();
  return clamp((event.clientX - rect.left) / rect.width, 0, 1);
}

function applySeekPreview() {
  const dur = getDuration() || 0;
  const ratio = ui.seekPreview ?? 0;
  refs.seekFill.style.width = `${ratio * 100}%`;
  refs.seekThumb.style.left = `${ratio * 100}%`;
  refs.tNow.textContent = fmtTime(ratio * dur);
  refs.seek.setAttribute("aria-valuenow", String(Math.round(ratio * 100)));
}

function syncProgress(pos, dur, force = false) {
  if (!ui.seekDrag) {
    const pct = dur ? Math.round((pos / dur) * 1000) / 10 : 0;
    if (force || pct !== lastPct) {
      lastPct = pct;
      refs.seekFill.style.width = `${pct}%`;
      refs.seekThumb.style.left = `${pct}%`;
      refs.miniProgress.style.width = `${pct}%`;
      refs.seek.setAttribute("aria-valuenow", String(Math.round(pct)));
    }
  }

  const tLabel = fmtTime(pos);
  if (force || tLabel !== lastTimeLabel) {
    lastTimeLabel = tLabel;
    refs.tNow.textContent = tLabel;
  }
  const dLabel = fmtTime(dur);
  if (force || dLabel !== lastDurLabel) {
    lastDurLabel = dLabel;
    refs.tTotal.textContent = dLabel;
  }

  if (ui.sheetType === "lyrics") updateLyricsHighlight(pos);
}

function tickerNeeded() {
  return !document.hidden && isPlaying();
}

// Only run the progress rAF loop while audio is actually playing.
// Paused, the screen goes completely idle (no per-frame JS work).
function tick() {
  tickId = 0;
  if (document.hidden) return;
  const dur = getDuration() || 0;
  const pos =
    ui.seekDrag && ui.seekPreview != null ? ui.seekPreview * dur : getPosition();
  syncProgress(pos, dur);
  if (tickerNeeded()) tickId = requestAnimationFrame(tick);
}

export function wakeTicker() {
  if (tickId || !tickerNeeded()) return;
  tickId = requestAnimationFrame(tick);
}

/* ------------------------------------------------------------------ */
/* queue sheet                                                          */
/* ------------------------------------------------------------------ */

function queueRowHTML(song, i, current) {
  return `<div class="queue-row${current ? " is-active" : ""}" data-index="${i}" data-action="queue-play" data-position="${i}">
    <span class="queue-handle" data-drag-handle aria-hidden="true">${icon("grip")}</span>
    <span class="queue-num">${i + 1}</span>
    <span class="queue-thumb" data-art="${song.id}" style="background-image:${gradientFor(song.id + song.title)}"></span>
    <div class="queue-meta">
      <div class="queue-title">${esc(song.title)}</div>
      <div class="queue-sub">${esc(song.artist)}</div>
    </div>
    <button class="queue-x" data-action="queue-remove" data-position="${i}" aria-label="Remove ${esc(song.title)} from queue">${icon("close")}</button>
  </div>`;
}

export function fillQueueSheet() {
  if (ui.sheetType !== "queue") return;
  const queue = getQueue();
  const currentId = getCurrent()?.id;
  const rows = queue
    .map((id, i) => {
      const song = songById(id);
      return song ? queueRowHTML(song, i, id === currentId) : "";
    })
    .join("");
  refs.sheetBody.innerHTML = `
    <div class="sheet-actions">
      <button class="btn btn-glass" data-action="queue-shuffle-toggle">${icon("shuffle")} ${isShuffled() ? "Shuffle on" : "Shuffle"}</button>
      <button class="btn btn-glass" data-action="clear-queue">${icon("trash")} Clear queue</button>
    </div>
    <div class="section-label" style="margin-top:2px"><span>Up next</span><span>${queue.length} song${queue.length === 1 ? "" : "s"} · drag ⠿ to reorder</span></div>
    <div class="queue-list" id="queueList">${rows || `<div class="empty glass-soft">${icon("queue")}<h3>Queue is empty</h3><p>Pick a song from your library.</p></div>`}</div>`;
  hydrateMedia(refs.sheetBody);
  setSheetHead("Queue", `${getContextLabel()} · ${queue.length} song${queue.length === 1 ? "" : "s"}`);
}

export function openQueueSheet() {
  openSheet({ type: "queue", title: "Queue", body: "" });
  fillQueueSheet();
}

function onQueueDown(event) {
  if (ui.sheetType !== "queue") return;
  const handle = event.target.closest("[data-drag-handle]");
  if (!handle) return;
  const row = handle.closest(".queue-row");
  if (!row) return;
  ui.drag = {
    row,
    from: Number(row.dataset.index),
    startY: event.clientY,
    dy: 0,
    h: row.offsetHeight + 2,
  };
  row.classList.add("is-dragging");
  try {
    handle.setPointerCapture(event.pointerId);
  } catch {
    /* ignored */
  }
  event.preventDefault();
}

function onQueueMove(event) {
  const d = ui.drag;
  if (!d) return;
  d.dy = event.clientY - d.startY;
  d.row.style.transform = `translateY(${d.dy}px)`;
  event.preventDefault();
}

function onQueueUp() {
  const d = ui.drag;
  if (!d) return;
  ui.drag = null;
  ui.suppressClickUntil = performance.now() + 250;
  const max = Math.max(0, getQueue().length - 1);
  const to = clamp(d.from + Math.round(d.dy / d.h), 0, max);
  d.row.classList.remove("is-dragging");
  d.row.style.transform = "";
  if (to !== d.from) moveInQueue(d.from, to);
}

/* ------------------------------------------------------------------ */
/* lyrics sheet                                                         */
/* ------------------------------------------------------------------ */

export async function openLyricsSheet() {
  const song = getCurrent();
  if (!song) {
    toast("Play a song first");
    return;
  }
  const record = await getLyrics(song.id);
  const actions = `<div class="sheet-actions" style="margin-top:4px${record ? "" : ";grid-template-columns:1fr"}">
      <button class="btn btn-glass" data-action="choose-lyrics">${icon("download")} ${record ? "Replace .lrc" : "Choose .lrc file"}</button>
      ${record ? `<button class="btn btn-danger" data-action="remove-lyrics">${icon("trash")} Remove</button>` : ""}
    </div>`;

  let body;
  if (!record) {
    body = `${actions}
      <div class="empty glass-soft" style="border-style:solid">
        ${icon("mic")}
        <h3>No lyrics for this song yet</h3>
        <p>Choose an .lrc file from your phone. Synced lines light up and scroll with the music — tap any line to jump there.</p>
      </div>`;
  } else {
    const lines = record.lines
      .map((line, i) => {
        if (record.synced && line.t >= 0) {
          return `<div class="lyric-line" data-action="lyric-seek" data-t="${line.t}" data-line="${i}">${esc(line.text)}</div>`;
        }
        return `<div class="lyric-line is-static" data-line="${i}">${esc(line.text)}</div>`;
      })
      .join("");
    body = `<div class="lyrics-box" id="lyricsBox">${lines}</div>${actions}`;
  }

  ui.lyrics = {
    songId: song.id,
    lines: record?.lines || [],
    synced: !!record?.synced,
    active: -1,
  };
  openSheet({
    type: "lyrics",
    title: "Lyrics",
    sub: record ? `${song.title} · ${record.synced ? "synced" : "plain text"}` : song.title,
    body,
    songId: song.id,
  });
  if (record?.synced) updateLyricsHighlight(getPosition(), true);
}

export function updateLyricsHighlight(pos, force = false) {
  const lyr = ui.lyrics;
  if (!lyr || !lyr.synced || ui.sheetType !== "lyrics") return;
  const idx = activeLineIndex(lyr.lines, pos);
  if (idx === lyr.active && !force) return;
  lyr.active = idx;
  const box = $("#lyricsBox");
  if (!box) return;
  box.querySelectorAll(".lyric-line").forEach((el, i) => {
    el.classList.toggle("is-active", i === idx);
    el.classList.toggle("is-past", i < idx);
  });
  if (idx < 0) return;
  const active = box.querySelector(".lyric-line.is-active");
  if (!active) return;
  const sRect = refs.sheetBody.getBoundingClientRect();
  const aRect = active.getBoundingClientRect();
  const target =
    refs.sheetBody.scrollTop + (aRect.top - sRect.top) - refs.sheetBody.clientHeight / 2 + aRect.height / 2;
  refs.sheetBody.scrollTo({ top: Math.max(0, target), behavior: force ? "auto" : "smooth" });
}

/* ------------------------------------------------------------------ */
/* sleep sheet                                                          */
/* ------------------------------------------------------------------ */

export function openSleepSheet() {
  const active = getSleep();
  const options = [
    ["off", "Off", "No timer", "moon"],
    ["15", "15 minutes", "Wind down soon", "timer"],
    ["30", "30 minutes", "Half an hour", "timer"],
    ["45", "45 minutes", "Relaxed evening", "timer"],
    ["60", "1 hour", "Long session", "timer"],
    ["end", "End of this song", "Fades out after the current song", "wave"],
  ];
  const body = `<div class="queue-list">${options
    .map(([value, title, sub, ico]) => {
      let on = false;
      if (value === "off") on = !active;
      else if (value === "end") on = !!active?.endOfTrack;
      else if (active && !active.endOfTrack) {
        const mins = Math.ceil((active.endsAt - Date.now()) / 60000);
        on = mins === Number(value) || (Number(value) === 60 && mins > 45 && mins <= 60);
      }
      return `<button class="option-row${on ? " is-active" : ""}" data-action="sleep-set" data-value="${value}">
        ${icon(ico)}
        <span class="opt-main">${title}<span class="opt-sub">${sub}</span></span>
        ${icon("check", "check")}
      </button>`;
    })
    .join("")}</div>
    <p class="sheet-hint">${icon("info")} The music gently fades out over 5 seconds and pauses.</p>`;
  openSheet({
    type: "sleep",
    title: "Sleep timer",
    sub: active ? "A timer is running — pick another or turn it off" : "Fade out and pause on time",
    body,
  });
}

/* ------------------------------------------------------------------ */
/* static bindings                                                      */
/* ------------------------------------------------------------------ */

export function initPlaying() {
  // transport
  refs.btnPlay.addEventListener("click", () => {
    vibrate(8);
    toggle();
  });
  refs.btnNext.addEventListener("click", () => {
    vibrate(8);
    next();
  });
  refs.btnPrev.addEventListener("click", () => {
    vibrate(8);
    prev();
  });
  refs.btnShuffle.addEventListener("click", () => {
    vibrate(8);
    setShuffle(!isShuffled());
  });
  refs.btnRepeat.addEventListener("click", () => {
    vibrate(8);
    cycleRepeat();
  });

  // now playing chrome
  refs.npClose.addEventListener("click", () => closeNP());
  refs.npMenu.addEventListener("click", () => {
    const song = getCurrent();
    if (song) openSongMenu(song.id);
  });
  refs.npFav.addEventListener("click", () => favCurrent());
  refs.btnQueue.addEventListener("click", () => openQueueSheet());
  refs.btnLyrics.addEventListener("click", () => openLyricsSheet());
  refs.btnPhoto.addEventListener("click", () => openPhotoSheet());
  refs.btnSleep.addEventListener("click", () => openSleepSheet());
  refs.btnDrive?.addEventListener("click", () => {
    vibrate(8);
    runAction("toggle-drive", {}, refs.btnDrive);
  });
  refs.btnMute.addEventListener("click", () => toggleMute());

  refs.volume.addEventListener("input", () => {
    setVolume(Number(refs.volume.value) / 100, false);
  });
  refs.volume.addEventListener("change", () => {
    setVolume(Number(refs.volume.value) / 100, true);
  });

  // mini player
  refs.mini.addEventListener("click", (event) => {
    if (event.target.closest("#miniPlay")) return;
    openNP();
  });
  refs.miniPlay.addEventListener("click", (event) => {
    event.stopPropagation();
    toggle();
  });
  refs.mini.addEventListener("pointerdown", (event) => {
    if (event.target.closest("#miniPlay")) return;
    miniDown = { y: event.clientY, x: event.clientX };
  });
  refs.mini.addEventListener("pointerup", (event) => {
    if (!miniDown) return;
    const dy = miniDown.y - event.clientY;
    miniDown = null;
    if (dy > 26) openNP();
  });

  // artwork gestures: swipe to skip, double tap to favourite
  refs.npArtWrap.addEventListener("pointerdown", (event) => {
    artDown = { x: event.clientX, y: event.clientY, t: performance.now() };
  });
  refs.npArtWrap.addEventListener("pointerup", (event) => {
    if (!artDown) return;
    const dx = event.clientX - artDown.x;
    const dt = performance.now() - artDown.t;
    artDown = null;
    if (dt > 700) return;
    if (Math.abs(dx) > 56) {
      if (dx < 0) next();
      else prev();
      return;
    }
    if (Math.abs(dx) < 16) {
      const now = performance.now();
      if (now - lastArtTap < 330) {
        lastArtTap = 0;
        favCurrent();
      } else {
        lastArtTap = now;
      }
    }
  });
  const hint = refs.npArtHint?.querySelector("span");
  if (hint) hint.textContent = "Swipe to skip · double-tap to favourite";

  // seek bar
  refs.seek.addEventListener("pointerdown", (event) => {
    event.preventDefault();
    ui.seekDrag = true;
    ui.seekPreview = ratioFromEvent(event);
    refs.seek.classList.add("is-drag");
    try {
      refs.seek.setPointerCapture(event.pointerId);
    } catch {
      /* ignored */
    }
    applySeekPreview();
  });
  refs.seek.addEventListener("pointermove", (event) => {
    if (!ui.seekDrag) return;
    ui.seekPreview = ratioFromEvent(event);
    applySeekPreview();
  });
  const endSeek = (event) => {
    if (!ui.seekDrag) return;
    ui.seekDrag = false;
    refs.seek.classList.remove("is-drag");
    const ratio = ratioFromEvent(event);
    ui.seekPreview = null;
    seekRatio(ratio);
    vibrate(6);
  };
  refs.seek.addEventListener("pointerup", endSeek);
  refs.seek.addEventListener("pointercancel", endSeek);
  refs.seek.addEventListener("keydown", (event) => {
    if (event.key === "ArrowRight") {
      event.preventDefault();
      seekTo(getPosition() + 5);
    } else if (event.key === "ArrowLeft") {
      event.preventDefault();
      seekTo(getPosition() - 5);
    } else if (event.key === "Home") {
      seekTo(0);
    } else if (event.key === "End") {
      seekTo(getDuration());
    }
  });

  // queue drag reorder
  refs.sheetBody.addEventListener("pointerdown", onQueueDown);
  refs.sheetBody.addEventListener("pointermove", onQueueMove);
  refs.sheetBody.addEventListener("pointerup", onQueueUp);
  refs.sheetBody.addEventListener("pointercancel", onQueueUp);

  // back button closes now playing
  window.addEventListener("popstate", () => {
    if (npHistory) closeNP(true);
  });

  // timeupdate / seeks refresh the time labels even while paused; wakeTicker
  // restarts the rAF loop only when playback starts.
  on("player:time", () => {
    if (ui.seekDrag) return;
    syncProgress(getPosition(), getDuration());
    wakeTicker();
  });

  document.addEventListener("visibilitychange", () => {
    if (!document.hidden) wakeTicker();
  });

  syncProgress(getPosition(), getDuration(), true);
  wakeTicker();
  updateVolumeUI();
  updateSleepLabel();
  updateModeUI();
  setInterval(updateSleepLabel, 20000);
}

/* ------------------------------------------------------------------ */
/* actions                                                              */
/* ------------------------------------------------------------------ */

registerActions({
  "open-np": () => openNP(),
  "close-np": () => closeNP(),
  "queue-play": (ds) => {
    closeSheet();
    playAt(Number(ds.position));
  },
  "queue-remove": (ds) => {
    removeFromQueue(Number(ds.position));
  },
  "queue-shuffle-toggle": () => {
    setShuffle(!isShuffled());
    fillQueueSheet();
  },
  "clear-queue": () => {
    clearQueue();
    toast("Queue cleared — keeping the current song");
  },
  "lyric-seek": (ds) => {
    seekTo(Number(ds.t));
    vibrate(6);
  },
  "choose-lyrics": () => {
    ui.pendingLyricsSongId = ui.sheetSongId || getCurrent()?.id;
    if (ui.pendingLyricsSongId) document.getElementById("fileLyrics")?.click();
  },
  "remove-lyrics": async () => {
    const songId = ui.sheetSongId || getCurrent()?.id;
    if (!songId) return;
    const ok = await confirmDialog("Remove lyrics?", "The lyric file for this song is removed from Reet Music.", "Remove");
    if (!ok) return;
    await removeLyrics(songId);
    toast("Lyrics removed");
    openLyricsSheet();
  },
  "sleep-set": (ds) => {
    const value = ds.value;
    if (value === "off") setSleep(0);
    else if (value === "end") setSleep("end");
    else setSleep(Number(value));
    closeSheet();
    updateSleepLabel();
  },
});
