// Reet Music — LRC lyrics parsing & storage

import { dbGet, dbPut, dbDelete } from "./store.js";

export function parseLrc(text) {
  const lines = [];
  const plain = [];
  const rows = String(text).split(/\r?\n/);
  const tagRe = /\[(\d{1,3}):(\d{1,2})(?:[.:](\d{1,3}))?\]/g;

  for (const row of rows) {
    const raw = row.trim();
    if (!raw) continue;
    const tags = [...raw.matchAll(tagRe)];
    const content = raw.replace(/\[[^\]]*\]/g, "").trim();
    if (!tags.length) {
      if (content) plain.push(content);
      continue;
    }
    if (!content) continue;
    for (const tag of tags) {
      const min = Number(tag[1]) || 0;
      const sec = Number(tag[2]) || 0;
      let frac = 0;
      if (tag[3]) {
        const digits = tag[3];
        frac = Number(digits) / Math.pow(10, digits.length);
      }
      lines.push({ t: min * 60 + sec + frac, text: content });
    }
  }

  lines.sort((a, b) => a.t - b.t);
  if (lines.length) return { lines, synced: true };
  if (plain.length) return { lines: plain.map((text) => ({ t: -1, text })), synced: false };
  return { lines: [], synced: false };
}

export async function getLyrics(songId) {
  if (!songId) return null;
  const row = await dbGet("lyrics", songId);
  return row || null;
}

export async function saveLyrics(songId, text, name = "lyrics.lrc") {
  if (!songId) return null;
  const parsed = parseLrc(text);
  if (!parsed.lines.length) throw new Error("No lyrics found in this file");
  const record = {
    songId,
    name,
    lines: parsed.lines,
    synced: parsed.synced,
    updatedAt: Date.now(),
  };
  await dbPut("lyrics", record);
  return record;
}

export async function removeLyrics(songId) {
  if (!songId) return;
  await dbDelete("lyrics", songId);
}

export function activeLineIndex(lines, time) {
  if (!lines?.length || !lines[0] || lines[0].t < 0) return -1;
  let lo = 0;
  let hi = lines.length - 1;
  let found = -1;
  while (lo <= hi) {
    const mid = (lo + hi) >> 1;
    if (lines[mid].t <= time + 0.12) {
      found = mid;
      lo = mid + 1;
    } else {
      hi = mid - 1;
    }
  }
  return found;
}
