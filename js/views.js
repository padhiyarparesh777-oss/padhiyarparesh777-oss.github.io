// Reet Music — screens: onboarding, home, library, photos, settings, playlist

import {
  state,
  songById,
  playlistById,
  dbPut,
  emit,
  setSetting,
  requestPersistence,
  storageUsage,
  resetEverything,
} from "./store.js";
import { importPhotos, photoLimit, seedDemo } from "./library.js";
import {
  playNow,
  toggle,
  getCurrent,
  isPlaying,
  EQ_PRESETS,
  EQ_LABELS,
  setEqPreset,
} from "./player.js";
import {
  MOODS,
  MOOD_LABELS,
  analyzeSong,
  groupByYear,
  mostPlayed,
  songsForMood,
  songsForMoods,
  moodCounts,
  tasteSummary,
  tasteScore,
  buildDriveQueue,
  getDriveMoods,
  toggleDriveMood,
  driveMoodLabel,
  isDriveOn,
} from "./ai.js";
import { currentPhotoInfo } from "./photos.js";
import {
  nativeStatusText,
  nativeActionForPermission,
  nativeActionLabel,
  userSyncNative,
  unblockNativeSongs,
  requestPhoneAccess,
  autoSyncNative,
  openNativeSettings,
  resetNativeState,
} from "./native.js";
import {
  QUICK_PROMPTS,
  askOnline,
  toggleOnlinePreview,
  stopOnlinePreview,
} from "./online.js";
import { openPlaylistMenu, openAddSongs } from "./sheets.js";
import {
  ui,
  refs,
  registerActions,
  toast,
  hydrateMedia,
  emptyState,
  openSheet,
  closeSheet,
  showDialog,
  confirmDialog,
} from "./dom.js";
import {
  $,
  $$,
  esc,
  icon,
  gradientFor,
  initialOf,
  fmtTime,
  fmtBytes,
  hashString,
  shuffleArray,
  isAppShell,
} from "./util.js";

state.filter = state.filter || "all";

const ROUTED_VIEWS = ["home", "library", "ai", "photos", "settings"];

/* ------------------------------------------------------------------ */
/* routing                                                              */
/* ------------------------------------------------------------------ */

export function parseRoute() {
  const raw = location.hash.replace(/^#\/?/, "");
  if (raw.startsWith("playlist/")) {
    return { view: "playlist", id: decodeURIComponent(raw.slice(9)) || null };
  }
  if (ROUTED_VIEWS.includes(raw)) return { view: raw, id: null };
  return { view: "home", id: null };
}

export function navigate(view, opts = {}) {
  const hash =
    view === "playlist" && opts.id
      ? `#playlist/${encodeURIComponent(opts.id)}`
      : `#${view}`;
  if (location.hash === hash) renderRoute();
  else location.hash = hash;
}

export function syncTabs() {
  if (!refs.tabbar) return;
  $$(".tab", refs.tabbar).forEach((tab) => {
    tab.classList.toggle("is-active", tab.dataset.nav === state.view);
  });
}

export function renderRoute() {
  if (!state.ready || !refs.view) return;
  const route = parseRoute();
  const changed = route.view !== state.view || route.id !== state.playlistId;
  state.view = route.view;
  state.playlistId = route.id;
  syncTabs();

  let html = "";
  if (route.view === "home") html = renderHome();
  else if (route.view === "library") html = renderLibrary();
  else if (route.view === "ai") html = renderAI();
  else if (route.view === "photos") html = renderPhotos();
  else if (route.view === "settings") html = renderSettings();
  else if (route.view === "playlist") html = renderPlaylist(route.id);

  refs.view.innerHTML = html;
  hydrateMedia(refs.view);

  if (route.view === "library") {
    renderLibraryList();
    if (state.focusSearch) {
      state.focusSearch = false;
      requestAnimationFrame(() => $("#libSearch")?.focus());
    }
  }
  if (route.view === "settings") updateStorageUI();
  if (changed) window.scrollTo(0, 0);
  emit("view:rendered", route);
}

export function refreshView() {
  if (!refs.view) return;
  const active = document.activeElement;
  if (active?.id === "libSearch") {
    renderLibraryList();
    return;
  }
  if (active && (active.dataset?.eq !== undefined || active.id === "bassRange")) return;
  renderRoute();
}

/* ------------------------------------------------------------------ */
/* shared bits                                                          */
/* ------------------------------------------------------------------ */

function photoForSong(song) {
  if (!state.photos.length || !song) return null;
  return state.photos[hashString(song.id + song.title) % state.photos.length];
}

function recentSongs() {
  const played = state.songs
    .filter((s) => s.lastPlayed)
    .sort((a, b) => b.lastPlayed - a.lastPlayed)
    .slice(0, 10);
  return played.length ? played : state.songs.slice(0, 10);
}

function greeting() {
  const h = new Date().getHours();
  if (h < 5) return "Good night";
  if (h < 12) return "Good morning";
  if (h < 17) return "Good afternoon";
  return "Good evening";
}

export function songRowHTML(song, opts = {}) {
  const current = getCurrent()?.id === song.id;
  const grad = gradientFor(song.id + song.title);
  const pl = opts.playlistId ? ` data-playlist="${opts.playlistId}"` : "";
  return `<div class="song-row${current ? " is-playing" : ""}" data-song-row="${song.id}" data-action="play-song" data-id="${song.id}"${pl}>
    <div class="song-thumb" data-art="${song.id}" style="background-image:${grad}">
      <span class="thumb-initial">${esc(initialOf(song.title))}</span>
      <span class="playing-bars"><i></i><i></i><i></i><i></i></span>
    </div>
    <div class="song-meta">
      <div class="song-title">${esc(song.title)}</div>
      <div class="song-artist">${esc(song.artist)}${song.album ? " · " + esc(song.album) : ""}${opts.extra ? ` · ${esc(opts.extra)}` : ""}</div>
    </div>
    <div class="song-end">
      <span class="song-dur">${fmtTime(song.duration)}</span>
      <button class="song-fav${song.favorite ? " is-on" : ""}" data-action="fav" data-id="${song.id}" aria-label="Favourite ${esc(song.title)}">${icon("heart")}</button>
      <button class="song-more" data-action="more" data-id="${song.id}"${pl} aria-label="Options for ${esc(song.title)}">${icon("more")}</button>
    </div>
  </div>`;
}

function shelfCardHTML(song) {
  const photo = photoForSong(song);
  return `<button class="shelf-card" data-action="play-recent" data-id="${song.id}">
    <div class="sc-bg"${photo ? ` data-thumb="${photo.id}"` : ""} style="background-image:${photo ? "none" : gradientFor(song.id + song.title)}"></div>
    <span class="sc-icon">${icon("play")}</span>
    <div class="sc-body">
      <div class="sc-title">${esc(song.title)}</div>
      <div class="sc-sub">${esc(song.artist)}</div>
    </div>
  </button>`;
}

function playlistCardHTML(pl) {
  const count = pl.songIds.length;
  return `<button class="shelf-card" data-action="open-playlist" data-id="${pl.id}">
    <div class="sc-bg" style="background-image:${gradientFor("pl" + pl.id)}"></div>
    <span class="sc-icon">${icon("playlist")}</span>
    <div class="sc-body">
      <div class="sc-title">${esc(pl.name)}</div>
      <div class="sc-sub">${count} song${count === 1 ? "" : "s"}</div>
    </div>
  </button>`;
}

/* ------------------------------------------------------------------ */
/* onboarding                                                           */
/* ------------------------------------------------------------------ */

function onboardingHTML() {
  const songs = state.songs.length;
  const photos = state.photos.length;
  const native = state.native.available;
  return `<div class="onboard">
    <div class="onboard-hero glass">
      <div class="onboard-logo">R</div>
      <h1>Reet <span>Music</span></h1>
      <p>A water-clear music player. Every song change brings a fresh photo and a fresh mood — all kept privately on this phone.</p>
    </div>
    <div class="onboard-steps">
      ${
        native
          ? `<button class="import-card glass" data-action="${nativeActionForPermission()}">
        <span class="import-ico">${icon("library")}</span>
        <span class="import-main">
          <h3>Auto-import your phone songs</h3>
          <p>${esc(nativeStatusText())} — MP3, M4A, FLAC, WAV and more</p>
        </span>
        <span class="import-count${songs ? "" : " is-zero"}">${songs ? `${songs} added` : esc(nativeActionLabel())}</span>
      </button>`
          : `<button class="import-card glass" data-action="import-songs">
        <span class="import-ico">${icon("library")}</span>
        <span class="import-main">
          <h3>Import your songs</h3>
          <p>MP3, M4A, FLAC, WAV — pick as many as you like</p>
        </span>
        <span class="import-count${songs ? "" : " is-zero"}">${songs ? `${songs} added` : "Add"}</span>
      </button>`
      }
      <button class="import-card glass" data-action="import-photos">
        <span class="import-ico">${icon("image-plus")}</span>
        <span class="import-main">
          <h3>Import 50+ photos</h3>
          <p>One fresh photo for every song, with no repeats</p>
        </span>
        <span class="import-count${photos ? "" : " is-zero"}">${photos ? `${photos} added` : "Add"}</span>
      </button>
    </div>
    <div class="onboard-foot">
      <button class="btn btn-primary" data-action="finish-onboarding">${icon("play")} Enter Reet Music</button>
      <button class="btn btn-ghost" data-action="demo">${icon("sparkle")} No files handy? Try the demo</button>
      <p class="note">Everything stays on your device. Photos are gently compressed to 1600px so 50+ fit comfortably.</p>
    </div>
  </div>`;
}

/* ------------------------------------------------------------------ */
/* home                                                                 */
/* ------------------------------------------------------------------ */

function renderHome() {
  if (!state.settings.onboarded) return onboardingHTML();

  const songs = state.songs;
  if (!songs.length) {
    return `<div class="page-head"><div><h1>Home</h1><p>Your water-clear player</p></div></div>
      ${emptyState({
        icon: "library",
        title: "No songs yet",
        text: "Import songs from your phone. Then add photos and watch the background change with every track.",
        action: `<div style="display:flex;gap:8px;flex-wrap:wrap;justify-content:center;margin-top:8px">
          <button class="btn btn-primary" data-action="import-songs">${icon("plus")} Import songs</button>
          <button class="btn btn-glass" data-action="demo">${icon("sparkle")} Try demo</button>
        </div>`,
      })}`;
  }

  const current = getCurrent() || songById(state.settings.lastSongId) || songs[0];
  const info = currentPhotoInfo();
  const backdrop = info.backdropUrl || info.url;
  const photoUrl = info.songId === current.id && backdrop ? backdrop : "";
  const heroBg = photoUrl
    ? `url("${photoUrl}")`
    : gradientFor(current.id + current.title);
  const playing = isPlaying();
  const recents = recentSongs();
  const playlists = state.playlists;
  const firstRows = songs.slice(0, 6);

  const driveOn = isDriveOn();
  const fitCount = songsForMoods(songs, getDriveMoods()).length;
  const moodLabel = driveMoodLabel();

  return `
    <div class="greeting">
      <div class="eyebrow">${esc(greeting())}</div>
      <h1>Feel every drop.</h1>
      <p>${songs.length} song${songs.length === 1 ? "" : "s"} · ${state.photos.length} photo${state.photos.length === 1 ? "" : "s"} · ${state.settings.shuffle ? "shuffle on" : "in order"}</p>
    </div>

    <div class="hero-card" data-hero data-action="open-np" role="button" tabindex="0" aria-label="Open now playing">
      <div class="hero-bg" data-hero-bg style="background-image:${heroBg}"></div>
      <span class="hero-tag">${icon("wave")} ${current.id === getCurrent()?.id ? "Now playing" : "Continue"}</span>
      <div class="hero-body">
        <div style="min-width:0">
          <h2 class="hero-title" data-hero-title>${esc(current.title)}</h2>
          <p class="hero-sub" data-hero-sub>${esc(current.artist)}</p>
        </div>
        <button class="hero-play" data-action="hero-play" aria-label="${playing ? "Pause" : "Play"}">
          ${icon(playing ? "pause" : "play")}
        </button>
      </div>
    </div>

    <div class="quick-row">
      <button class="quick-tile glass-soft" data-action="shuffle-all">
        ${icon("shuffle")}<span>Shuffle all</span><small>${songs.length} songs</small>
      </button>
      <button class="quick-tile glass-soft" data-action="import-songs">
        ${icon("plus")}<span>Add songs</span><small>From this phone</small>
      </button>
      <button class="quick-tile glass-soft" data-action="import-photos">
        ${icon("image-plus")}<span>Photos</span><small>${state.photos.length ? `${state.photos.length} in rotation` : "Add 50+"}</small>
      </button>
    </div>

    <div class="home-ai">
      <button class="home-ai-card glass-soft${driveOn ? " is-on" : ""}" data-action="toggle-drive" aria-pressed="${driveOn}">
        <span class="hai-ico">${icon("car")}</span>
        <span class="hai-main">
          <b>Drive Mode</b>
          <small>${driveOn ? `Playing · ${esc(moodLabel)}` : `Smart ride mix · ${esc(moodLabel)}`}</small>
        </span>
        <span class="switch" role="switch" aria-checked="${driveOn}" aria-hidden="true"></span>
      </button>
      <button class="home-ai-card glass-soft" data-action="open-ai">
        <span class="hai-ico is-ai">${icon("ai")}</span>
        <span class="hai-main">
          <b>Reet AI</b>
          <small>${fitCount} fit · ${songs.length} songs analyzed, free on-device</small>
        </span>
        ${icon("chevron-right", "chev")}
      </button>
    </div>

    <section class="shelf">
      <div class="shelf-head">
        <h2>Pick up where you left off</h2>
      </div>
      <div class="hscroll">${recents.map(shelfCardHTML).join("")}</div>
    </section>

    <section class="shelf">
      <div class="shelf-head">
        <h2>Playlists</h2>
        <button data-action="new-playlist">New playlist</button>
      </div>
      <div class="hscroll">
        <button class="shelf-card is-mix" data-action="new-playlist">
          <div class="mix-inner">
            ${icon("plus")}
            <div class="mix-title">New mix</div>
            <div class="mix-sub">Group your songs</div>
          </div>
        </button>
        ${playlists.map(playlistCardHTML).join("")}
      </div>
    </section>

    <section class="shelf">
      <div class="shelf-head">
        <h2>Your songs</h2>
        <button data-action="go-library">See all</button>
      </div>
      <div class="song-list">${firstRows.map((s) => songRowHTML(s)).join("")}</div>
    </section>`;
}

/* ------------------------------------------------------------------ */
/* library                                                              */
/* ------------------------------------------------------------------ */

function filteredSongs() {
  let list = state.songs.slice();
  const q = state.search.trim().toLowerCase();
  if (q) {
    list = list.filter((s) =>
      `${s.title} ${s.artist} ${s.album || ""}`.toLowerCase().includes(q)
    );
  }
  if (state.filter === "favorites") list = list.filter((s) => s.favorite);
  else if (state.filter === "recent") {
    list = list
      .filter((s) => s.lastPlayed)
      .sort((a, b) => b.lastPlayed - a.lastPlayed);
  } else if (state.filter === "az") {
    list.sort((a, b) => a.title.localeCompare(b.title));
  }
  return list;
}

function nativeStripHTML() {
  if (!state.native.available) return "";
  const n = state.native;
  const disabled = n.scanning || n.permission === "asking";
  return `<div class="native-strip glass-soft" id="nativeStrip">
    ${icon("library")}
    <div class="ns-txt">
      <b>${esc(nativeStatusText())}</b>
      Phone songs stream from your library — nothing is copied into the app.
    </div>
    <button class="ns-btn" data-action="${nativeActionForPermission()}" ${disabled ? "disabled" : ""}>${esc(nativeActionLabel())}</button>
  </div>`;
}

function renderLibrary() {
  const chips = [
    ["all", "All", "queue"],
    ["favorites", "Favourites", "heart"],
    ["recent", "Recent", "timer"],
    ["az", "A–Z", "library"],
  ];
  return `
    <div class="page-head">
      <div>
        <h1>Library</h1>
        <p>${state.songs.length} song${state.songs.length === 1 ? "" : "s"} on this device</p>
      </div>
      <button class="icon-btn" data-action="import-songs" aria-label="Import songs">${icon("plus")}</button>
    </div>
    ${nativeStripHTML()}
    <div class="search-wrap">
      <div class="field">
        ${icon("search")}
        <input id="libSearch" type="search" placeholder="Search songs, artists, albums" autocomplete="off" value="${esc(state.search)}" aria-label="Search library">
      </div>
      <div class="lib-tools" style="margin-top:10px">
        ${chips
          .map(
            ([key, label, ico]) =>
              `<button class="chip${state.filter === key ? " is-on" : ""}" data-action="filter" data-filter="${key}">${icon(ico)} ${label}</button>`
          )
          .join("")}
      </div>
    </div>
    <div class="section-label"><span>${state.search ? "Search results" : "Songs"}</span><span id="libCount"></span></div>
    <div class="song-list" id="libList"></div>
    <div style="margin-top:18px">
      <button class="btn btn-glass" style="width:100%" data-action="import-songs">${icon("plus")} Import more songs</button>
    </div>`;
}

function renderLibraryList() {
  const listEl = $("#libList");
  if (!listEl) return;
  const list = filteredSongs();
  const count = $("#libCount");
  if (count) count.textContent = `${list.length} song${list.length === 1 ? "" : "s"}`;

  if (!state.songs.length) {
    listEl.innerHTML = emptyState({
      icon: "library",
      title: "Your library is empty",
      text: "Import songs from your phone to start listening. They stay on this device.",
      action: `<button class="btn btn-primary" data-action="import-songs" style="margin-top:6px">${icon("plus")} Import songs</button>`,
    });
    return;
  }
  if (!list.length) {
    listEl.innerHTML = emptyState({
      icon: "search",
      title: "Nothing here yet",
      text: state.search
        ? `No songs match “${state.search}”.`
        : "No songs in this filter yet.",
    });
    return;
  }
  listEl.innerHTML = list.map((s) => songRowHTML(s)).join("");
  hydrateMedia(listEl);
}

/* ------------------------------------------------------------------ */
/* Reet AI tab                                                           */
/* ------------------------------------------------------------------ */

function songsByTaste(list) {
  return list.slice().sort((a, b) => {
    const diff = tasteScore(b) - tasteScore(a);
    if (Math.abs(diff) > 0.001) return diff;
    return (Number(b.playCount) || 0) - (Number(a.playCount) || 0);
  });
}

function driveMoodChipsHTML() {
  const active = new Set(getDriveMoods());
  return MOODS.map(
    (m) =>
      `<button class="chip mood-chip${active.has(m.id) ? " is-on" : ""}" data-action="drive-mood" data-mood="${m.id}" aria-pressed="${active.has(m.id)}">${icon(m.icon)} ${m.label}</button>`
  ).join("");
}

function cssUrl(url) {
  const s = String(url || "").trim();
  if (!/^https:\/\//i.test(s)) return "";
  return s.replace(/[\s"'()\\<>]/g, (ch) => `%${ch.charCodeAt(0).toString(16).padStart(2, "0").toUpperCase()}`);
}

function answerHTML(text) {
  return esc(text)
    .replace(/^#{1,6}\s+(.+)$/gm, "<strong>$1</strong>")
    .replace(/\*\*(.+?)\*\*/g, "<strong>$1</strong>");
}

function onlineCardHTML() {
  const enabled = state.settings.aiOnline !== false;
  const o = state.online;
  const searching = o.status === "searching";
  const onlineNow = o.online !== false && (typeof navigator === "undefined" || navigator.onLine !== false);
  const local = Array.isArray(o.local) ? o.local : [];
  const tracks = Array.isArray(o.tracks) ? o.tracks : [];
  const pages = Array.isArray(o.pages) ? o.pages : [];

  if (!enabled) {
    return `<section class="online-card glass" id="aiOnline">
      <div class="online-head">
        <span class="online-ico">${icon("globe")}</span>
        <div class="online-copy">
          <h2>Ask Reet AI</h2>
          <p>Online search and web answers are switched off.</p>
        </div>
        <span class="online-status is-off">${icon("lock")} Off</span>
      </div>
      <button class="btn btn-glass" style="margin-top:12px;width:100%" data-action="toggle-ai-online">${icon("globe")} Turn on online search</button>
      <p class="online-note">${icon("info")} On-device AI (Drive Mode, Moods, By Year, Taste) keeps working without internet.</p>
    </section>`;
  }

  const chips = QUICK_PROMPTS.map(
    (q) =>
      `<button type="button" class="online-chip" data-action="online-prompt" data-query="${esc(q)}">${esc(q)}</button>`
  ).join("");

  let result = "";
  if (searching) {
    result = `<div class="online-result">
      <div class="online-loading">${icon("refresh", "spin")} Searching songs, Wikipedia and Reet AI…</div>
    </div>`;
  } else if (o.status === "done") {
    const sections = [];
    if (o.answer) {
      const srcLabel = o.answerSource === "ai" ? "Online AI + live search" : onlineNow ? "Live search summary" : "Offline";
      sections.push(`<div class="online-answer${o.answerSource === "ai" ? "" : " is-fallback"}" id="onlineAnswer">
        <div class="oa-head"><span>${icon("sparkle")} Reet AI</span><span>${esc(srcLabel)}</span></div>
        <div class="oa-body">${answerHTML(o.answer)}</div>
      </div>`);
    }
    if (local.length) {
      sections.push(`<div class="online-block" id="onlineLocal">
        <div class="online-sub">${icon("library")} In your library</div>
        <div class="online-local-list">
          ${local
            .map(
              (s) => `<button class="online-local-row" data-action="online-play-local" data-id="${s.id}">
                <span class="ol-ico">${icon("note")}</span>
                <span class="ol-main"><b>${esc(s.title)}</b><span>${esc(s.artist)}${s.album ? ` · ${esc(s.album)}` : ""}</span></span>
                <span class="ol-play">${icon("play")}</span>
              </button>`
            )
            .join("")}
        </div>
      </div>`);
    }
    if (tracks.length) {
      sections.push(`<div class="online-block" id="onlineTracks">
        <div class="online-sub">${icon("disc")} Songs found online · 30s preview</div>
        <div class="online-tracks">
          ${tracks
            .map((t) => {
              const isOn = o.previewId === String(t.id) && o.previewPlaying;
              const artSrc = cssUrl(t.art);
              const art = artSrc ? ` style="background-image:url('${artSrc}')"` : "";
              const meta = [t.artist, t.album, t.year].filter(Boolean).join(" · ");
              return `<div class="online-track" data-track-id="${esc(t.id)}">
                <span class="ot-art"${art}></span>
                <span class="ot-main"><b>${esc(t.title)}</b><span>${esc(meta || "Unknown artist")}</span></span>
                <button class="ot-play${isOn ? " is-on" : ""}" data-action="online-preview" data-id="${esc(t.id)}" aria-label="${isOn ? "Pause preview" : "Play 30 second preview"}" ${t.preview ? "" : "disabled"}>${icon(isOn ? "pause" : "play")}</button>
                ${t.url ? `<a class="ot-link" href="${esc(t.url)}" target="_blank" rel="noopener noreferrer" aria-label="Open in Apple Music">${icon("external")}</a>` : ""}
              </div>`;
            })
            .join("")}
        </div>
      </div>`);
    }
    if (pages.length) {
      sections.push(`<div class="online-block" id="onlineWeb">
        <div class="online-sub">${icon("globe")} From the web</div>
        <div class="online-web">
          ${pages
            .map((p) => {
              const thumbSrc = cssUrl(p.thumb);
              const thumb = thumbSrc ? `<span class="web-thumb" style="background-image:url('${thumbSrc}')"></span>` : "";
              return `<a class="web-item" href="${esc(p.url)}" target="_blank" rel="noopener noreferrer">
                ${thumb}
                <span class="web-main">
                  <span class="web-title">${esc(p.title)} ${icon("external")}</span>
                  <p>${esc(p.extract)}</p>
                </span>
              </a>`;
            })
            .join("")}
        </div>
      </div>`);
    }
    result = `<div class="online-result">${sections.join("")}</div>`;
  }

  const statusHTML = searching
    ? `<span class="online-status">${icon("refresh", "spin")} Searching</span>`
    : onlineNow
      ? `<span class="online-status">${icon("globe")} Online</span>`
      : `<span class="online-status is-off">${icon("lock")} Offline</span>`;

  return `<section class="online-card glass" id="aiOnline">
    <div class="online-head">
      <span class="online-ico">${icon("globe")}</span>
      <div class="online-copy">
        <h2>Ask Reet AI</h2>
        <p>Search songs, artists and the web · answers in English or Hinglish</p>
      </div>
      ${statusHTML}
    </div>
    <form class="online-form" data-online-form onsubmit="return false">
      <label class="field" for="aiQuery">
        ${icon("search")}
        <input id="aiQuery" type="search" autocomplete="off" maxlength="200" placeholder="Ask for songs or any question…" value="${esc(o.query || "")}" aria-label="Ask Reet AI online">
      </label>
      <button type="button" class="btn btn-primary online-ask" data-action="online-ask" ${searching ? "disabled" : ""}>${icon("send")} ${searching ? "Searching…" : "Ask"}</button>
    </form>
    <div class="online-chips">${chips}</div>
    ${result}
    <p class="online-note">${icon("lock")} Only when you ask, Reet AI searches Apple Music, Wikipedia and a free AI service. Your library and listening history never leave this device.</p>
  </section>`;
}

function renderAI() {
  const songs = state.songs;
  const head = `
    <div class="page-head">
      <div>
        <h1>Reet AI</h1>
        <p>On-device music brain + online search · private by design</p>
      </div>
      <span class="ai-badge glass-soft" title="On-device AI, plus optional online search when you ask">${icon("sparkle")} On-device + Online</span>
    </div>`;
  const onlineCard = onlineCardHTML();

  if (!songs.length) {
    return `${head}
      ${onlineCard}
      ${emptyState({
        icon: "ai",
        title: "Reet AI has nothing to listen to yet",
        text: "Import songs from your phone. Reet AI reads titles, albums, years and genres on this device, then builds Most Played, By Year, Moods and Drive Mode mixes for you.",
        action: `<div style="display:flex;gap:8px;flex-wrap:wrap;justify-content:center;margin-top:8px">
          <button class="btn btn-primary" data-action="import-songs">${icon("plus")} Import songs</button>
          <button class="btn btn-glass" data-action="demo">${icon("sparkle")} Try demo</button>
        </div>`,
      })}`;
  }

  const driveOn = isDriveOn();
  const moods = getDriveMoods();
  const moodLabel = driveMoodLabel(moods);
  const fitted = songsForMoods(songs, moods);
  const taste = tasteSummary(songs);
  const counts = moodCounts(songs);
  const played = mostPlayed(songs, 6);
  const groups = groupByYear(songs);

  const driveCard = `
    <section class="drive-card glass${driveOn ? " is-on" : ""}" id="aiDriveCard">
      <div class="drive-head">
        <span class="drive-ico">${icon("car")}</span>
        <div class="drive-copy">
          <h2>Drive Mode</h2>
          <p>${driveOn ? `Playing smart picks · ${esc(moodLabel)}` : `Auto-plays songs that fit the ride · ${esc(moodLabel)}`}</p>
        </div>
        <button class="switch" role="switch" aria-checked="${driveOn}" aria-label="Drive Mode" data-action="toggle-drive"></button>
      </div>
      <div class="drive-moods" role="group" aria-label="Drive moods">
        ${driveMoodChipsHTML()}
      </div>
      <div class="drive-actions">
        <button class="btn btn-primary" data-action="drive-play">${icon(driveOn ? "refresh" : "play")} ${driveOn ? "Restart drive mix" : "Start drive mix"}</button>
      </div>
      <p class="drive-hint">${icon("info")} ${fitted.length ? `${fitted.length} of ${songs.length} songs fit ${esc(moodLabel)}.` : `No exact match yet — falls back to your most-loved songs.`} Ranked by mood fit, favourites and most played; quick skips are learned and avoided, and the queue refills itself while you drive.</p>
    </section>`;

  const tasteCard = `
    <section class="taste-card glass-soft" id="aiTaste">
      <div class="taste-head">
        <h2>Your listening taste</h2>
        <span class="pill-note is-live">${icon("sparkle")} Learns as you listen</span>
      </div>
      <div class="taste-stats">
        <div class="taste-stat"><b>${taste.plays}</b><span>plays</span></div>
        <div class="taste-stat"><b>${taste.favorites}</b><span>favourites</span></div>
        <div class="taste-stat"><b>${taste.analyzed}</b><span>songs analyzed</span></div>
        <div class="taste-stat"><b>${taste.skips}</b><span>quick skips</span></div>
      </div>
      <div class="taste-tags">
        ${
          taste.topMoods.length
            ? taste.topMoods.map((m) => `<span class="taste-tag">${icon(MOODS.find((x) => x.id === m.id)?.icon || "sparkle")} ${esc(m.label)}</span>`).join("")
            : `<span class="taste-tag">${icon("wave")} Play songs to teach Reet AI your mood</span>`
        }
        ${taste.topArtist ? `<span class="taste-tag is-artist">${icon("mic")} ${esc(taste.topArtist)}</span>` : ""}
      </div>
    </section>`;

  const mostHTML = played.length
    ? `<div class="song-list">${played.map((s, i) => songRowHTML(s, { extra: `${s.playCount} play${s.playCount === 1 ? "" : "s"} · #${i + 1}` })).join("")}</div>`
    : `<div class="empty glass-soft" style="padding:24px 16px;border-style:solid">${icon("chart")}<h3>Nothing played yet</h3><p>Play a few songs and your most-loved tracks will be ranked here by Reet AI.</p></div>`;

  const yearHTML = groups
    .map(
      (g, i) => `<details class="year-group glass-soft" data-year-group="${esc(g.key)}"${i === 0 ? " open" : ""}>
        <summary>
          <span class="year-label">${esc(g.label)}</span>
          <span class="year-sub">${g.songs.length} song${g.songs.length === 1 ? "" : "s"}${g.year ? ` · ${esc(g.decade)}` : ""}</span>
          <span class="year-chev">${icon("chevron-down")}</span>
        </summary>
        <div class="year-body">
          <div class="year-tools">
            <button class="btn btn-glass" data-action="play-year" data-year="${esc(g.key)}">${icon("play")} Play ${esc(g.label)}</button>
          </div>
          <div class="song-list">${g.songs.map((s) => songRowHTML(s, { extra: s.year ? "" : "Year unknown" })).join("")}</div>
        </div>
      </details>`
    )
    .join("");

  const moodsHTML = MOODS.map((m) => {
    const n = counts[m.id] || 0;
    return `<div class="mood-card glass-soft" data-mood-card="${m.id}">
      <div class="mood-top">
        <span class="mood-ico">${icon(m.icon)}</span>
        <div class="mood-copy">
          <b>${esc(m.label)}</b>
          <span>${esc(m.hint)}</span>
        </div>
        <span class="mood-count">${n}</span>
      </div>
      <button class="btn btn-glass mood-play" data-action="play-mood" data-mood="${m.id}"${n ? "" : " disabled"}>${icon("play")} Play ${esc(m.label)}</button>
    </div>`;
  }).join("");

  return `${head}
    ${onlineCard}
    ${driveCard}
    ${tasteCard}

    <section class="shelf ai-section" id="aiMostPlayed">
      <div class="shelf-head">
        <h2>${icon("chart")} Most Played</h2>
        ${played.length ? `<button data-action="play-most">Play all</button>` : ""}
      </div>
      ${mostHTML}
    </section>

    <section class="shelf ai-section" id="aiByYear">
      <div class="shelf-head">
        <h2>${icon("calendar")} By Year</h2>
        <span class="ai-count">${groups.length} year${groups.length === 1 ? "" : "s"}</span>
      </div>
      <div class="year-list">${yearHTML}</div>
    </section>

    <section class="shelf ai-section" id="aiMoods">
      <div class="shelf-head">
        <h2>${icon("disc")} Moods</h2>
        <span class="ai-count">Tap play to start a mood mix</span>
      </div>
      <div class="mood-grid">${moodsHTML}</div>
    </section>`;
}

/* ------------------------------------------------------------------ */
/* photos                                                               */
/* ------------------------------------------------------------------ */

function renderPhotos() {
  const photos = state.photos;
  const newest = photos.slice().reverse();
  const bytes = photos.reduce((a, p) => a + (p.size || 0), 0);
  const limit = photoLimit();

  return `
    <div class="page-head">
      <div>
        <h1>Photos</h1>
        <p>${photos.length ? `${photos.length} of ${limit} photos in rotation` : "Your visual soundtrack"}</p>
      </div>
      <button class="icon-btn" data-action="import-photos" aria-label="Add photos">${icon("plus")}</button>
    </div>

    <div class="storage-strip glass-soft">
      ${icon("sparkle")}
      <div class="txt" style="flex:1;white-space:normal">Smart rotation — no photo repeats until every photo has been shown.</div>
    </div>

    <div class="photo-grid">
      <button class="photo-cell photo-add" data-action="import-photos">
        ${icon("image-plus")}
        <span>Add photos</span>
      </button>
      ${newest
        .map(
          (p) =>
            `<button class="photo-cell" data-action="view-photo" data-id="${p.id}" data-thumb="${p.id}" aria-label="View photo"></button>`
        )
        .join("")}
    </div>

    ${
      photos.length
        ? `<div class="storage-strip glass-soft" style="margin-top:16px">
            ${icon("folder")}
            <div class="bar"><i style="width:${Math.min(100, (photos.length / limit) * 100)}%"></i></div>
            <span class="txt">${photos.length} / ${limit} · ${fmtBytes(bytes)}</span>
          </div>`
        : `<div style="margin-top:16px">${emptyState({
            icon: "image-plus",
            title: "No photos yet",
            text: "Pick 50 or more photos from your gallery. Each song change crossfades to the next one, while a blurred copy glows behind the glass.",
            action: `<button class="btn btn-primary" data-action="import-photos" style="margin-top:6px">${icon("image-plus")} Import photos</button>`,
          })}</div>`
    }

    <div class="empty glass-soft" style="margin-top:16px;border-style:solid">
      ${icon("pin")}
      <h3>Pin a favourite</h3>
      <p>Open any song's menu → “Choose photo” to lock a specific photo to that song, or leave it on smart rotation.</p>
    </div>`;
}

/* ------------------------------------------------------------------ */
/* settings                                                             */
/* ------------------------------------------------------------------ */

function dbText(v) {
  return `${v > 0 ? "+" : ""}${v}`;
}

function eqBandHTML(i) {
  const v = state.settings.eqBands?.[i] ?? 0;
  const fill = ((v + 12) / 24) * 100;
  return `<div class="eq-band">
    <label for="eq${i}">${EQ_LABELS[i]}Hz</label>
    <input class="range" id="eq${i}" type="range" min="-12" max="12" step="1" value="${v}" data-eq="${i}" style="--fill:${fill}%" aria-label="${EQ_LABELS[i]} hertz">
    <output>${dbText(v)}</output>
  </div>`;
}

function settingButton({ ico, title, sub, action, attrs = "" }) {
  return `<button class="setting-row is-button" data-action="${action}" ${attrs}>
    <span class="setting-ico">${icon(ico)}</span>
    <span class="setting-main">
      <span class="setting-title">${esc(title)}</span>
      ${sub ? `<span class="setting-sub">${esc(sub)}</span>` : ""}
    </span>
    ${icon("chevron-right", "chev")}
  </button>`;
}

function renderSettings() {
  const s = state.settings;
  const accents = [
    ["aqua", "Aqua"],
    ["violet", "Violet"],
    ["rose", "Rose"],
    ["gold", "Gold"],
  ];
  const fxs = [
    ["full", "Full", "Maximum blur & water"],
    ["soft", "Soft", "Lighter on battery"],
    ["low", "Low", "Minimal effects"],
  ];
  const presetNames = Object.keys(EQ_PRESETS);
  const hasDemo = state.songs.some((x) => x.demo);

  return `
    <div class="page-head">
      <div>
        <h1>Settings</h1>
        <p>Make Reet Music yours</p>
      </div>
    </div>

    <div class="settings-group-label group-label">Appearance</div>
    <div class="settings-group glass">
      <div class="setting-row">
        <span class="setting-ico">${icon("sparkle")}</span>
        <span class="setting-main">
          <span class="setting-title">Accent colour</span>
          <span class="setting-sub">The glow that follows your music</span>
        </span>
      </div>
      <div class="accent-row">
        ${accents
          .map(
            ([name, label]) =>
              `<button class="accent-swatch sw-${name}${s.accent === name ? " is-on" : ""}" data-action="accent" data-value="${name}" aria-label="${label} accent" aria-pressed="${s.accent === name}"></button>`
          )
          .join("")}
      </div>
      <div class="setting-row">
        <span class="setting-ico">${icon("sun")}</span>
        <span class="setting-main">
          <span class="setting-title">Theme</span>
          <span class="setting-sub">Two looks — frosted midnight or airy white glass</span>
        </span>
      </div>
      <div class="theme-row">
        ${[
          ["midnight", "Midnight", "moon"],
          ["white", "White", "sun"],
        ]
          .map(
            ([key, label, ico]) =>
              `<button class="theme-chip${s.theme === key ? " is-on" : ""}" data-action="theme" data-value="${key}" aria-pressed="${s.theme === key}">
                ${icon(ico)}<b>${label}</b><span>${key === "white" ? "Bright pearl glass" : "Deep ocean glass"}</span>
              </button>`
          )
          .join("")}
      </div>
      <div class="setting-row">
        <span class="setting-ico">${icon("wave")}</span>
        <span class="setting-main">
          <span class="setting-title">Glass &amp; water</span>
          <span class="setting-sub">Lower it if the phone feels warm or slow</span>
        </span>
      </div>
      <div class="fx-row">
        ${fxs
          .map(
            ([key, label, sub]) =>
              `<button class="fx-chip${s.fx === key ? " is-on" : ""}" data-action="fx" data-value="${key}">
                <b>${label}</b><span>${sub}</span>
              </button>`
          )
          .join("")}
      </div>
      <div class="setting-row">
        <span class="setting-ico">${icon("disc")}</span>
        <span class="setting-main">
          <span class="setting-title">Performance mode</span>
          <span class="setting-sub">Turns off live water effects and extra blur</span>
        </span>
        <button class="switch" role="switch" aria-checked="${s.perf}" aria-label="Performance mode" data-action="toggle-perf"></button>
      </div>
    </div>

    <div class="group-label">Reet AI &amp; Drive</div>
    <div class="settings-group glass" id="settingsAi">
      <div class="setting-row">
        <span class="setting-ico">${icon("car")}</span>
        <span class="setting-main">
          <span class="setting-title">Drive Mode</span>
          <span class="setting-sub">Smart queue for the road · ${esc(driveMoodLabel())}</span>
        </span>
        <button class="switch" role="switch" aria-checked="${isDriveOn()}" aria-label="Drive Mode" data-action="toggle-drive"></button>
      </div>
      <div class="setting-row" style="flex-wrap:wrap">
        <span class="setting-ico">${icon("sparkle")}</span>
        <span class="setting-main">
          <span class="setting-title">Drive moods</span>
          <span class="setting-sub">Pick the vibe Reet AI should match (at least one)</span>
        </span>
        <div class="drive-moods" style="width:100%;margin-top:4px">${driveMoodChipsHTML()}</div>
      </div>
      <div class="setting-row">
        <span class="setting-ico">${icon("globe")}</span>
        <span class="setting-main">
          <span class="setting-title">Online search &amp; AI</span>
          <span class="setting-sub">Search songs, Wikipedia and the web when you ask · off = fully offline</span>
        </span>
        <button class="switch" role="switch" aria-checked="${s.aiOnline !== false}" aria-label="Online search and AI" data-action="toggle-ai-online"></button>
      </div>
      ${settingButton({ ico: "ai", title: "Open Reet AI", sub: "Most Played · By Year · Moods · taste profile", action: "open-ai" })}
      <div class="setting-row">
        <span class="setting-ico">${icon("info")}</span>
        <span class="setting-main">
          <span class="setting-sub">Reet AI's core stays on this device: Most Played, By Year, Moods, Taste and Drive Mode work offline with no account or API key. Online search only runs when you tap Ask or a quick prompt.</span>
        </span>
      </div>
    </div>

    <div class="group-label">Sound</div>
    <div class="settings-group glass" id="eqPanel">
      <div class="setting-row">
        <span class="setting-ico">${icon("sliders")}</span>
        <span class="setting-main">
          <span class="setting-title">Equalizer</span>
          <span class="setting-sub">5-band EQ with bass boost — live on the audio engine</span>
        </span>
      </div>
      <div class="eq-wrap">
        <div class="eq-presets">
          ${presetNames
            .map(
              (name) =>
                `<button class="chip${s.eqPreset === name ? " is-on" : ""}" data-action="eq-preset" data-preset="${name}" data-eq-preset="${name}">${name[0].toUpperCase() + name.slice(1)}</button>`
            )
            .join("")}
        </div>
        ${[0, 1, 2, 3, 4].map(eqBandHTML).join("")}
        <div class="eq-band">
          <label for="bassRange">Bass</label>
          <input class="range" id="bassRange" type="range" min="-6" max="12" step="1" value="${s.bass || 0}" data-bass="1" style="--fill:${(((s.bass || 0) + 6) / 18) * 100}%" aria-label="Bass boost">
          <output id="bassOut">${dbText(s.bass || 0)}</output>
        </div>
      </div>
    </div>

    <div class="group-label">Library &amp; storage</div>
    <div class="settings-group glass" id="settingsLibrary">
      ${
        state.native.available
          ? `<div class="setting-row" id="nativeSettingRow">
        <span class="setting-ico">${icon("library")}</span>
        <span class="setting-main">
          <span class="setting-title">Phone songs · auto-import</span>
          <span class="setting-sub">${esc(nativeStatusText())}</span>
        </span>
        <button class="ns-btn" data-action="${nativeActionForPermission()}" ${state.native.scanning || state.native.permission === "asking" ? "disabled" : ""}>${esc(nativeActionLabel())}</button>
      </div>
      ${
        state.native.blockedCount > 0
          ? settingButton({
              ico: "refresh",
              title: "Restore ignored phone songs",
              sub: `${state.native.blockedCount} removed from Reet Music · your files are still on the phone`,
              action: "native-unblock",
            })
          : ""
      }
      ${settingButton({ ico: "folder", title: "Import songs from file picker", sub: "MP3, M4A, FLAC, WAV — copied into Reet Music", action: "import-songs" })}`
          : settingButton({ ico: "library", title: "Import songs", sub: "MP3, M4A, FLAC, WAV — stored on this device", action: "import-songs" })
      }
      ${settingButton({ ico: "image-plus", title: "Import photos", sub: `${state.photos.length} of ${photoLimit()} photos used`, action: "import-photos" })}
      ${!hasDemo ? settingButton({ ico: "sparkle", title: "Load demo library", sub: "4 ambient songs + 10 photos to try the app", action: "demo" }) : ""}
      <div class="setting-row">
        <span class="setting-ico">${icon("folder")}</span>
        <span class="setting-main">
          <span class="setting-title">On-device storage</span>
          <span class="setting-sub" id="storageText">Calculating…</span>
          <span class="storage-bar"><i id="storageBar"></i></span>
        </span>
      </div>
    </div>

    <div class="about-card glass">
      <div class="logo">R</div>
      <h3>Reet Music</h3>
      <p>Version 1.3 · A water-clear music player where every song brings a new photo. No accounts, no cloud, no tracking — your library stays on this device; Reet AI goes online only when you ask.</p>
      <div style="display:flex;gap:8px;justify-content:center;flex-wrap:wrap;margin-top:14px">
        ${isAppShell() ? "" : `<button class="btn btn-glass" data-action="install-app">${icon("download")} Install app</button>`}
        <button class="btn btn-danger" data-action="reset-data">${icon("trash")} Reset all data</button>
      </div>
    </div>`;
}

function updateStorageUI() {
  storageUsage().then(({ usage, quota }) => {
    const text = $("#storageText");
    const bar = $("#storageBar");
    if (!text) return;
    text.textContent = `${fmtBytes(usage)} used${quota ? ` of ${fmtBytes(quota)}` : ""} · ${state.songs.length} songs · ${state.photos.length} photos`;
    if (bar && quota) bar.style.width = `${Math.min(100, (usage / quota) * 100)}%`;
  });
}

export function refreshEqUI() {
  const root = $("#eqPanel");
  if (!root) return;
  const s = state.settings;
  root.querySelectorAll("[data-eq-preset]").forEach((btn) => {
    btn.classList.toggle("is-on", btn.dataset.eqPreset === s.eqPreset);
  });
  root.querySelectorAll("[data-eq]").forEach((input) => {
    const i = Number(input.dataset.eq);
    const v = s.eqBands?.[i] ?? 0;
    input.value = v;
    input.style.setProperty("--fill", `${((v + 12) / 24) * 100}%`);
    const out = input.parentElement.querySelector("output");
    if (out) out.textContent = dbText(v);
  });
  const bass = $("#bassRange", root);
  if (bass) {
    const v = s.bass || 0;
    bass.value = v;
    bass.style.setProperty("--fill", `${((v + 6) / 18) * 100}%`);
    const out = $("#bassOut", root);
    if (out) out.textContent = dbText(v);
  }
}

/* ------------------------------------------------------------------ */
/* playlist                                                             */
/* ------------------------------------------------------------------ */

function renderPlaylist(id) {
  const playlist = playlistById(id);
  if (!playlist) {
    return `<div class="page-head"><div><h1>Playlist</h1><p>Not found</p></div></div>
      ${emptyState({
        icon: "playlist",
        title: "This playlist is gone",
        text: "It may have been deleted. Head back home to keep listening.",
        action: `<button class="btn btn-primary" data-action="go-home" style="margin-top:6px">${icon("home")} Go home</button>`,
      })}`;
  }
  const songs = playlist.songIds.map((sid) => songById(sid)).filter(Boolean);
  const total = songs.reduce((a, s) => a + (s.duration || 0), 0);
  const cover = songs.length ? photoForSong(songs[0]) : null;
  const coverStyle = cover ? "" : `style="background-image:${gradientFor("pl" + playlist.id)}"`;

  return `
    <div class="pl-hero">
      <div class="pl-cover"${cover ? ` data-thumb="${cover.id}"` : ""} ${coverStyle}></div>
      <div class="pl-cover-tile">${icon("playlist")}</div>
      <div class="pl-meta">
        <h1>${esc(playlist.name)}</h1>
        <p>${songs.length} song${songs.length === 1 ? "" : "s"}${songs.length ? ` · ${fmtTime(total)}` : ""}</p>
      </div>
    </div>
    <div class="pl-actions">
      <button class="btn btn-primary" data-action="play-playlist" data-id="${playlist.id}" ${songs.length ? "" : "disabled"}>${icon("play")} Play</button>
      <button class="btn btn-glass" data-action="shuffle-playlist" data-id="${playlist.id}" ${songs.length ? "" : "disabled"}>${icon("shuffle")} Shuffle</button>
      <button class="icon-btn" data-action="playlist-menu" data-id="${playlist.id}" aria-label="Playlist options">${icon("more")}</button>
    </div>
    ${
      songs.length
        ? `<div class="song-list">${songs.map((s) => songRowHTML(s, { playlistId: playlist.id })).join("")}</div>`
        : emptyState({
            icon: "playlist",
            title: "This playlist is empty",
            text: "Add songs from your library to start the mix.",
          })
    }
    <div style="margin-top:16px;display:flex;gap:8px;flex-wrap:wrap">
      <button class="btn btn-glass" data-action="playlist-add-songs" data-id="${playlist.id}">${icon("plus")} Add songs</button>
    </div>`;
}

/* ------------------------------------------------------------------ */
/* actions                                                              */
/* ------------------------------------------------------------------ */

async function toggleFavorite(id) {
  const song = songById(id);
  if (!song) return;
  song.favorite = !song.favorite;
  await dbPut("songs", song);
  emit("song-updated", song);
  toast(song.favorite ? "Added to favourites" : "Removed from favourites");
  if (state.view === "library" && state.filter === "favorites") refreshView();
}

async function completeOnboarding() {
  await setSetting("onboarded", true);
  requestPersistence();
  if (state.songs.length) toast("Welcome to Reet Music");
  renderRoute();
  if (state.native.available) autoSyncNative().catch(() => {});
}

function playlistSongs(playlist) {
  return playlist.songIds.map((sid) => songById(sid)).filter(Boolean);
}

/* ------------------------------------------------------------------ */
/* Reet AI + Drive Mode helpers                                          */
/* ------------------------------------------------------------------ */

async function startDriveMix() {
  if (!state.songs.length) {
    toast("Import songs first");
    return;
  }
  const built = buildDriveQueue(state.songs, getDriveMoods());
  if (!built.ids.length) {
    toast("No songs for the drive yet");
    return;
  }
  if (!isDriveOn()) await setSetting("driveMode", true);
  emit("drive");
  toast(`Drive Mode · ${driveMoodLabel()}`);
  await playNow(built.ids[0], built.ids, "Drive Mode");
}

async function stopDriveMode() {
  await setSetting("driveMode", false);
  emit("drive");
  toast("Drive Mode off");
}

async function changeDriveMood(moodId) {
  const res = await toggleDriveMood(moodId);
  if (!res.changed) {
    toast(res.reason === "last" ? "Keep at least one mood for the drive" : "That mood is unavailable");
    return;
  }
  emit("drive");
  toast(`Drive moods: ${driveMoodLabel(res.moods)}`);
  if (isDriveOn() && state.songs.length) {
    const built = buildDriveQueue(state.songs, getDriveMoods());
    if (built.ids.length) await playNow(built.ids[0], built.ids, "Drive Mode");
  }
}

registerActions({
  "import-songs": () => {
    closeSheet();
    document.getElementById("fileSongs")?.click();
  },
  "import-photos": () => {
    closeSheet();
    document.getElementById("filePhotos")?.click();
  },
  "finish-onboarding": () => completeOnboarding(),
  demo: async () => {
    if (ui.onboardingBusy) return;
    ui.onboardingBusy = true;
    try {
      await seedDemo();
      await setSetting("onboarded", true);
      requestPersistence();
      renderRoute();
    } catch (err) {
      console.error(err);
      toast("Demo could not load — import your own files");
    } finally {
      ui.onboardingBusy = false;
    }
  },
  "go-home": () => navigate("home"),
  "go-library": () => navigate("library"),
  filter: (ds) => {
    state.filter = ds.filter || "all";
    refreshView();
  },
  "play-song": (ds, el) => {
    let ids = state.songs.map((s) => s.id);
    let label = "Your library";
    if (state.view === "playlist" && state.playlistId) {
      const playlist = playlistById(state.playlistId);
      if (playlist) {
        ids = playlist.songIds;
        label = playlist.name;
      }
    } else if (state.view === "library") {
      ids = filteredSongs().map((s) => s.id);
      label = "Library";
    } else if (state.view === "ai") {
      const group = el?.closest?.("[data-year-group]");
      const most = el?.closest?.("#aiMostPlayed");
      if (group) {
        const key = group.dataset.yearGroup;
        const list = songsByTaste(
          state.songs.filter((s) => {
            const y = analyzeSong(s).year;
            return key === "unknown" ? !y : String(y) === key;
          })
        );
        ids = list.map((s) => s.id);
        label = `AI · ${key === "unknown" ? "Unknown year" : key}`;
      } else if (most) {
        const list = songsByTaste(mostPlayed(state.songs, 25));
        ids = list.map((s) => s.id);
        label = "Most played";
      } else {
        label = isDriveOn() ? "Drive Mode" : "Reet AI";
      }
    }
    playNow(ds.id, ids, label);
  },
  "play-recent": (ds) => {
    const ids = recentSongs().map((s) => s.id);
    playNow(ds.id, ids, "Recently played");
  },
  "shuffle-all": () => {
    const ids = shuffleArray(state.songs.map((s) => s.id));
    if (!ids.length) return;
    playNow(ids[0], ids, "Shuffled mix");
    toast(`Shuffling ${ids.length} songs`);
  },
  "hero-play": () => toggle(),
  "toggle-play": () => toggle(),
  fav: (ds) => toggleFavorite(ds.id),
  "open-playlist": (ds) => navigate("playlist", { id: ds.id }),
  "play-playlist": (ds) => {
    const playlist = playlistById(ds.id);
    if (!playlist) return;
    const songs = playlistSongs(playlist);
    if (!songs.length) return;
    playNow(songs[0].id, songs.map((s) => s.id), playlist.name);
  },
  "shuffle-playlist": (ds) => {
    const playlist = playlistById(ds.id);
    if (!playlist) return;
    const ids = shuffleArray(playlistSongs(playlist).map((s) => s.id));
    if (!ids.length) return;
    playNow(ids[0], ids, `${playlist.name} · shuffled`);
  },
  "playlist-menu": (ds) => openPlaylistMenu(ds.id),
  "playlist-add-songs": (ds) => openAddSongs(ds.id),
  accent: (ds) => {
    setSetting("accent", ds.value);
    $$(".accent-swatch").forEach((btn) => {
      const on = btn.dataset.value === ds.value;
      btn.classList.toggle("is-on", on);
      btn.setAttribute("aria-pressed", String(on));
    });
  },
  fx: (ds) => {
    setSetting("fx", ds.value);
    $$(".fx-chip").forEach((btn) =>
      btn.classList.toggle("is-on", btn.dataset.value === ds.value)
    );
  },
  "toggle-perf": async (ds, el) => {
    const next = !state.settings.perf;
    await setSetting("perf", next);
    el?.setAttribute("aria-checked", String(next));
  },
  "reset-data": async () => {
    const ok = await confirmDialog(
      "Reset all data?",
      "This removes every imported song, photo, playlist, lyric file and setting from Reet Music. Your original files on the phone are untouched.",
      "Reset everything"
    );
    if (!ok) return;
    resetNativeState();
    await resetEverything();
    try {
      sessionStorage.setItem("reet:skipNativeSync", "1");
    } catch {
      /* ignored */
    }
    toast("All data cleared");
    setTimeout(() => {
      location.hash = "#home";
      location.reload();
    }, 320);
  },
  "install-app": async () => {
    if (isAppShell()) {
      showDialog({
        title: "Reet Music app",
        text: "You are already using the Reet Music app on this device. It works fully offline; updates arrive as new app releases.",
        ok: "Got it",
        cancel: false,
      });
      return;
    }
    if (ui.installPrompt) {
      ui.installPrompt.prompt();
      try {
        await ui.installPrompt.userChoice;
      } catch {
        /* ignored */
      }
      ui.installPrompt = null;
      return;
    }
    showDialog({
      title: "Install Reet Music",
      text: "Open this page in Chrome, tap the menu ⋮ and choose “Add to Home screen” or “Install app”. When the page is served from localhost or HTTPS it installs like a real app and works offline.",
      ok: "Got it",
      cancel: false,
    });
  },
  "eq-preset": (ds) => {
    setEqPreset(ds.preset);
    refreshEqUI();
  },
  "native-allow": () => {
    requestPhoneAccess().catch(() => {});
  },
  "native-sync": () => {
    userSyncNative().catch(() => {});
  },
  "native-open-settings": () => openNativeSettings(),
  "native-unblock": () => {
    unblockNativeSongs().catch(() => {});
  },
  "toggle-ai-online": async (ds, el) => {
    const next = state.settings.aiOnline === false;
    el?.setAttribute("aria-checked", String(next));
    if (!next) stopOnlinePreview({ silent: true });
    await setSetting("aiOnline", next);
    if (state.view === "ai") refreshView();
    toast(next ? "Online search on" : "Online search off · Reet AI stays on-device");
  },
  "online-ask": (ds, el) => {
    const form = el?.closest?.(".online-form");
    const input = form?.querySelector("#aiQuery") || $("#aiQuery");
    const query = String(input?.value || state.online.query || "").trim();
    if (!query) {
      toast("Type a song, artist or question first");
      input?.focus?.();
      return;
    }
    if (state.settings.aiOnline === false) {
      toast("Turn on Online search in Settings first");
      return;
    }
    askOnline(query).catch(() => {});
  },
  "online-prompt": (ds) => {
    if (state.settings.aiOnline === false) {
      toast("Turn on Online search in Settings first");
      return;
    }
    askOnline(ds.query || "").catch(() => {});
  },
  "online-preview": (ds) => {
    toggleOnlinePreview(ds.id);
  },
  "online-play-local": async (ds) => {
    const ids = (state.online.local || []).map((s) => s.id);
    if (!ids.length) return;
    const first = ids.includes(ds.id) ? ds.id : ids[0];
    stopOnlinePreview({ silent: true });
    await playNow(first, ids, "Reet AI · Search");
  },
  theme: (ds) => {
    const value = ds.value === "white" ? "white" : "midnight";
    setSetting("theme", value);
    $$(".theme-chip").forEach((btn) => {
      const on = btn.dataset.value === value;
      btn.classList.toggle("is-on", on);
      btn.setAttribute("aria-pressed", String(on));
    });
    toast(value === "white" ? "White theme on" : "Midnight theme on");
  },
  "open-ai": () => navigate("ai"),
  "toggle-drive": async () => {
    if (isDriveOn()) await stopDriveMode();
    else await startDriveMix();
  },
  "drive-play": () => startDriveMix(),
  "drive-mood": (ds) => changeDriveMood(ds.mood),
  "play-most": async () => {
    const list = mostPlayed(state.songs, 25);
    if (!list.length) {
      toast("Play a few songs first — Reet AI is still learning your taste");
      return;
    }
    await playNow(list[0].id, list.map((s) => s.id), "Most played");
  },
  "play-mood": async (ds) => {
    const mood = MOOD_LABELS[ds.mood];
    if (!mood) return;
    const list = songsByTaste(songsForMood(state.songs, ds.mood));
    if (!list.length) {
      toast(`No songs in ${mood} mood yet`);
      return;
    }
    toast(`${mood} mix · ${list.length} song${list.length === 1 ? "" : "s"}`);
    await playNow(list[0].id, list.map((s) => s.id), `AI · ${mood}`);
  },
  "play-year": async (ds) => {
    const unknown = ds.year === "unknown";
    const label = unknown ? "Unknown year" : String(ds.year || "");
    if (!label) return;
    const list = songsByTaste(
      state.songs.filter((s) => {
        const y = analyzeSong(s).year;
        return unknown ? !y : String(y) === label;
      })
    );
    if (!list.length) {
      toast(`No songs from ${label}`);
      return;
    }
    toast(`${label} mix · ${list.length} song${list.length === 1 ? "" : "s"}`);
    await playNow(list[0].id, list.map((s) => s.id), `AI · ${label}`);
  },
});
