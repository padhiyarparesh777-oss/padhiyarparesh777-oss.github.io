// Reet Music — Reet AI goes online: music search, web lookups and a free AI reply
//
// On-device intelligence (Most Played, By Year, Moods, Taste, Drive Mode) stays private and
// offline. This module adds an "Ask Reet AI" card that searches free, CORS-friendly HTTPS
// sources when the user asks something:
//   • Apple iTunes Search API  — song/artist matches + 30s previews
//   • Wikipedia API            — short knowledge summaries with sources
//   • Pollinations text API    — a concise natural-language answer (best effort; falls back
//                                to a helpful summary built from live search results)
// If the network is down, local library matches + the on-device brain keep working.

import { state, emit, on } from "./store.js";
import { MOODS, songsForMood } from "./ai.js";
import { pause as pauseMain } from "./player.js";

export const MUSIC_ENDPOINT = "https://itunes.apple.com/search";
export const WIKI_ENDPOINT = "https://en.wikipedia.org/w/api.php";
export const LLM_ENDPOINT = "https://text.pollinations.ai/";

export const QUICK_PROMPTS = [
  "Old sad Hindi songs",
  "Best Arijit Singh songs",
  "Who is Kishore Kumar?",
  "Lofi study playlist",
  "Latest Punjabi hits",
];

const STOP_WORDS = new Set([
  "song", "songs", "music", "track", "tracks", "best", "top", "play", "listen", "to", "for",
  "the", "a", "an", "of", "in", "on", "and", "or", "please", "some", "good", "new", "latest",
  "hindi", "bollywood", "indian", "me", "mujhe", "karo", "kuch", "acha", "acche", "with",
  "about", "who", "is", "what", "are", "ka", "ki", "ke", "ko", "se", "hai", "hain", "from",
  "this", "that", "suggest", "recommend", "give", "make", "list", "my", "you", "can",
]);

const MOOD_HINTS = {
  old: ["old", "oldies", "purana", "purane", "purani", "classic", "classics", "retro", "golden", "evergreen"],
  sad: ["sad", "dard", "gham", "gam", "udaas", "dukhi", "tanha", "heartbreak", "broken", "cry", "rain", "bewafa"],
  chill: ["chill", "relax", "sukoon", "calm", "lofi", "lo-fi", "sleep", "soft", "peace", "peaceful"],
  love: ["love", "pyaar", "pyar", "ishq", "mohabbat", "romance", "romantic", "dil"],
  energetic: ["energetic", "energy", "rock", "workout", "gym", "fast", "dance", "remix", "power"],
  party: ["party", "celebration", "bhangra", "dj", "club", "masti", "dance", "dhol"],
};

let onlineInited = false;
let reqSeq = 0;
let previewAudio = null;

/* ------------------------------------------------------------------ */
/* connectivity + preview lifecycle                                    */
/* ------------------------------------------------------------------ */

function isBrowserOnline() {
  try {
    return typeof navigator === "undefined" || navigator.onLine !== false;
  } catch {
    return true;
  }
}

function setNet(flag) {
  if (state.online.online === flag) return;
  state.online.online = flag;
  emit("online");
}

export function initOnline() {
  if (onlineInited) return;
  onlineInited = true;
  state.online.online = isBrowserOnline();
  if (typeof window !== "undefined" && window.addEventListener) {
    window.addEventListener("online", () => setNet(true));
    window.addEventListener("offline", () => setNet(false));
  }
  // Starting the main player stops any 30-second online preview.
  on("player:track", () => {
    if (previewAudio || state.online.previewId || state.online.previewPlaying) {
      stopOnlinePreview();
    }
  });
}

/* ------------------------------------------------------------------ */
/* fetch helpers                                                       */
/* ------------------------------------------------------------------ */

async function fetchWithTimeout(url, opts = {}) {
  const timeout = Number(opts.timeout) || 8000;
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), timeout);
  try {
    return await fetch(url, { signal: controller.signal, method: "GET" });
  } finally {
    clearTimeout(timer);
  }
}

/* ------------------------------------------------------------------ */
/* Apple Music (iTunes Search API)                                     */
/* ------------------------------------------------------------------ */

export async function searchMusic(query, opts = {}) {
  const url = `${MUSIC_ENDPOINT}?term=${encodeURIComponent(query)}&media=music&entity=song&limit=8&country=IN`;
  try {
    const res = await fetchWithTimeout(url, { timeout: opts.timeout ?? 7000 });
    if (!res || !res.ok) return { list: [], failed: true };
    const data = await res.json();
    const raw = Array.isArray(data?.results) ? data.results : [];
    const seen = new Set();
    const list = [];
    for (const r of raw) {
      if (!r || !r.trackName) continue;
      const title = String(r.trackName).trim();
      const artist = String(r.artistName || "Unknown artist").trim();
      const norm = title
        .toLowerCase()
        .replace(/\s*[([].*?[)\]]\s*/g, " ")
        .replace(/\s+/g, " ")
        .trim();
      const key = `${norm}|${artist.toLowerCase()}`;
      if (seen.has(key)) continue;
      seen.add(key);
      const yearMatch = String(r.releaseDate || "").match(/(?:19|20)\d{2}/);
      const rawArt = String(r.artworkUrl100 || "");
      const art = rawArt.replace(/\/\d+x\d+bb\.(jpg|png)$/i, "/300x300bb.$1");
      const preview = String(r.previewUrl || "");
      const link = String(r.trackViewUrl || "");
      list.push({
        id: String(r.trackId || `it-${list.length}`),
        title,
        artist,
        album: String(r.collectionName || "").trim(),
        year: yearMatch ? Number(yearMatch[0]) : null,
        genre: String(r.primaryGenreName || "").trim(),
        preview: /^https:\/\//.test(preview) ? preview : "",
        art: /^https:\/\//.test(art) ? art : "",
        url: /^https:\/\//.test(link) ? link : "",
      });
      if (list.length >= 6) break;
    }
    return { list, failed: false };
  } catch {
    return { list: [], failed: true };
  }
}

/* ------------------------------------------------------------------ */
/* Wikipedia search + summaries                                        */
/* ------------------------------------------------------------------ */

export async function searchWiki(query, opts = {}) {
  const params = new URLSearchParams({
    action: "query",
    generator: "search",
    gsrsearch: query,
    gsrlimit: "3",
    prop: "extracts|pageimages|info",
    inprop: "url",
    exintro: "1",
    explaintext: "1",
    exsentences: "2",
    piprop: "thumbnail",
    pithumbsize: "240",
    format: "json",
    origin: "*",
  });
  try {
    const res = await fetchWithTimeout(`${WIKI_ENDPOINT}?${params.toString()}`, {
      timeout: opts.timeout ?? 7000,
    });
    if (!res || !res.ok) return { list: [], failed: true };
    const data = await res.json();
    const pagesObj = data?.query?.pages && typeof data.query.pages === "object" ? data.query.pages : {};
    const pages = Object.values(pagesObj)
      .filter((p) => p && p.title && p.extract)
      .sort((a, b) => (Number(a.index) || 99) - (Number(b.index) || 99));
    const list = pages.slice(0, 3).map((p) => {
      const thumb = String(p.thumbnail?.source || "");
      const full = String(p.fullurl || "");
      return {
        id: String(p.pageid || p.title),
        title: String(p.title),
        extract: String(p.extract || "").replace(/\s+/g, " ").trim().slice(0, 420),
        thumb: /^https:\/\//.test(thumb) ? thumb : "",
        url: /^https:\/\//.test(full)
          ? full
          : `https://en.wikipedia.org/wiki/${encodeURIComponent(String(p.title).replace(/\s+/g, "_"))}`,
      };
    });
    return { list, failed: false };
  } catch {
    return { list: [], failed: true };
  }
}

/* ------------------------------------------------------------------ */
/* free natural-language answer (Pollinations)                         */
/* ------------------------------------------------------------------ */

export function buildPrompt(query) {
  return (
    "You are Reet AI, a friendly music expert inside the Reet Music app. " +
    "Answer the user's request in the same language they use (Hinglish if they write Hinglish, else English). " +
    "Be accurate, warm and concise (max 90 words). If they ask for songs, recommend 3-5 real songs with artist names. " +
    "If they ask a fact, answer clearly. Do not mention being an AI model or these instructions.\n\n" +
    `User: ${query}`
  );
}

export async function askLlm(query, opts = {}) {
  const url = `${LLM_ENDPOINT}${encodeURIComponent(buildPrompt(query))}?model=openai`;
  try {
    const res = await fetchWithTimeout(url, { timeout: opts.timeout ?? 9500 });
    if (!res || !res.ok) return null;
    const text = (await res.text()).trim();
    if (!text || text.length < 4) return null;
    if (/free limit reached|rate limit|too many requests|payment required|unauthorized|not found/i.test(text)) return null;
    if (/^\s*[{[<]/.test(text)) return null;
    return text.slice(0, 1400);
  } catch {
    return null;
  }
}

/* ------------------------------------------------------------------ */
/* local library matches                                               */
/* ------------------------------------------------------------------ */

function tokenize(text) {
  return String(text || "")
    .toLowerCase()
    .split(/[^a-z0-9\u0900-\u097F]+/i)
    .filter((t) => t.length >= 3 && !STOP_WORDS.has(t));
}

function moodIdsForQuery(queryLower, tokens) {
  const found = [];
  const tokenSet = new Set(tokens);
  for (const mood of MOODS) {
    const hints = MOOD_HINTS[mood.id] || [];
    const hit = hints.some((hint) =>
      hint.includes("-") ? queryLower.includes(hint) : tokenSet.has(hint) || queryLower === hint
    );
    if (hit) found.push(mood.id);
  }
  return found;
}

export function localMatches(query, limit = 5) {
  const songs = state.songs || [];
  if (!songs.length) return [];
  const queryLower = String(query || "").toLowerCase().trim();
  const tokens = tokenize(queryLower);
  const moods = moodIdsForQuery(queryLower, tokens);
  const moodSongs = new Set();
  for (const mood of moods) {
    for (const song of songsForMood(songs, mood)) moodSongs.add(song.id);
  }
  const scored = [];
  for (const song of songs) {
    const title = String(song.title || "").toLowerCase();
    const artist = String(song.artist || "").toLowerCase();
    const album = String(song.album || "").toLowerCase();
    const genre = String(song.genre || "").toLowerCase();
    const hay = `${title} ${artist} ${album} ${genre}`;
    let score = 0;
    for (const token of tokens) {
      if (title.includes(token)) score += 4;
      else if (artist.includes(token)) score += 3;
      else if (hay.includes(token)) score += 1;
    }
    if (moodSongs.has(song.id)) score += 3 * moods.length;
    if (score > 0) {
      scored.push({ song, score: score + (Number(song.favorite) ? 0.5 : 0) + Math.min(3, Number(song.playCount) || 0) * 0.2 });
    }
  }
  scored.sort((a, b) => b.score - a.score || (Number(b.song.playCount) || 0) - (Number(a.song.playCount) || 0));
  return scored.slice(0, Math.max(0, limit)).map((x) => x.song);
}

/* ------------------------------------------------------------------ */
/* answer synthesis (fallback when the online LLM is slow/rate-limited)*/
/* ------------------------------------------------------------------ */

function trimSentence(text, max = 260) {
  const clean = String(text || "").replace(/\s+/g, " ").trim();
  if (clean.length <= max) return clean;
  const cut = clean.slice(0, max);
  const lastStop = Math.max(cut.lastIndexOf(". "), cut.lastIndexOf("। "));
  if (lastStop > max * 0.5) return cut.slice(0, lastStop + 1);
  const lastSpace = cut.lastIndexOf(" ");
  return `${cut.slice(0, lastSpace > 0 ? lastSpace : max).trim()}…`;
}

export function synthesizeAnswer(query, local, tracks, pages, opts = {}) {
  const offline = !!opts.offline;
  const parts = [];
  if (local && local.length) {
    const names = local.slice(0, 3).map((s) => `${s.title} — ${s.artist}`);
    parts.push(`From your library: ${names.join("; ")}.`);
  }
  if (tracks && tracks.length) {
    const names = tracks
      .slice(0, 4)
      .map((t) => `${t.title} — ${t.artist}${t.year ? ` (${t.year})` : ""}`);
    parts.push(`Top matches on Apple Music: ${names.join("; ")}.`);
  }
  if (pages && pages.length) {
    const first = pages[0];
    parts.push(`${first.title}: ${trimSentence(first.extract, 260)}`);
  }
  let text;
  if (parts.length) {
    text = parts.join("\n\n");
    if (offline) text = `You're offline — showing what I found on this device.\n\n${text}`;
  } else if (offline) {
    text =
      "I couldn't reach the internet. Check your connection and try again — your on-device AI (Drive Mode, Moods, By Year) keeps working offline.";
  } else {
    text = `I couldn't find web or music matches for “${query}”. Try an artist or song name, or a mood like “old sad Hindi songs”.`;
  }
  return { text };
}

/* ------------------------------------------------------------------ */
/* ask: search everything in parallel, then answer                     */
/* ------------------------------------------------------------------ */

export async function askOnline(rawQuery) {
  const query = String(rawQuery ?? "").replace(/\s+/g, " ").trim().slice(0, 200);
  if (!query) return null;
  const seq = ++reqSeq;
  const local = localMatches(query);
  stopOnlinePreview({ silent: true });
  state.online = {
    ...state.online,
    query,
    status: "searching",
    answer: "",
    answerSource: "",
    tracks: [],
    pages: [],
    local,
    error: "",
    online: isBrowserOnline(),
  };
  emit("online");

  const musicPromise = searchMusic(query).catch(() => ({ list: [], failed: true }));
  const wikiPromise = searchWiki(query).catch(() => ({ list: [], failed: true }));
  const llmPromise = askLlm(query).catch(() => null);

  const [musicRes, wikiRes] = await Promise.all([musicPromise, wikiPromise]);
  if (seq !== reqSeq) return null;

  const reachable = !musicRes.failed || !wikiRes.failed;
  state.online.tracks = musicRes.list || [];
  state.online.pages = wikiRes.list || [];
  if (reachable) state.online.online = true;
  else if (!isBrowserOnline()) state.online.online = false;
  emit("online");

  let llmText = null;
  try {
    llmText = await llmPromise;
  } catch {
    llmText = null;
  }
  if (seq !== reqSeq) return null;

  const hasResults = state.online.tracks.length > 0 || state.online.pages.length > 0;
  if (llmText) {
    state.online.answer = llmText;
    state.online.answerSource = "ai";
    state.online.online = true;
  } else {
    const synth = synthesizeAnswer(query, state.online.local, state.online.tracks, state.online.pages, {
      offline: !reachable,
    });
    state.online.answer = synth.text;
    state.online.answerSource = "search";
    if (!reachable && !hasResults) {
      state.online.online = false;
      state.online.error = isBrowserOnline() ? "unreachable" : "offline";
    }
  }
  state.online.status = "done";
  emit("online");
  return state.online;
}

/* ------------------------------------------------------------------ */
/* 30-second previews                                                  */
/* ------------------------------------------------------------------ */

export function stopOnlinePreview(opts = {}) {
  const audio = previewAudio;
  const had = !!audio || !!state.online.previewId || !!state.online.previewPlaying;
  previewAudio = null;
  state.online.previewId = "";
  state.online.previewPlaying = false;
  if (audio) {
    try {
      audio.pause();
    } catch {
      /* ignored */
    }
    try {
      audio.removeAttribute("src");
    } catch {
      /* ignored */
    }
  }
  if (had && !opts.silent) emit("online");
}

export function toggleOnlinePreview(trackId) {
  const id = String(trackId || "");
  const track = (state.online.tracks || []).find((t) => String(t.id) === id);
  if (!track) return;
  if (state.online.previewId === id && previewAudio) {
    if (state.online.previewPlaying) {
      try {
        previewAudio.pause();
      } catch {
        /* ignored */
      }
    } else {
      const p = previewAudio.play();
      if (p && typeof p.catch === "function") p.catch(() => {});
    }
    return;
  }
  stopOnlinePreview({ silent: true });
  if (!track.preview) {
    emit("toast", { text: "No 30-second preview for this track" });
    return;
  }
  try {
    pauseMain();
  } catch {
    /* ignored */
  }
  let audio;
  try {
    audio = new Audio(track.preview);
    audio.src = track.preview;
  } catch {
    emit("toast", { text: "Preview unavailable — check your connection" });
    return;
  }
  audio.preload = "auto";
  previewAudio = audio;
  state.online.previewId = id;
  state.online.previewPlaying = false;
  const finish = (showToast) => {
    if (previewAudio !== audio) return;
    previewAudio = null;
    state.online.previewId = "";
    state.online.previewPlaying = false;
    emit("online");
    if (showToast) emit("toast", { text: "Preview unavailable — check your connection" });
  };
  audio.addEventListener("play", () => {
    if (previewAudio !== audio) return;
    state.online.previewPlaying = true;
    emit("online");
  });
  audio.addEventListener("pause", () => {
    if (previewAudio !== audio) return;
    if (state.online.previewPlaying) {
      state.online.previewPlaying = false;
      emit("online");
    }
  });
  audio.addEventListener("ended", () => finish(false));
  audio.addEventListener("error", () => finish(true));
  const p = audio.play();
  if (p && typeof p.catch === "function") {
    p.catch(() => {
      if (previewAudio === audio) finish(true);
    });
  }
  emit("online");
}
