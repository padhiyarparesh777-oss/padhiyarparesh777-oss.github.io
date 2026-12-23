// Reet Music — UI controller: delegation, events, imports, shortcuts, gestures

import { state, on, photoById, requestPersistence } from "./store.js";
import { importSongs, importPhotos, forgetArtUrl } from "./library.js";
import {
  getCurrent,
  toggle,
  next,
  prev,
  seekBy,
  toggleMute,
  getPosition,
  getQueue,
  removeFromQueue,
  setEqBand,
  setBass,
} from "./player.js";
import {
  onTrack as photosOnTrack,
  currentPhotoInfo,
  pinPhoto,
} from "./photos.js";
import { saveLyrics } from "./lyrics.js";
import {
  ui,
  refs,
  cacheRefs,
  buildImportBar,
  updateImportBar,
  runAction,
  toast,
  closeSheet,
  closeDialog,
  submitDialog,
} from "./dom.js";
import {
  closePhotoViewer,
  pinFromViewer,
  deleteViewerPhoto,
  updateViewerPinLabel,
  openPhotoSheet,
} from "./sheets.js";
import {
  initPlaying,
  closeNP,
  updateTrackUI,
  updatePlayState,
  updateModeUI,
  updateVolumeUI,
  updateSleepLabel,
  updateHero,
  updateMini,
  fillQueueSheet,
  openLyricsSheet,
  updateLyricsHighlight,
} from "./playing.js";
import { renderRoute, refreshView, refreshEqUI } from "./views.js";
import { $, $$, debounce, vibrate } from "./util.js";

/* ------------------------------------------------------------------ */
/* helpers                                                               */
/* ------------------------------------------------------------------ */

function dbText(v) {
  return `${v > 0 ? "+" : ""}${v}`;
}

function paintFill(input, pct) {
  input.style.setProperty("--fill", `${pct}%`);
}

const scheduleRoute = debounce(() => {
  if (state.ready) renderRoute();
}, 70);

/* ------------------------------------------------------------------ */
/* delegated clicks                                                      */
/* ------------------------------------------------------------------ */

function onClick(event) {
  const target = event.target instanceof Element ? event.target : null;
  if (!target) return;

  if (target.closest("[data-close-sheet]")) {
    closeSheet();
    return;
  }

  const el = target.closest("[data-action]");
  if (!el || el.disabled) return;

  // a drag reorder on the queue ends with a click on a row — ignore it
  if (
    performance.now() < ui.suppressClickUntil &&
    el.closest(".queue-row")
  ) {
    return;
  }

  runAction(el.dataset.action, el.dataset, el, event);
}

function bindClickDelegation() {
  document.addEventListener("click", onClick);

  $("#btnSearch")?.addEventListener("click", focusSearch);

  refs.tabbar?.addEventListener("click", (event) => {
    const tab = event.target.closest(".tab");
    if (!tab) return;
    if (tab.dataset.nav === state.view) {
      window.scrollTo({ top: 0, behavior: "smooth" });
      if (state.view === "library") {
        state.search = "";
        const input = $("#libSearch");
        if (input) {
          input.value = "";
          input.blur();
        }
        refreshView();
      }
    }
  });
}

function focusSearch() {
  const input = $("#libSearch");
  if (state.view === "library" && input) {
    input.focus({ preventScroll: true });
    input.scrollIntoView({ block: "center", behavior: "smooth" });
    return;
  }
  state.focusSearch = true;
  if (location.hash === "#library") renderRoute();
  else location.hash = "#library";
}

/* ------------------------------------------------------------------ */
/* dialogs + photo viewer                                                */
/* ------------------------------------------------------------------ */

function bindDialogs() {
  refs.dialogOk?.addEventListener("click", () => submitDialog());
  refs.dialogCancel?.addEventListener("click", () => closeDialog(false));
  refs.dialogHost?.addEventListener("click", (event) => {
    if (event.target.closest("[data-dialog-cancel]")) closeDialog(false);
  });
}

function bindViewer() {
  refs.pvClose?.addEventListener("click", () => closePhotoViewer());
  refs.pvPin?.addEventListener("click", () => {
    vibrate(8);
    pinFromViewer();
  });
  refs.pvDelete?.addEventListener("click", () => deleteViewerPhoto());
  refs.viewer?.addEventListener("click", (event) => {
    if (event.target === refs.viewer) closePhotoViewer();
  });
}

/* ------------------------------------------------------------------ */
/* file imports                                                          */
/* ------------------------------------------------------------------ */

function bindFileInput(id, handler) {
  const input = document.getElementById(id);
  if (!input) return;
  input.addEventListener("change", async () => {
    const files = Array.from(input.files || []);
    input.value = "";
    if (!files.length) return;
    try {
      await handler(files);
    } catch (err) {
      console.error(`[${id}]`, err);
      toast("Could not import — try again");
    }
  });
}

async function onSongsPicked(files) {
  const added = await importSongs(files);
  if (added.length) requestPersistence();
}

async function onPhotosPicked(files) {
  const added = await importPhotos(files);
  if (added.length) requestPersistence();
}

async function onLyricsPicked(files) {
  const file = files[0];
  const songId = ui.pendingLyricsSongId || ui.sheetSongId || getCurrent()?.id;
  ui.pendingLyricsSongId = null;
  if (!songId) {
    toast("Play a song first");
    return;
  }
  const text = await file.text();
  try {
    const record = await saveLyrics(songId, text, file.name);
    toast(record.synced ? "Synced lyrics added" : "Lyrics added");
  } catch (err) {
    toast(err?.message || "No lyrics found in that file");
    return;
  }
  if (ui.sheetType === "lyrics" && getCurrent()?.id === songId) {
    await openLyricsSheet();
  }
}

async function onPhotoOnePicked(files) {
  const songId = ui.pendingPinSongId;
  ui.pendingPinSongId = null;
  const added = await importPhotos(files.slice(0, 1));
  requestPersistence();
  const photo = added[0];
  if (photo && songId) {
    await pinPhoto(songId, photo.id);
    if (ui.sheetType === "photo") {
      openPhotoSheet(songId);
    }
  }
}

function bindInputs() {
  bindFileInput("fileSongs", onSongsPicked);
  bindFileInput("filePhotos", onPhotosPicked);
  bindFileInput("fileLyrics", onLyricsPicked);
  bindFileInput("filePhotoOne", onPhotoOnePicked);
}

/* ------------------------------------------------------------------ */
/* ranges + search                                                       */
/* ------------------------------------------------------------------ */

function bindRanges() {
  document.addEventListener("input", (event) => {
    const t = event.target;
    if (!(t instanceof HTMLInputElement)) return;

    if (t.id === "libSearch") {
      state.search = t.value;
      refreshView();
      return;
    }

    if (t.dataset.eq !== undefined) {
      const i = Number(t.dataset.eq);
      const v = Number(t.value);
      paintFill(t, ((v + 12) / 24) * 100);
      const out = t.parentElement?.querySelector("output");
      if (out) out.textContent = dbText(v);
      setEqBand(i, v, false);
      return;
    }

    if (t.id === "bassRange") {
      const v = Number(t.value);
      paintFill(t, ((v + 6) / 18) * 100);
      const out = document.getElementById("bassOut");
      if (out) out.textContent = dbText(v);
      setBass(v, false);
    }
  });

  document.addEventListener("change", (event) => {
    const t = event.target;
    if (!(t instanceof HTMLInputElement)) return;
    if (t.dataset.eq !== undefined) {
      setEqBand(Number(t.dataset.eq), Number(t.value), true);
    } else if (t.id === "bassRange") {
      setBass(Number(t.value), true);
    }
  });
}

/* ------------------------------------------------------------------ */
/* keyboard                                                              */
/* ------------------------------------------------------------------ */

function isTyping(target) {
  if (!(target instanceof Element)) return false;
  if (target.isContentEditable) return true;
  return ["INPUT", "TEXTAREA", "SELECT"].includes(target.tagName);
}

function onKeyDown(event) {
  if (event.defaultPrevented || event.ctrlKey || event.metaKey || event.altKey) return;

  if (event.key === "Escape") {
    if (ui.viewerPhotoId) {
      closePhotoViewer();
      return;
    }
    if (ui.dialogResolve) {
      closeDialog(false);
      return;
    }
    if (ui.sheetType) {
      closeSheet();
      return;
    }
    if (refs.np.classList.contains("is-open")) closeNPFromKey();
    return;
  }

  if (event.key === "Enter" && event.target instanceof Element && event.target.id === "aiQuery") {
    event.preventDefault();
    runAction("online-ask", {}, event.target.closest(".online-form"));
    return;
  }

  if (isTyping(event.target) || ui.dialogResolve) return;

  const target = event.target instanceof Element ? event.target : null;
  const npOpen = refs.np.classList.contains("is-open");
  const key = event.key.toLowerCase();

  if (event.code === "Space" || event.key === " ") {
    if (target?.closest("button, a, [role='button'], [role='slider'], input")) return;
    event.preventDefault();
    toggle();
  } else if (event.key === "ArrowRight" && npOpen) {
    event.preventDefault();
    seekBy(5);
  } else if (event.key === "ArrowLeft" && npOpen) {
    event.preventDefault();
    seekBy(-5);
  } else if (key === "m") {
    toggleMute();
  } else if (key === "n" && event.shiftKey) {
    next();
  } else if (key === "p" && event.shiftKey) {
    prev();
  }
}

function closeNPFromKey() {
  closeNP();
}

function bindKeyboard() {
  document.addEventListener("keydown", onKeyDown);
}

/* ------------------------------------------------------------------ */
/* now playing: swipe the header down to close                           */
/* ------------------------------------------------------------------ */

function bindNpSwipe() {
  const top = refs.np.querySelector(".np-top");
  if (!top) return;
  let start = null;
  top.addEventListener("pointerdown", (event) => {
    if (event.target.closest("button")) return;
    start = { x: event.clientX, y: event.clientY };
  });
  top.addEventListener("pointerup", (event) => {
    if (!start) return;
    const dy = event.clientY - start.y;
    const dx = Math.abs(event.clientX - start.x);
    start = null;
    if (dy > 56 && dx < 90) closeNPFromKey();
  });
  top.addEventListener("pointercancel", () => {
    start = null;
  });
}

/* ------------------------------------------------------------------ */
/* install prompt                                                        */
/* ------------------------------------------------------------------ */

function bindInstall() {
  window.addEventListener("beforeinstallprompt", (event) => {
    event.preventDefault();
    ui.installPrompt = event;
  });
  window.addEventListener("appinstalled", () => {
    ui.installPrompt = null;
    toast("Reet Music installed");
  });
}

/* ------------------------------------------------------------------ */
/* store / player / photo bus                                            */
/* ------------------------------------------------------------------ */

function syncFavUI(song) {
  if (!song) return;
  $$(`[data-action="fav"][data-id="${song.id}"]`).forEach((btn) => {
    btn.classList.toggle("is-on", !!song.favorite);
  });
  if (getCurrent()?.id === song.id) {
    refs.npFav.classList.toggle("is-on", !!song.favorite);
    refs.npFav.setAttribute(
      "aria-label",
      song.favorite ? "Remove from favourites" : "Add to favourites"
    );
  }
}

function bindBus() {
  on("library", scheduleRoute);
  on("playlists", scheduleRoute);

  on("native", () => {
    const active = document.activeElement;
    // Don't wipe a query the user is still typing when a background sync finishes.
    if (active instanceof Element && (active.id === "aiQuery" || active.id === "libSearch")) return;
    if (
      !state.settings.onboarded ||
      state.view === "home" ||
      state.view === "library" ||
      state.view === "ai" ||
      state.view === "settings"
    ) {
      scheduleRoute();
    }
  });

  on("online", () => {
    if (state.view === "ai" && !ui.sheetType) scheduleRoute();
  });

  on("photos", () => {
    scheduleRoute();
    const cur = getCurrent();
    if (!cur) return;
    const info = currentPhotoInfo();
    const gone = info.photo && !photoById(info.photo.id);
    if ((!info.photo && state.photos.length) || gone) {
      photosOnTrack(cur).catch(() => {});
    }
  });

  on("import", () => updateImportBar(state.importing));
  on("toast", (detail) => toast(detail?.text));

  on("player:track", (song) => {
    updateTrackUI(song);
    if (state.view === "ai" && !ui.sheetType) scheduleRoute();
    if (ui.sheetType === "queue") fillQueueSheet();
    if (ui.sheetType === "lyrics") {
      if (!song) closeSheet();
      else if (ui.lyrics?.songId === song.id) updateLyricsHighlight(getPosition(), true);
      else openLyricsSheet();
    }
  });

  on("player:track-pending", (song) => {
    // keep the UI responsive while the audio blob is being read
    if (song && getCurrent()?.id !== song.id) {
      refs.npTitle.textContent = song.title;
      refs.npArtist.textContent = [song.artist, song.album].filter(Boolean).join(" · ");
      refs.miniTitle.textContent = song.title;
      refs.miniArtist.textContent = song.artist;
    }
  });

  on("player:state", () => updatePlayState());
  on("player:mode", () => updateModeUI());
  on("queue", () => {
    if (ui.sheetType === "queue") fillQueueSheet();
  });
  on("volume", () => updateVolumeUI());
  on("sleep", () => updateSleepLabel());
  on("eq", () => refreshEqUI());

  on("photo:change", () => {
    updateHero();
    updateMini();
  });

  on("pins", () => {
    if (ui.viewerPhotoId) updateViewerPinLabel();
  });

  on("song-updated", (song) => syncFavUI(song));

  on("drive", () => {
    const on = state.settings.driveMode === true;
    const btn = document.getElementById("btnDrive");
    if (btn) {
      btn.classList.toggle("is-on", on);
      btn.setAttribute("aria-pressed", String(on));
    }
    if (state.view === "home" || state.view === "ai" || state.view === "settings") refreshView();
  });

  on("ai:update", () => {
    if (state.view === "ai" && !ui.sheetType) scheduleRoute();
  });

  on("enrich", (detail) => {
    const done = !detail || !detail.total || detail.done >= detail.total;
    if (!done) return;
    if (["home", "ai", "settings"].includes(state.view) && !ui.sheetType) scheduleRoute();
  });

  on("song-removed", (song) => {
    if (!song) return;
    forgetArtUrl(song.id);
    const pos = getQueue().indexOf(song.id);
    if (pos >= 0) removeFromQueue(pos).catch(() => {});
    scheduleRoute();
  });
}

/* ------------------------------------------------------------------ */
/* boot                                                                  */
/* ------------------------------------------------------------------ */

export function initUI() {
  cacheRefs();
  buildImportBar();
  bindClickDelegation();
  bindDialogs();
  bindViewer();
  bindInputs();
  bindRanges();
  bindKeyboard();
  bindNpSwipe();
  bindInstall();
  bindBus();

  initPlaying();
  renderRoute();
  updateImportBar(state.importing);

  window.addEventListener("hashchange", () => renderRoute());
}
