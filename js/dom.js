// Reet Music — UI primitives: refs, toast, sheets, dialogs, import bar

import { $, $$, esc, icon } from "./util.js";
import { getArtUrl, getPhotoThumb } from "./library.js";

export const refs = {};

export function cacheRefs() {
  refs.app = $("#app");
  refs.view = $("#view");
  refs.topbar = $("#topbar");
  refs.tabbar = $("#tabbar");
  refs.mini = $("#miniPlayer");
  refs.miniThumb = $("#miniThumb");
  refs.miniTitle = $("#miniTitle");
  refs.miniArtist = $("#miniArtist");
  refs.miniPlay = $("#miniPlay");
  refs.miniProgress = $("#miniProgress");
  refs.np = $("#nowPlaying");
  refs.npClose = $("#npClose");
  refs.npMenu = $("#npMenu");
  refs.npArtWrap = $("#npArtWrap");
  refs.npArt = $("#npArt");
  refs.npArtPhoto = $("#npArtPhoto");
  refs.npArtBadge = $("#npArtBadge");
  refs.npArtBadgeImg = $("#npArtBadge img");
  refs.npArtHint = $("#npArtHint");
  refs.npTitle = $("#npTitle");
  refs.npArtist = $("#npArtist");
  refs.npSource = $("#npSource");
  refs.npFav = $("#npFav");
  refs.btnPlay = $("#btnPlay");
  refs.btnPrev = $("#btnPrev");
  refs.btnNext = $("#btnNext");
  refs.btnShuffle = $("#btnShuffle");
  refs.btnRepeat = $("#btnRepeat");
  refs.btnQueue = $("#btnQueue");
  refs.btnLyrics = $("#btnLyrics");
  refs.btnPhoto = $("#btnPhoto");
  refs.btnSleep = $("#btnSleep");
  refs.btnDrive = $("#btnDrive");
  refs.btnMute = $("#btnMute");
  refs.volume = $("#volume");
  refs.volVal = $("#volVal");
  refs.seek = $("#seek");
  refs.seekTrack = $("#seekTrack");
  refs.seekFill = $("#seekFill");
  refs.seekThumb = $("#seekThumb");
  refs.tNow = $("#tNow");
  refs.tTotal = $("#tTotal");
  refs.sheetHost = $("#sheetHost");
  refs.sheetTitle = $("#sheetTitle");
  refs.sheetSub = $("#sheetSub");
  refs.sheetBody = $("#sheetBody");
  refs.dialogHost = $("#dialogHost");
  refs.dialogTitle = $("#dialogTitle");
  refs.dialogText = $("#dialogText");
  refs.dialogOk = $("#dialogOk");
  refs.dialogCancel = $("#dialogCancel");
  refs.toastHost = $("#toastHost");
  refs.viewer = $("#photoViewer");
  refs.viewerImg = $("#pvImg");
  refs.pvPin = $("#pvPin");
  refs.pvDelete = $("#pvDelete");
  refs.pvClose = $("#pvClose");
  refs.importBar = null;
}

export const ui = {
  sheetType: null,
  sheetSongId: null,
  sheetPlaylistId: null,
  lyrics: null,
  viewerPhotoId: null,
  drag: null,
  seekDrag: false,
  seekPreview: null,
  dialogResolve: null,
  dialogInput: null,
  installPrompt: null,
  pendingLyricsSongId: null,
  pendingPinSongId: null,
  onboardingBusy: false,
  suppressClickUntil: 0,
};

/* ------------------------------------------------------------------ */
/* actions registry                                                     */
/* ------------------------------------------------------------------ */

const actions = {};

export function registerActions(map) {
  Object.assign(actions, map);
}

export function runAction(name, ds, el, event) {
  const fn = actions[name];
  if (!fn) return;
  try {
    fn(ds, el, event);
  } catch (err) {
    console.error(`[action:${name}]`, err);
    toast("Something went wrong — try again");
  }
}

/* ------------------------------------------------------------------ */
/* toast                                                                */
/* ------------------------------------------------------------------ */

export function toast(text, ms = 2600) {
  if (!text || !refs.toastHost) return;
  while (refs.toastHost.children.length >= 2) refs.toastHost.firstElementChild.remove();
  const el = document.createElement("div");
  el.className = "toast";
  el.textContent = text;
  refs.toastHost.appendChild(el);
  setTimeout(() => {
    el.classList.add("is-out");
    setTimeout(() => el.remove(), 320);
  }, ms);
}

/* ------------------------------------------------------------------ */
/* sheets                                                               */
/* ------------------------------------------------------------------ */

export function openSheet({ type, title, sub = "", body = "", songId = null, playlistId = null, onMount = null }) {
  ui.sheetType = type;
  ui.sheetSongId = songId;
  ui.sheetPlaylistId = playlistId;
  if (type !== "lyrics") ui.lyrics = null;
  refs.sheetTitle.textContent = title;
  refs.sheetSub.textContent = sub || "";
  refs.sheetBody.innerHTML = body;
  refs.sheetBody.scrollTop = 0;
  refs.sheetHost.classList.add("is-open");
  refs.sheetHost.setAttribute("aria-hidden", "false");
  if (onMount) {
    try {
      onMount(refs.sheetBody);
    } catch (err) {
      console.error("sheet mount", err);
    }
  }
}

export function closeSheet() {
  if (!ui.sheetType) return;
  ui.sheetType = null;
  ui.sheetSongId = null;
  ui.sheetPlaylistId = null;
  ui.lyrics = null;
  ui.drag = null;
  refs.sheetHost.classList.remove("is-open");
  refs.sheetHost.setAttribute("aria-hidden", "true");
  setTimeout(() => {
    if (!ui.sheetType) refs.sheetBody.innerHTML = "";
  }, 450);
}

export function setSheetHead(title, sub) {
  refs.sheetTitle.textContent = title;
  if (sub !== undefined) refs.sheetSub.textContent = sub || "";
}

/* ------------------------------------------------------------------ */
/* dialogs                                                              */
/* ------------------------------------------------------------------ */

export function showDialog({ title, text = "", ok = "OK", cancel = "Cancel", danger = false, input = false, placeholder = "", value = "" }) {
  return new Promise((resolve) => {
    if (ui.dialogResolve) closeDialog(null);
    ui.dialogResolve = resolve;

    refs.dialogTitle.textContent = title;
    refs.dialogText.textContent = text || "";
    refs.dialogText.hidden = !text;
    refs.dialogOk.textContent = ok;
    refs.dialogOk.classList.toggle("btn-danger", !!danger);
    refs.dialogOk.classList.toggle("btn-primary", !danger);
    refs.dialogCancel.textContent = cancel;
    refs.dialogCancel.hidden = cancel === false;

    $$(".dialog-input", refs.dialogHost).forEach((n) => n.remove());
    ui.dialogInput = null;

    if (input) {
      const field = document.createElement("input");
      field.className = "dialog-input";
      field.type = "text";
      field.maxLength = 60;
      field.placeholder = placeholder || "";
      field.value = value || "";
      field.setAttribute("aria-label", title);
      refs.dialogText.insertAdjacentElement("afterend", field);
      ui.dialogInput = field;
      field.addEventListener("keydown", (event) => {
        if (event.key === "Enter") {
          event.preventDefault();
          submitDialog();
        }
      });
    }

    refs.dialogHost.classList.add("is-open");
    refs.dialogHost.setAttribute("aria-hidden", "false");
    setTimeout(() => (ui.dialogInput || refs.dialogOk).focus(), 60);
  });
}

export function submitDialog() {
  if (!ui.dialogResolve) return;
  if (ui.dialogInput) {
    const value = ui.dialogInput.value.trim();
    if (!value) {
      ui.dialogInput.focus();
      return;
    }
    closeDialog(value);
  } else {
    closeDialog(true);
  }
}

export function closeDialog(result) {
  if (!ui.dialogResolve) return;
  const resolve = ui.dialogResolve;
  ui.dialogResolve = null;
  refs.dialogHost.classList.remove("is-open");
  refs.dialogHost.setAttribute("aria-hidden", "true");
  resolve(result);
}

export async function confirmDialog(title, text, ok = "Confirm", danger = true) {
  const result = await showDialog({ title, text, ok, cancel: "Cancel", danger });
  return result === true;
}

export async function promptDialog(title, placeholder = "", value = "", ok = "Save") {
  const result = await showDialog({ title, text: "", ok, cancel: "Cancel", input: true, placeholder, value });
  return typeof result === "string" ? result : null;
}

/* ------------------------------------------------------------------ */
/* media hydration                                                      */
/* ------------------------------------------------------------------ */

export async function hydrateMedia(root) {
  if (!root) return;
  const tasks = [];
  root.querySelectorAll("[data-art]").forEach((el) => {
    const id = el.dataset.art;
    if (!id) return;
    tasks.push(
      getArtUrl(id)
        .then((url) => {
          if (url && el.isConnected) {
            el.style.backgroundImage = `url("${url}")`;
            el.classList.add("has-art");
          }
        })
        .catch(() => {})
    );
  });
  root.querySelectorAll("[data-thumb]").forEach((el) => {
    const id = el.dataset.thumb;
    if (!id) return;
    tasks.push(
      getPhotoThumb(id)
        .then((url) => {
          if (url && el.isConnected) {
            el.style.backgroundImage = `url("${url}")`;
            el.classList.add("has-thumb");
          }
        })
        .catch(() => {})
    );
  });
  await Promise.all(tasks);
}

/* ------------------------------------------------------------------ */
/* import bar                                                           */
/* ------------------------------------------------------------------ */

export function buildImportBar() {
  const bar = document.createElement("div");
  bar.className = "loader glass import-bar";
  bar.id = "importBar";
  bar.hidden = true;
  bar.innerHTML = `${icon("refresh", "spin")}<div class="ld-main"><div class="ld-title" id="importTitle">Importing…</div><div class="ld-bar"><i id="importFill"></i></div></div>`;
  document.body.appendChild(bar);
  refs.importBar = bar;
}

export function updateImportBar(info) {
  const bar = refs.importBar || $("#importBar");
  if (!bar) return;
  if (!info) {
    bar.hidden = true;
    return;
  }
  bar.hidden = false;
  const title = $("#importTitle", bar);
  const fill = $("#importFill", bar);
  if (title) title.textContent = info.label || "Importing…";
  const pct = info.total ? Math.round((info.done / info.total) * 100) : 0;
  if (fill) fill.style.width = `${pct}%`;
}

/* ------------------------------------------------------------------ */
/* small html helpers                                                   */
/* ------------------------------------------------------------------ */

export function emptyState({ icon: ico = "sparkle", title = "", text = "", action = "" }) {
  return `<div class="empty glass-soft">${icon(ico)}<h3>${esc(title)}</h3>${text ? `<p>${esc(text)}</p>` : ""}${action}</div>`;
}
