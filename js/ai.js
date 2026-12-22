// Reet Music — Reet AI: free, private, on-device music intelligence
// Reads titles, albums, genres, years and your listening habits. No network, no API key.

import { state, setSetting, dbPut, emit } from "./store.js";
import { normalizeYear } from "./util.js";

export const OLD_CUTOFF = 2005;
export const DEFAULT_DRIVE_MOODS = ["old", "sad"];
export const DRIVE_LIMIT = 25;

export const MOODS = [
  { id: "old", label: "Old", icon: "disc", hint: "Classics before 2006" },
  { id: "sad", label: "Sad", icon: "moon", hint: "Slow, emotional, rainy" },
  { id: "chill", label: "Chill", icon: "wave", hint: "Calm, dreamy, soft" },
  { id: "love", label: "Love", icon: "heart", hint: "Romance & affection" },
  { id: "energetic", label: "Energetic", icon: "sparkle", hint: "Fast, loud, driving" },
  { id: "party", label: "Party", icon: "play", hint: "Dance & celebrate" },
];

export const MOOD_LABELS = Object.fromEntries(MOODS.map((m) => [m.id, m.label]));

const MOOD_WORDS = {
  old: [
    "retro", "classic", "classics", "old", "oldies", "golden", "vintage", "evergreen",
    "evergreens", "yaadon", "purana", "purani", "puraane", "70s", "80s", "90s", "60s",
    "1970", "1980", "1990", "memory lane",
  ],
  sad: [
    "sad", "sadness", "cry", "crying", "cried", "tears", "tear", "alone", "lonely",
    "heartbreak", "heartbroken", "broken", "miss", "missing", "regret", "pain", "hurt",
    "hurts", "goodbye", "farewell", "lost", "blue", "rain", "raining", "memories",
    "memory", "sorrow", "grief", "depressed", "empty", "silence", "dark", "darkness",
    "wound", "wounds", "let her go", "let him go", "without you", "yaad", "yaadein",
    "dard", "tanha", "tanhai", "judai", "judaai", "ruswai", "aansu", "ansu", "barbaad",
    "bewafa", "gham", "gam", "roke", "ashq", "khamoshi",
  ],
  chill: [
    "chill", "lofi", "lo-fi", "acoustic", "slow", "calm", "sleep", "dream", "dreamy",
    "ocean", "wave", "waves", "breeze", "wind", "river", "ambient", "relax", "soft",
    "sunset", "sunrise", "moon", "night", "coffee", "float", "floating", "drift",
    "peace", "peaceful", "sukoon", "shanti", "raat", "dheere", "tide", "tides",
    "horizon", "glass", "rain", "cloud", "clouds", "breath", "breathe", "still",
  ],
  love: [
    "love", "loves", "loving", "loved", "pyaar", "pyar", "ishq", "dil", "heart",
    "hearts", "baby", "sweetheart", "darling", "romance", "romantic", "kiss", "forever",
    "together", "mohabbat", "mohabat", "sanam", "jaan", "jaana", "dilbar", "prem",
    "kabhi", "tum", "tere", "meri", "humsafar", "valentine", "crush", "beloved",
  ],
  energetic: [
    "rock", "remix", "edm", "dance", "bass", "drop", "power", "run", "running", "fire",
    "wild", "fast", "club", "beat", "trap", "rap", "hiphop", "hip-hop", "metal", "punk",
    "anthem", "rise", "rising", "bounce", "jump", "thunder", "storm", "fighter",
    "strong", "jung", "josh", "dhamaka", "blast", "turbo", "speed", "charge",
  ],
  party: [
    "party", "club", "dance", "dancing", "dhol", "bhangra", "celebration", "celebrate",
    "birthday", "dj", "remix", "happy", "fun", "masti", "nach", "naach", "enjoy",
    "holiday", "festival", "disco", "groove", "shake", "tonight",
  ],
};

const GENRE_WORDS = {
  old: [
    "oldies", "classic rock", "classical", "retro", "evergreen", "vintage", "old school",
    "60s", "70s", "80s", "90s", "doo-wop", "rock and roll", "rock & roll", "rock n roll",
    "ghazal", "qawwali", "sufi",
  ],
  sad: ["sad", "ballad", "blues", "emo", "tragic", "slow rock", "ghazal", "sufi"],
  chill: [
    "acoustic", "ambient", "chill", "chillout", "chill-out", "lofi", "lo-fi", "downtempo",
    "easy listening", "new age", "soft rock", "soul", "r&b", "jazz", "folk", "indie folk",
    "dream pop", "shoegaze", "synth", "synthwave", "new wave", "space",
  ],
  love: ["love", "romantic", "romance", "r&b", "soul", "sufi"],
  energetic: [
    "rock", "metal", "punk", "edm", "dance", "house", "techno", "trance", "dubstep",
    "drum and bass", "dnb", "hip-hop", "hip hop", "rap", "trap", "hardcore", "electro",
    "grunge", "industrial", "rock & roll", "rock and roll",
  ],
  party: [
    "party", "dance", "disco", "funk", "house", "edm", "bhangra", "dhol", "latin",
    "reggaeton", "club", "dance pop", "electropop", "k-pop", "j-pop",
  ],
};

const regexCache = new Map();

function wordRegex(word) {
  let re = regexCache.get(word);
  if (!re) {
    const safe = String(word).replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
    re = new RegExp(`(?:^|[^a-z0-9])${safe}(?:$|[^a-z0-9])`, "i");
    regexCache.set(word, re);
  }
  return re;
}

function countHits(text, words) {
  if (!text) return 0;
  let hits = 0;
  for (const word of words) {
    if (wordRegex(word).test(text)) hits++;
  }
  return hits;
}

function clean(value) {
  return String(value || "").toLowerCase().replace(/_/g, " ");
}

export function decadeOf(year) {
  const y = normalizeYear(year);
  if (!y) return "Unknown year";
  return `${Math.floor(y / 10) * 10}s`;
}

function computeAnalysis(song) {
  const title = clean(song.title);
  const album = clean(song.album);
  const artist = clean(song.artist);
  const genre = clean(song.genre);
  const year = normalizeYear(song.year);
  const scores = {};

  for (const mood of MOODS) {
    const words = MOOD_WORDS[mood.id] || [];
    const genreWords = GENRE_WORDS[mood.id] || [];
    let score =
      countHits(title, words) * 3 +
      countHits(album, words) * 1.5 +
      countHits(artist, words) * 0.75 +
      countHits(genre, words) * 1.5 +
      countHits(genre, genreWords) * 2.5;

    if (mood.id === "old" && year && year <= OLD_CUTOFF) score += 3;
    if (score >= 2) scores[mood.id] = Math.round(score * 10) / 10;
  }

  const moods = MOODS.map((m) => m.id).filter((id) => scores[id] > 0);
  if (!moods.length) moods.push("chill");

  return {
    year,
    decade: decadeOf(year),
    moods,
    primary: moods[0],
    scores,
  };
}

const analysisCache = new Map();

export function analyzeSong(song) {
  if (!song) return { year: null, decade: "Unknown year", moods: [], primary: "", scores: {} };
  const year = normalizeYear(song.year);
  const key = `${song.id}|${song.title || ""}|${song.album || ""}|${song.artist || ""}|${year || ""}|${song.genre || ""}`;
  let info = analysisCache.get(key);
  if (!info) {
    info = computeAnalysis(song);
    if (analysisCache.size > 1500) analysisCache.clear();
    analysisCache.set(key, info);
  }
  return info;
}

/* ------------------------------------------------------------------ */
/* library views: by year, most played, moods                          */
/* ------------------------------------------------------------------ */

export function groupByYear(songs = state.songs) {
  const map = new Map();
  for (const song of songs || []) {
    const info = analyzeSong(song);
    const key = info.year ? String(info.year) : "unknown";
    if (!map.has(key)) {
      map.set(key, {
        key,
        year: info.year,
        label: info.year ? String(info.year) : "Unknown year",
        decade: info.decade,
        songs: [],
      });
    }
    map.get(key).songs.push(song);
  }
  const groups = [...map.values()];
  groups.sort((a, b) => {
    if (a.year && b.year) return b.year - a.year;
    if (a.year) return -1;
    if (b.year) return 1;
    return 0;
  });
  return groups;
}

export function byDecade(songs = state.songs) {
  const map = new Map();
  for (const song of songs || []) {
    const info = analyzeSong(song);
    const label = info.decade;
    if (!map.has(label)) map.set(label, { decade: label, songs: [] });
    map.get(label).songs.push(song);
  }
  return [...map.values()].sort((a, b) => {
    if (a.decade === "Unknown year") return 1;
    if (b.decade === "Unknown year") return -1;
    return Number(b.decade.slice(0, 4)) - Number(a.decade.slice(0, 4));
  });
}

export function mostPlayed(songs = state.songs, limit = 6) {
  return (songs || [])
    .filter((s) => (Number(s.playCount) || 0) > 0)
    .slice()
    .sort(
      (a, b) =>
        (Number(b.playCount) || 0) - (Number(a.playCount) || 0) ||
        (b.favorite ? 1 : 0) - (a.favorite ? 1 : 0) ||
        (Number(b.lastPlayed) || 0) - (Number(a.lastPlayed) || 0)
    )
    .slice(0, Math.max(0, limit));
}

export function songsForMood(songs = state.songs, moodId = "old") {
  return (songs || []).filter((s) => analyzeSong(s).moods.includes(moodId));
}

export function songsForMoods(songs = state.songs, moods = getDriveMoods()) {
  const set = new Set(moods && moods.length ? moods : DEFAULT_DRIVE_MOODS);
  return (songs || []).filter((s) => analyzeSong(s).moods.some((m) => set.has(m)));
}

export function moodCounts(songs = state.songs) {
  const counts = Object.fromEntries(MOODS.map((m) => [m.id, 0]));
  for (const song of songs || []) {
    for (const mood of analyzeSong(song).moods) {
      if (mood in counts) counts[mood]++;
    }
  }
  return counts;
}

/* ------------------------------------------------------------------ */
/* taste profile (learned from plays, completions, favourites, skips)  */
/* ------------------------------------------------------------------ */

export function tasteScore(song) {
  if (!song) return 0;
  const plays = Number(song.playCount) || 0;
  const completed = Number(song.completedCount) || 0;
  const skips = Number(song.skipCount) || 0;
  let score = (song.favorite ? 28 : 0) + plays * 5 + completed * 2 - skips * 6;
  const last = Number(song.lastPlayed) || 0;
  if (last) {
    const hours = (Date.now() - last) / 3600000;
    if (hours >= 0 && hours < 0.5) score -= 10;
    else if (hours < 4) score -= 4;
  }
  return score;
}

export function tasteSummary(songs = state.songs) {
  const list = songs || [];
  let plays = 0;
  let favorites = 0;
  let skips = 0;
  const moodScore = new Map(MOODS.map((m) => [m.id, 0]));
  const artistScore = new Map();

  for (const song of list) {
    const p = Number(song.playCount) || 0;
    plays += p;
    if (song.favorite) favorites++;
    skips += Number(song.skipCount) || 0;
    const info = analyzeSong(song);
    const weight = 1 + p * 2 + (song.favorite ? 3 : 0) + (Number(song.completedCount) || 0) * 2;
    for (const mood of info.moods) {
      moodScore.set(mood, (moodScore.get(mood) || 0) + weight);
    }
    const artist = (song.artist || "Unknown artist").trim();
    artistScore.set(artist, (artistScore.get(artist) || 0) + p * 3 + (song.favorite ? 4 : 0) + 1);
  }

  const topMoods = MOODS.map((m) => ({ id: m.id, label: m.label, score: moodScore.get(m.id) || 0 }))
    .filter((x) => x.score > 0)
    .sort((a, b) => b.score - a.score)
    .slice(0, 3);
  const topArtist =
    [...artistScore.entries()].sort((a, b) => b[1] - a[1])[0]?.[0] || "";

  return { plays, favorites, skips, topMoods, topArtist, analyzed: list.length };
}

export async function noteSkip(song) {
  if (!song) return;
  song.skipCount = (Number(song.skipCount) || 0) + 1;
  song.lastSkipped = Date.now();
  try {
    await dbPut("songs", song);
  } catch {
    /* in-memory value is still updated */
  }
  emit("ai:update");
}

export async function noteCompleted(song) {
  if (!song) return;
  song.completedCount = (Number(song.completedCount) || 0) + 1;
  try {
    await dbPut("songs", song);
  } catch {
    /* in-memory value is still updated */
  }
  emit("ai:update");
}

/* ------------------------------------------------------------------ */
/* Drive Mode                                                          */
/* ------------------------------------------------------------------ */

export function getDriveMoods() {
  const mood = state.settings.driveMoods;
  const list = Array.isArray(mood) ? mood.filter((m) => MOOD_LABELS[m]) : [];
  return list.length ? list : [...DEFAULT_DRIVE_MOODS];
}

export async function toggleDriveMood(moodId) {
  if (!MOOD_LABELS[moodId]) return { changed: false, moods: getDriveMoods(), reason: "unknown" };
  const current = getDriveMoods();
  let next;
  if (current.includes(moodId)) {
    next = current.filter((m) => m !== moodId);
    if (!next.length) return { changed: false, moods: current, reason: "last" };
  } else {
    next = MOODS.map((m) => m.id).filter((id) => current.includes(id) || id === moodId);
  }
  await setSetting("driveMoods", next);
  return { changed: true, moods: next };
}

export function isDriveOn() {
  return state.settings.driveMode === true;
}

export function driveMoodLabel(moods = getDriveMoods()) {
  const list = Array.isArray(moods) && moods.length ? moods : DEFAULT_DRIVE_MOODS;
  return list.map((m) => MOOD_LABELS[m] || m).join(" + ");
}

export function isDriveExcluded(song) {
  if (!song) return true;
  const skips = Number(song.skipCount) || 0;
  const plays = Number(song.playCount) || 0;
  if (skips >= 2 && !song.favorite && skips >= plays * 0.7) return true;
  const lastSkip = Number(song.lastSkipped) || 0;
  if (lastSkip && Date.now() - lastSkip < 20 * 60000 && !song.favorite) return true;
  return false;
}

// Weighted smart queue: mood-matched songs first (best mood fit + learned taste),
// then the rest ranked by taste as a fallback so the ride never goes silent.
export function buildDriveQueue(songs = state.songs, moods = getDriveMoods(), opts = {}) {
  const list = (Array.isArray(songs) ? songs : []).filter(Boolean);
  const moodList = (Array.isArray(moods) && moods.length ? moods : DEFAULT_DRIVE_MOODS).filter(
    (m) => MOOD_LABELS[m]
  );
  const effectiveMoods = moodList.length ? moodList : [...DEFAULT_DRIVE_MOODS];
  const moodSet = new Set(effectiveMoods);
  const limit = Math.max(1, Number(opts.limit) || DRIVE_LIMIT);
  if (!list.length) {
    return { ids: [], matched: 0, returned: 0, total: 0, fallback: false, moods: effectiveMoods };
  }

  const fresh = list.filter((s) => !isDriveExcluded(s));
  const usable = fresh.length ? fresh : list;
  const seen = new Set();
  const rows = [];

  for (const song of usable) {
    if (!song || seen.has(song.id)) continue;
    seen.add(song.id);
    const info = analyzeSong(song);
    const matchCount = info.moods.reduce((n, m) => n + (moodSet.has(m) ? 1 : 0), 0);
    const taste = tasteScore(song);
    const skipPenalty = (Number(song.skipCount) || 0) * 2;
    rows.push({
      song,
      matched: matchCount > 0,
      matchCount,
      score: matchCount * 120 + taste - skipPenalty + Math.random() * 4,
    });
  }

  const matched = rows.filter((r) => r.matched).sort((a, b) => b.score - a.score);
  const unmatched = rows.filter((r) => !r.matched).sort((a, b) => b.score - a.score);
  const ordered = [...matched, ...unmatched].slice(0, limit);

  return {
    ids: ordered.map((r) => r.song.id),
    matched: matched.length,
    returned: ordered.length,
    matchedReturned: Math.min(matched.length, ordered.length),
    total: list.length,
    fallback: matched.length === 0,
    moods: effectiveMoods,
  };
}

export function findDriveReplacement(songs = state.songs, excludeIds = [], moods = getDriveMoods()) {
  const exclude = new Set(excludeIds || []);
  const moodList = (Array.isArray(moods) && moods.length ? moods : DEFAULT_DRIVE_MOODS).filter(
    (m) => MOOD_LABELS[m]
  );
  const moodSet = new Set(moodList.length ? moodList : DEFAULT_DRIVE_MOODS);
  const unused = (songs || []).filter((s) => s && !exclude.has(s.id) && !isDriveExcluded(s));
  const usable = unused.length
    ? unused
    : (songs || []).filter((s) => s && !exclude.has(s.id));
  if (!usable.length) return null;

  let best = null;
  let bestScore = -Infinity;
  for (const song of usable) {
    const info = analyzeSong(song);
    const matchCount = info.moods.reduce((n, m) => n + (moodSet.has(m) ? 1 : 0), 0);
    const score =
      matchCount * 120 +
      tasteScore(song) -
      (Number(song.skipCount) || 0) * 2 +
      Math.random() * 2.5;
    if (score > bestScore) {
      bestScore = score;
      best = song.id;
    }
  }
  return best;
}
