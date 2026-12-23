// Reet Music — song menu, playlists, photo picker & viewer

import {
  state,
  songById,
  playlistById,
  photoById,
  emit,
  createPlaylist,
  updatePlaylist,
  deletePlaylist,
  deleteSong,
  deletePhoto,
} from "./store.js";
import { getPhotoFull, forgetPhotoUrls } from "./library.js";
import { blockNativeSong } from "./native.js";
import { getCurrent, addToQueue } from "./player.js";
import {
  manualNext,
  currentPhotoInfo,
  pinPhoto,
  unpinPhoto,
  getPin,
} from "./photos.js";
import {
  ui,
  refs,
  registerActions,
  openSheet,
  closeSheet,
  toast,
  promptDialog,
  confirmDialog,
  hydrateMedia,
} from "./dom.js";
import { esc, icon, gradientFor, initialOf } from "./util.js";

/* ------------------------------------------------------------------ */
/* song menu                                                            */
/* ------------------------------------------------------------------ */

export function openSongMenu(songId, playlistId = null) {
  const song = songById(songId);
  if (!song) return;
  const inPlaylist = playlistId && playlistById(playlistId)?.songIds.includes(songId);

  const body = `
    <button class="option-row" data-action="play-next" data-id="${song.id}">
      ${icon("arrow-up")}<span class="opt-main">Play next</span>
    </button>
    <button class="option-row" data-action="queue-add" data-id="${song.id}">
      ${icon("queue")}<span class="opt-main">Add to queue</span>
    </button>
    <button class="option-row" data-action="add-to-playlist" data-id="${song.id}">
      ${icon("playlist")}<span class="opt-main">Add to playlist</span>
    </button>
    ${
      inPlaylist
        ? `<button class="option-row" data-action="remove-from-playlist" data-id="${song.id}" data-playlist="${playlistId}">
            ${icon("close")}<span class="opt-main">Remove from this playlist</span>
          </button>`
        : ""
    }
    <button class="option-row" data-action="choose-photo" data-id="${song.id}">
      ${icon("photos")}<span class="opt-main">Choose photo<span class="opt-sub">Pin a photo, or keep smart rotation</span></span>
    </button>
    <button class="option-row" data-action="add-lyrics" data-id="${song.id}">
      ${icon("mic")}<span class="opt-main">Add lyrics<span class="opt-sub">Import a .lrc file for karaoke lines</span></span>
    </button>
    <button class="option-row" data-action="song-info" data-id="${song.id}">
      ${icon("info")}<span class="opt-main">Song info<span class="opt-sub">File, size and play count</span></span>
    </button>
    <div class="hr"></div>
    <button class="option-row is-danger" data-action="remove-song" data-id="${song.id}">
      ${icon("trash")}<span class="opt-main">Remove from library</span>
    </button>`;

  openSheet({
    type: "menu",
    title: song.title,
    sub: song.artist,
    body,
    songId,
    playlistId,
  });
  hydrateMedia(refs.sheetBody);
}

/* ------------------------------------------------------------------ */
/* playlists                                                            */
/* ------------------------------------------------------------------ */

export function openPlaylistPicker(songId) {
  const song = songById(songId);
  if (!song) return;

  const rows = state.playlists
    .map((p) => {
      const has = p.songIds.includes(songId);
      return `<button class="option-row${has ? " is-active" : ""}" data-action="toggle-membership" data-playlist="${p.id}" data-song="${songId}">
        ${icon("playlist")}
        <span class="opt-main">${esc(p.name)}<span class="opt-sub">${p.songIds.length} song${p.songIds.length === 1 ? "" : "s"}</span></span>
        ${icon("check", "check")}
      </button>`;
    })
    .join("");

  const body = `
    ${
      state.playlists.length
        ? `<div class="queue-list">${rows}</div>`
        : `<div class="empty glass-soft" style="padding:22px 14px">${icon("playlist")}<h3>No playlists yet</h3><p>Make your first mix below.</p></div>`
    }
    <button class="btn btn-glass" style="width:100%;margin-top:12px" data-action="new-playlist" data-song="${songId}">
      ${icon("plus")} New playlist
    </button>`;

  openSheet({
    type: "playlist-pick",
    title: "Add to playlist",
    sub: song.title,
    body,
    songId,
  });
}

export function openAddSongs(playlistId) {
  const playlist = playlistById(playlistId);
  if (!playlist) return;

  const rows = state.songs
    .map((song) => {
      const has = playlist.songIds.includes(song.id);
      return `<button class="option-row${has ? " is-active" : ""}" data-action="toggle-membership" data-playlist="${playlist.id}" data-song="${song.id}">
        <span class="song-thumb" data-art="${song.id}" style="width:38px;height:38px;border-radius:10px;background-image:${gradientFor(song.id)}">
          <span class="thumb-initial">${esc(initialOf(song.title))}</span>
        </span>
        <span class="opt-main">${esc(song.title)}<span class="opt-sub">${esc(song.artist)}</span></span>
        ${icon("check", "check")}
      </button>`;
    })
    .join("");

  const body = state.songs.length
    ? `<div class="queue-list">${rows}</div>`
    : `<div class="empty glass-soft" style="padding:22px 14px">${icon("library")}<h3>Library is empty</h3><p>Import songs first, then come back to build this playlist.</p></div>`;

  openSheet({
    type: "add-songs",
    title: "Add songs",
    sub: `${playlist.name} · ${playlist.songIds.length} selected`,
    body,
    playlistId,
    onMount: (root) => hydrateMedia(root),
  });
}

export function openPlaylistMenu(playlistId) {
  const playlist = playlistById(playlistId);
  if (!playlist) return;
  const body = `
    <button class="option-row" data-action="rename-playlist" data-id="${playlist.id}">
      ${icon("edit")}<span class="opt-main">Rename playlist</span>
    </button>
    <button class="option-row" data-action="delete-playlist" data-id="${playlist.id}">
      ${icon("trash")}<span class="opt-main">Delete playlist<span class="opt-sub">Songs stay in your library</span></span>
    </button>`;
  openSheet({
    type: "playlist-menu",
    title: playlist.name,
    sub: `${playlist.songIds.length} song${playlist.songIds.length === 1 ? "" : "s"}`,
    body,
    playlistId,
  });
}

/* ------------------------------------------------------------------ */
/* photo sheet                                                          */
/* ------------------------------------------------------------------ */

export async function openPhotoSheet(songId = null) {
  const targetId = songId || getCurrent()?.id;
  const song = targetId ? songById(targetId) : null;
  if (!song) {
    toast("Play a song first");
    return;
  }
  const isCurrent = getCurrent()?.id === targetId;
  const pinnedId = await getPin(targetId);
  const info = currentPhotoInfo();
  const previewPhoto =
    (pinnedId && photoById(pinnedId)) ||
    (info.songId === targetId ? info.photo : null) ||
    null;
  const previewUrl = previewPhoto ? await getPhotoFull(previewPhoto.id) : "";
  const pinned = !!pinnedId;

  const preview = `
    <div class="photo-preview glass-soft" style="background-image:${previewUrl ? `url("${previewUrl}")` : gradientFor(song.id + song.title)}">
      ${!previewUrl && !state.photos.length ? `<span class="photo-preview-empty">${icon("photos")}<span>No photos yet</span></span>` : ""}
    </div>
    <div class="photo-status">
      <span class="pill-note ${pinned ? "is-live" : ""}">${icon(pinned ? "pin" : "sparkle")} ${pinned ? "Pinned to this song" : "Smart rotation"}</span>
      <span class="muted">${esc(song.title)}</span>
    </div>`;

  const actions = state.photos.length
    ? `<div class="sheet-actions">
        ${isCurrent && !pinned ? `<button class="btn btn-primary" data-action="next-photo">${icon("sparkle")} Next photo</button>` : ""}
        ${pinned ? `<button class="btn btn-glass" data-action="unpin-photo" data-song="${song.id}">${icon("pin")} Unpin</button>` : ""}
        <button class="btn btn-glass" data-action="add-photo-pin" data-song="${song.id}">${icon("image-plus")} Add & pin photo</button>
      </div>`
    : `<div class="sheet-actions" style="grid-template-columns:1fr">
        <button class="btn btn-primary" data-action="import-photos">${icon("image-plus")} Import photos</button>
      </div>`;

  const grid = state.photos.length
    ? `<div class="section-label" style="margin-top:4px">Your photos <span>Tap to pin</span></div>
       <div class="pick-grid">
         ${state.photos
           .map(
             (p) =>
               `<button class="pick-cell${pinnedId === p.id ? " is-current" : ""}" data-action="pick-photo" data-photo="${p.id}" data-song="${song.id}" data-thumb="${p.id}" aria-label="Pin photo"></button>`
           )
           .join("")}
       </div>
       <p class="sheet-hint">${icon("info")} On smart rotation every song change moves to the next photo without repeating until all ${state.photos.length} have been shown.</p>`
    : "";

  openSheet({
    type: "photo",
    title: "Photo for this song",
    sub: `${song.title} · ${song.artist}`,
    body: `${preview}${actions}${grid}`,
    songId: targetId,
    onMount: (root) => hydrateMedia(root),
  });
}

/* ------------------------------------------------------------------ */
/* photo viewer                                                         */
/* ------------------------------------------------------------------ */

export async function openPhotoViewer(photoId) {
  const photo = photoById(photoId);
  if (!photo) return;
  const url = await getPhotoFull(photoId);
  if (!url) return;
  ui.viewerPhotoId = photoId;
  refs.viewerImg.src = url;
  refs.viewer.classList.add("is-open");
  refs.viewer.setAttribute("aria-hidden", "false");
  await updateViewerPinLabel();
}

export function closePhotoViewer() {
  ui.viewerPhotoId = null;
  refs.viewer.classList.remove("is-open");
  refs.viewer.setAttribute("aria-hidden", "true");
  refs.viewerImg.removeAttribute("src");
}

export async function updateViewerPinLabel() {
  if (!refs.pvPin) return;
  const current = getCurrent();
  let pinned = null;
  if (current && ui.viewerPhotoId) pinned = await getPin(current.id);
  const isPinned = pinned && pinned === ui.viewerPhotoId;
  refs.pvPin.innerHTML = `${icon("pin")} ${isPinned ? "Pinned · tap to unpin" : "Pin to current song"}`;
}

export async function pinFromViewer() {
  const current = getCurrent();
  if (!current) {
    toast("Play a song first, then pin a photo");
    return;
  }
  if (!ui.viewerPhotoId) return;
  const pinned = await getPin(current.id);
  if (pinned === ui.viewerPhotoId) {
    await unpinPhoto(current.id);
  } else {
    await pinPhoto(current.id, ui.viewerPhotoId);
  }
  await updateViewerPinLabel();
}

export async function deleteViewerPhoto() {
  const id = ui.viewerPhotoId;
  if (!id) return;
  const ok = await confirmDialog("Remove this photo?", "It will be deleted from Reet Music and unpinned from any song. Your original file on the phone is untouched.", "Remove photo");
  if (!ok) return;
  await deletePhoto(id);
  forgetPhotoUrls(id);
  closePhotoViewer();
  toast("Photo removed");
}

/* ------------------------------------------------------------------ */
/* actions                                                              */
/* ------------------------------------------------------------------ */

async function toggleMembership(ds) {
  const playlist = playlistById(ds.playlist);
  const song = songById(ds.song);
  if (!playlist || !song) return;
  const has = playlist.songIds.includes(song.id);
  playlist.songIds = has
    ? playlist.songIds.filter((id) => id !== song.id)
    : [...playlist.songIds, song.id];
  await updatePlaylist(playlist);
  toast(has ? `Removed from ${playlist.name}` : `Added to ${playlist.name}`);
  if (ui.sheetType === "add-songs") openAddSongs(playlist.id);
  else openPlaylistPicker(song.id);
}

registerActions({
  more: (ds) => openSongMenu(ds.id, ds.playlist || null),
  "view-photo": (ds) => {
    openPhotoViewer(ds.id);
  },
  "play-next": (ds) => {
    addToQueue(ds.id, true);
    closeSheet();
  },
  "queue-add": (ds) => {
    addToQueue(ds.id, false);
    closeSheet();
  },
  "add-to-playlist": (ds) => openPlaylistPicker(ds.id),
  "choose-photo": (ds) => {
    openPhotoSheet(ds.id);
  },
  "add-lyrics": (ds) => {
    closeSheet();
    ui.pendingLyricsSongId = ds.id;
    document.getElementById("fileLyrics")?.click();
  },
  "song-info": (ds) => {
    const song = songById(ds.id);
    if (!song) return;
    closeSheet();
    openSheet({
      type: "info",
      title: song.title,
      sub: song.artist,
      body: `
        <div class="info-list">
          <div><span>Album</span><b>${esc(song.album || "—")}</b></div>
          <div><span>Duration</span><b>${Math.round(song.duration || 0)} sec</b></div>
          <div><span>Plays</span><b>${song.playCount || 0}</b></div>
          <div><span>File</span><b>${esc(song.fileName || "—")}</b></div>
          <div><span>Size</span><b>${((Number(song.size) || 0) / 1048576).toFixed(1)} MB</b></div>
          ${song.native ? `<div><span>Source</span><b>This phone · auto-imported</b></div>` : ""}
          <div><span>Added</span><b>${new Date(song.addedAt).toLocaleDateString()}</b></div>
        </div>`,
    });
  },
  "remove-from-playlist": async (ds) => {
    const playlist = playlistById(ds.playlist);
    if (!playlist) return;
    playlist.songIds = playlist.songIds.filter((id) => id !== ds.id);
    await updatePlaylist(playlist);
    closeSheet();
    toast("Removed from playlist");
  },
  "remove-song": async (ds) => {
    const song = songById(ds.id);
    if (!song) return;
    closeSheet();
    const ok = await confirmDialog(
      `Remove “${song.title}”?`,
      song.native
        ? "The song is removed from Reet Music. Your file stays on your phone and won't be auto-imported again (you can restore ignored songs in Settings)."
        : "The song is deleted from Reet Music. Your original file on the phone is not touched.",
      "Remove song"
    );
    if (!ok) return;
    if (song.native) await blockNativeSong(song);
    await deleteSong(ds.id);
    toast(song.native ? "Removed · file kept on phone" : "Removed from library");
  },
  "toggle-membership": (ds) => toggleMembership(ds),
  "new-playlist": async (ds) => {
    const name = await promptDialog("New playlist", "e.g. Night drive", "", "Create");
    if (!name) return;
    const playlist = await createPlaylist(name);
    if (ds.song && songById(ds.song) && !playlist.songIds.includes(ds.song)) {
      playlist.songIds.push(ds.song);
      await updatePlaylist(playlist);
    }
    toast(`Playlist “${playlist.name}” created`);
    if (ui.sheetType === "add-songs") openAddSongs(playlist.id);
    else if (ds.song) openPlaylistPicker(ds.song);
  },
  "rename-playlist": async (ds) => {
    const playlist = playlistById(ds.id);
    if (!playlist) return;
    const name = await promptDialog("Rename playlist", "Playlist name", playlist.name, "Save");
    if (!name) return;
    playlist.name = name;
    await updatePlaylist(playlist);
    closeSheet();
    toast("Playlist renamed");
  },
  "delete-playlist": async (ds) => {
    const playlist = playlistById(ds.id);
    if (!playlist) return;
    closeSheet();
    const ok = await confirmDialog(
      `Delete “${playlist.name}”?`,
      "The playlist is removed. Your songs stay in the library.",
      "Delete playlist"
    );
    if (!ok) return;
    await deletePlaylist(ds.id);
    toast("Playlist deleted");
    if (state.view === "playlist" && state.playlistId === ds.id) location.hash = "#home";
  },
  "next-photo": () => {
    closeSheet();
    manualNext();
  },
  "unpin-photo": async (ds) => {
    await unpinPhoto(ds.song);
    if (ui.sheetType === "photo") openPhotoSheet(ds.song);
  },
  "pick-photo": async (ds) => {
    await pinPhoto(ds.song, ds.photo);
    if (ui.sheetType === "photo") openPhotoSheet(ds.song);
  },
  "add-photo-pin": (ds) => {
    ui.pendingPinSongId = ds.song;
    document.getElementById("filePhotoOne")?.click();
  },
});
