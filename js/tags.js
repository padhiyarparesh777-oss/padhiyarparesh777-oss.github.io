// Reet Music — lightweight tag reader (ID3v2 for MP3, ilst for M4A/MP4)

const MAX_TAG_BYTES = 6 * 1024 * 1024;
const MAX_MP4_BYTES = 80 * 1024 * 1024;

const dec1252 = new TextDecoder("windows-1252");
const decUtf8 = new TextDecoder("utf-8");
const decUtf16le = new TextDecoder("utf-16le");
const decUtf16be = new TextDecoder("utf-16be");

// ID3v1 genre table (used by TCON "(17)" refs and MP4 "gnre" atoms)
const GENRES = [
  "Blues", "Classic Rock", "Country", "Dance", "Disco", "Funk", "Grunge", "Hip-Hop",
  "Jazz", "Metal", "New Age", "Oldies", "Other", "Pop", "R&B", "Rap", "Reggae", "Rock",
  "Techno", "Industrial", "Alternative", "Ska", "Death Metal", "Pranks", "Soundtrack",
  "Euro-Techno", "Ambient", "Trip-Hop", "Vocal", "Jazz+Funk", "Fusion", "Trance",
  "Classical", "Instrumental", "Acid", "House", "Game", "Sound Clip", "Gospel", "Noise",
  "Alternative Rock", "Bass", "Soul", "Punk", "Space", "Meditative", "Instrumental Pop",
  "Instrumental Rock", "Ethnic", "Gothic", "Darkwave", "Techno-Industrial", "Electronic",
  "Pop-Folk", "Eurodance", "Dream", "Southern Rock", "Comedy", "Cult", "Gangsta", "Top 40",
  "Christian Rap", "Pop/Funk", "Jungle", "Native American", "Cabaret", "New Wave",
  "Psychedelic", "Rave", "Showtunes", "Trailer", "Lo-Fi", "Tribal", "Acid Punk",
  "Acid Jazz", "Polka", "Retro", "Musical", "Rock & Roll", "Hard Rock",
];

export function parseGenre(value = "") {
  let v = String(value || "").replace(/\u0000/g, "").trim();
  if (!v) return "";
  const ref = v.match(/^\((\d+)\)\s*(.*)$/);
  if (ref) {
    const name = GENRES[Number(ref[1])] || "";
    v = ref[2] || name;
  } else if (/^\d+$/.test(v)) {
    v = GENRES[Number(v)] || "";
  }
  return v.replace(/\s+/g, " ").trim();
}

const str4 = (bytes, at) =>
  String.fromCharCode(bytes[at], bytes[at + 1], bytes[at + 2], bytes[at + 3]);

const u32 = (bytes, at) =>
  ((bytes[at] << 24) | (bytes[at + 1] << 16) | (bytes[at + 2] << 8) | bytes[at + 3]) >>> 0;

const syncsafe = (bytes, at) =>
  ((bytes[at] & 0x7f) << 21) |
  ((bytes[at + 1] & 0x7f) << 14) |
  ((bytes[at + 2] & 0x7f) << 7) |
  (bytes[at + 3] & 0x7f);

function decodeText(bytes, encoding) {
  let text = "";
  if (encoding === 1) {
    if (bytes[0] === 0xff && bytes[1] === 0xfe) text = decUtf16le.decode(bytes.subarray(2));
    else if (bytes[0] === 0xfe && bytes[1] === 0xff) text = decUtf16be.decode(bytes.subarray(2));
    else text = decUtf16le.decode(bytes);
  } else if (encoding === 2) {
    text = decUtf16be.decode(bytes);
  } else if (encoding === 3) {
    text = decUtf8.decode(bytes);
  } else {
    text = dec1252.decode(bytes);
  }
  return text.replace(/\u0000+$/g, "").replace(/\u0000/g, " ").trim();
}

function deunsync(bytes) {
  const out = new Uint8Array(bytes.length);
  let j = 0;
  for (let i = 0; i < bytes.length; i++) {
    out[j++] = bytes[i];
    if (bytes[i] === 0xff && bytes[i + 1] === 0x00) i++;
  }
  return out.subarray(0, j);
}

async function readId3(file) {
  if (file.size < 128) return {};
  const head = new Uint8Array(await file.slice(0, 10).arrayBuffer());
  if (head[0] !== 0x49 || head[1] !== 0x44 || head[2] !== 0x33) return {};

  const version = head[3];
  const flags = head[5];
  const tagSize = syncsafe(head, 6);
  const total = Math.min(file.size, tagSize + 10, MAX_TAG_BYTES);
  let body = new Uint8Array(await file.slice(10, total).arrayBuffer());
  if (flags & 0x80) body = deunsync(body);

  let off = 0;
  if (flags & 0x40) {
    if (version === 4) off = syncsafe(body, 0);
    else off = 4 + u32(body, 0);
  }

  const tags = {};
  const len = body.length;
  while (off + 10 <= len) {
    const id = str4(body, off);
    if (!/^[A-Z0-9]{4}$/.test(id)) break;
    let size = version === 4 ? syncsafe(body, off + 4) : u32(body, off + 4);
    const formatFlags = body[off + 9];
    off += 10;
    if (size <= 0 || off + size > len) break;

    // v2.4 per-frame unsync / data length indicator
    if (version === 4 && (formatFlags & 0x02 || formatFlags & 0x01)) {
      let data = body.subarray(off, off + size);
      if (formatFlags & 0x02) data = deunsync(data);
      if (formatFlags & 0x01 && data.length >= 4) data = data.subarray(4);
      applyFrame(tags, id, data);
    } else {
      applyFrame(tags, id, body.subarray(off, off + size));
    }
    off += size;
  }

  const result = {};
  if (tags.title) result.title = tags.title;
  if (tags.artist) result.artist = tags.artist;
  if (tags.album) result.album = tags.album;
  if (tags.year) result.year = tags.year;
  if (tags.genre) result.genre = tags.genre;
  if (tags.art) result.art = tags.art;
  return result;
}

function applyFrame(tags, id, data) {
  if (!data.length) return;
  if (id === "TIT2" || id === "TPE1" || id === "TALB" || id === "TYER" || id === "TDRC" || id === "TCON") {
    const value = decodeText(data.subarray(1), data[0]);
    if (!value) return;
    if (id === "TIT2") tags.title = value;
    if (id === "TPE1") tags.artist = value;
    if (id === "TALB") tags.album = value;
    if (id === "TYER" || id === "TDRC") tags.year = value.slice(0, 4);
    if (id === "TCON") tags.genre = parseGenre(value);
    return;
  }
  if (id === "APIC" && data.length > 20) {
    if (tags.art) return;
    const enc = data[0];
    let i = 1;
    let mime = "";
    while (i < data.length && data[i] !== 0) {
      mime += String.fromCharCode(data[i]);
      i++;
    }
    i++; // mime terminator
    i++; // picture type
    if (enc === 0 || enc === 3) {
      while (i < data.length && data[i] !== 0) i++;
      i++;
    } else {
      while (i + 1 < data.length && !(data[i] === 0 && data[i + 1] === 0)) i += 2;
      i += 2;
    }
    if (i >= data.length) return;
    const type = mime || "image/jpeg";
    const blob = new Blob([data.slice(i)], { type });
    if (blob.size > 32 && blob.size < 8 * 1024 * 1024) tags.art = blob;
  }
}

async function readMp4(file) {
  if (file.size > MAX_MP4_BYTES) return {};
  const buffer = await file.arrayBuffer();
  const view = new DataView(buffer);
  const bytes = new Uint8Array(buffer);
  const items = {};

  const walk = (start, end, depth = 0) => {
    if (depth > 8) return;
    let p = start;
    while (p + 8 <= end) {
      let size = view.getUint32(p);
      const type = str4(bytes, p + 4);
      let header = 8;
      if (size === 1) {
        if (p + 16 > end) break;
        size = Number(view.getBigUint64(p + 8));
        header = 16;
      } else if (size === 0) {
        size = end - p;
      }
      if (size < header || p + size > end) break;

      if (type === "moov" || type === "udta" || type === "ilst") {
        walk(p + header, p + size, depth + 1);
      } else if (type === "meta") {
        walk(p + header + 4, p + size, depth + 1);
      } else if (type.charCodeAt(0) === 0xa9 || type === "covr" || type === "gnre" || type === "trkn") {
        readItem(type, p + header, p + size);
      }
      p += size;
    }
  };

  const readItem = (type, start, end) => {
    let p = start;
    while (p + 8 <= end) {
      let size = view.getUint32(p);
      const name = str4(bytes, p + 4);
      if (size < 8) break;
      if (name === "data" && size >= 16) {
        const dataType = view.getUint32(p + 8) & 0xffffff;
        const payload = bytes.subarray(p + 16, Math.min(p + size, end));
        items[type] = { dataType, payload };
      }
      p += size;
    }
  };

  walk(0, buffer.byteLength);

  const text = (key) => {
    const item = items[key];
    if (!item) return "";
    return decUtf8.decode(item.payload).replace(/\u0000+$/g, "").trim();
  };

  const result = {};
  const title = text("\u00a9nam");
  const artist = text("\u00a9ART") || text("aART");
  const album = text("\u00a9alb");
  const year = text("\u00a9day");
  let genre = text("\u00a9gen");
  if (!genre && items.gnre && items.gnre.payload.length >= 2) {
    const p = items.gnre.payload;
    const idx = new DataView(p.buffer, p.byteOffset, p.byteLength).getUint16(0) - 1;
    genre = GENRES[idx] || "";
  }
  genre = parseGenre(genre);
  if (title) result.title = title;
  if (artist) result.artist = artist;
  if (album) result.album = album;
  if (year) result.year = year.slice(0, 4);
  if (genre) result.genre = genre;

  const cover = items.covr;
  if (cover && cover.payload.length > 32) {
    const type = cover.dataType === 14 ? "image/png" : "image/jpeg";
    result.art = new Blob([cover.payload], { type });
  }
  return result;
}

export async function readTags(file) {
  try {
    const isMp4 =
      /\.(m4a|m4b|mp4|aac)$/i.test(file.name) ||
      /mp4|m4a/.test(file.type) ||
      (!/mpeg|mp3/.test(file.type) && !/\.mp3$/i.test(file.name));
    return isMp4 ? await readMp4(file) : await readId3(file);
  } catch (err) {
    console.warn("Tag read failed:", file.name, err);
    return {};
  }
}

export function parseFilename(name = "") {
  let base = name.replace(/\.[^.]+$/, "").replace(/_/g, " ").trim();
  base = base.replace(/^\d{1,3}[\s.\-–]+/, "").trim();
  let artist = "";
  let title = base;
  const dash = base.match(/^(.{1,70}?)\s*[-–—]\s*(.+)$/);
  if (dash) {
    artist = dash[1].trim();
    title = dash[2].trim();
  }
  title = title
    .replace(/\s*[\[(](official|lyrics?|audio|video|visualizer|hd|hq|4k|mv|music video)[^\])]*[\])]\s*$/i, "")
    .trim();
  return { title: title || base || "Untitled", artist };
}
