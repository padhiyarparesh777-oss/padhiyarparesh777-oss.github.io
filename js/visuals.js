// Reet Music — water background: caustics, ripples, parallax, visualizer
// Tuned for high-refresh phones and Android WebView:
// - soft blobs are pre-rendered once and painted at 24fps on a 1x canvas
//   (no per-frame gradients, no high-DPI canvas pixels, no CSS blend modes)
// - the rAF loop only runs while water or the Now Playing visualizer is
//   actually visible; Performance mode / auto-low stop it completely
// - adaptive quality falls back to flat effects automatically if frames drop
// - pointer/scroll/tilt writes are rAF-batched and compositor-friendly

import { getAnalyser } from "./player.js";
import { debounce, clamp } from "./util.js";
import { on } from "./store.js";

const TAU = Math.PI * 2;
const CAUSTICS_FPS = 24;
const VIZ_FPS = 20;
const SPRITE_SIZE = 128;
const FRAME_BUDGET = 72;
const SAMPLE_WARMUP_MS = 1800;

let canvas;
let ctx;
let W = 0;
let H = 0;
let ripples = [];
let blobs = [];
let sprites = [];
let rafId = 0;
let lastFrame = 0;
let frameTimes = [];
let sampleStart = 0;
let autoLow = false;
let scene;
let glow;
let viz;
let vctx;
let vizW = 0;
let vizH = 0;
let lastVizDraw = 0;
let vizData = null;
let vizGradient = null;
let vizCleared = true;
let lastCausticsDraw = 0;

let pendingGlow = null;
let glowRaf = 0;
let glowTimer = 0;
let pendingScroll = null;
let scrollRaf = 0;
let tiltRaf = 0;
let pendingTilt = null;

let rootObserver = null;
let bodyObserver = null;
let overlayObserver = null;
let reducedMotion = false;

function rootEl() {
  return document.documentElement;
}

function prefersReduced() {
  try {
    return typeof window.matchMedia === "function" && window.matchMedia("(prefers-reduced-motion: reduce)").matches;
  } catch {
    return false;
  }
}

function npOpen() {
  return document.body.classList.contains("np-open");
}

function overlayOpen() {
  for (const id of ["sheetHost", "dialogHost", "photoViewer"]) {
    const el = document.getElementById(id);
    if (el && el.classList.contains("is-open")) return true;
  }
  return false;
}

function isReducedFx() {
  const root = rootEl();
  return (
    reducedMotion ||
    autoLow ||
    root.classList.contains("fx-low") ||
    root.classList.contains("fx-auto-low") ||
    root.dataset.fx === "low"
  );
}

function waterActive() {
  // The water scene is fully covered by Now Playing (its own photo + scrim)
  // and dimmed by sheets/dialogs/photo viewer: freeze the canvas there to save GPU.
  return !isReducedFx() && !!ctx && !document.hidden && !npOpen() && !overlayOpen();
}

function vizActive() {
  return !isReducedFx() && !!vctx && npOpen() && !document.hidden;
}

function needsLoop() {
  return waterActive() || vizActive();
}

function makeBlobs() {
  const hues = [168, 176, 200, 258, 285, 320];
  blobs = hues.map((h) => ({
    x: 0.15 + Math.random() * 0.7,
    y: 0.1 + Math.random() * 0.75,
    r: 0.28 + Math.random() * 0.3,
    h,
    a: 0.05 + Math.random() * 0.045,
    sx: 0.03 + Math.random() * 0.05,
    sy: 0.025 + Math.random() * 0.04,
    px: Math.random() * TAU,
    py: Math.random() * TAU,
  }));
  sprites = blobs.map((b) => makeSprite(b.h, b.a));
}

function makeSprite(hue, alpha) {
  const sprite = document.createElement("canvas");
  sprite.width = SPRITE_SIZE;
  sprite.height = SPRITE_SIZE;
  const sctx = sprite.getContext("2d");
  if (!sctx) return null;
  const half = SPRITE_SIZE / 2;
  const grad = sctx.createRadialGradient(half, half, 0, half, half, half);
  grad.addColorStop(0, `hsla(${hue}, 85%, 62%, ${alpha})`);
  grad.addColorStop(0.55, `hsla(${hue}, 85%, 55%, ${alpha * 0.35})`);
  grad.addColorStop(1, "transparent");
  sctx.fillStyle = grad;
  sctx.fillRect(0, 0, SPRITE_SIZE, SPRITE_SIZE);
  return sprite;
}

function resize() {
  W = window.innerWidth || rootEl().clientWidth || 360;
  H = window.innerHeight || rootEl().clientHeight || 640;
  // The water is soft/blurred by nature: a 1x backing store is visually
  // identical and cuts canvas fill-rate by 2-4x on high-DPI phones.
  if (canvas && ctx) {
    canvas.width = Math.round(W);
    canvas.height = Math.round(H);
    ctx.setTransform(1, 0, 0, 1, 0, 0);
  }
  if (viz && vctx) {
    const rect = viz.getBoundingClientRect();
    vizW = rect.width || W;
    vizH = rect.height || Math.round(H * 0.34);
    viz.width = Math.round(vizW);
    viz.height = Math.round(vizH);
    vctx.setTransform(1, 0, 0, 1, 0, 0);
    vizData = new Uint8Array(128);
    vizGradient = null;
    vizCleared = false;
  }
  lastCausticsDraw = 0;
  lastVizDraw = 0;
  if (needsLoop()) wake();
}

function drawCaustics(time) {
  if (!ctx) return;
  ctx.clearRect(0, 0, W, H);
  ctx.globalCompositeOperation = "lighter";

  for (let i = 0; i < blobs.length; i++) {
    const b = blobs[i];
    const sprite = sprites[i];
    if (!sprite) continue;
    const x = (b.x + Math.sin(time * b.sx + b.px) * 0.075) * W;
    const y = (b.y + Math.cos(time * b.sy + b.py) * 0.055) * H;
    const radius = b.r * Math.min(W, H) * 1.25;
    ctx.drawImage(sprite, x - radius, y - radius, radius * 2, radius * 2);
  }

  // thin moving water lines
  ctx.globalCompositeOperation = "source-over";
  ctx.strokeStyle = "rgba(150, 245, 230, 0.04)";
  ctx.lineWidth = 1;
  for (let line = 0; line < 2; line++) {
    ctx.beginPath();
    const baseY = H * (0.3 + line * 0.34);
    for (let x = 0; x <= W; x += 32) {
      const y =
        baseY +
        Math.sin(x * 0.006 + time * (0.4 + line * 0.15)) * 22 +
        Math.sin(x * 0.013 - time * 0.3) * 9;
      if (x === 0) ctx.moveTo(x, y);
      else ctx.lineTo(x, y);
    }
    ctx.stroke();
  }

  // ripples
  for (const r of ripples) {
    r.life -= r.decay;
    if (r.life <= 0) continue;
    const radius = r.start + (1 - r.life) * r.spread;
    ctx.beginPath();
    ctx.arc(r.x, r.y, radius, 0, TAU);
    ctx.strokeStyle = `rgba(190, 255, 244, ${0.22 * r.life})`;
    ctx.lineWidth = 1.6;
    ctx.stroke();
    ctx.beginPath();
    ctx.arc(r.x, r.y, radius * 0.72, 0, TAU);
    ctx.strokeStyle = `rgba(255, 255, 255, ${0.1 * r.life})`;
    ctx.lineWidth = 1;
    ctx.stroke();
  }
  ripples = ripples.filter((r) => r.life > 0);
}

function clearViz() {
  if (!vctx || vizCleared) return;
  vctx.clearRect(0, 0, vizW, vizH);
  vizCleared = true;
}

function drawViz(time) {
  if (!viz || !vctx) return;
  if (!npOpen() || isReducedFx()) {
    clearViz();
    return;
  }
  if (time - lastVizDraw < 1000 / VIZ_FPS) return;
  lastVizDraw = time;

  vizCleared = false;
  vctx.clearRect(0, 0, vizW, vizH);
  const analyser = getAnalyser();
  if (!analyser || !vizData) return;
  analyser.getByteFrequencyData(vizData);

  if (!vizGradient) {
    vizGradient = vctx.createLinearGradient(0, vizH, 0, 0);
    vizGradient.addColorStop(0, "rgba(95, 240, 210, 0.06)");
    vizGradient.addColorStop(0.5, "rgba(95, 240, 210, 0.38)");
    vizGradient.addColorStop(1, "rgba(169, 155, 255, 0.62)");
  }
  vctx.fillStyle = vizGradient;

  const bars = 44;
  const step = Math.floor(vizData.length / bars) || 1;
  const barW = (vizW / bars) * 0.56;
  const gap = vizW / bars;
  const canRound = typeof vctx.roundRect === "function";

  for (let i = 0; i < bars; i++) {
    let sum = 0;
    for (let j = 0; j < step; j++) sum += vizData[i * step + j] || 0;
    const value = sum / step / 255;
    const h = Math.max(2, value * vizH * 0.88);
    const x = i * gap + (gap - barW) / 2;
    if (canRound) {
      const r = Math.min(barW / 2, 3);
      vctx.beginPath();
      vctx.roundRect(x, vizH - h, barW, h, r);
      vctx.fill();
    } else {
      vctx.fillRect(x, vizH - h, barW, h);
    }
  }
}

function enableAutoLow() {
  if (autoLow) return;
  autoLow = true;
  frameTimes = [];
  sampleStart = 0;
  rootEl().classList.add("fx-auto-low");
  if (ctx) ctx.clearRect(0, 0, W, H);
  if (vctx) clearViz();
  if (scene) scene.style.setProperty("--py", "0px");
  lastFrame = 0;
}

function resetAutoLow() {
  autoLow = false;
  frameTimes = [];
  sampleStart = 0;
  lastFrame = 0;
  const root = rootEl();
  if (!reducedMotion && root.classList.contains("fx-auto-low")) {
    root.classList.remove("fx-auto-low");
  }
}

function sampleFrames(now, dt) {
  if (autoLow) return;
  if (!sampleStart) sampleStart = now + SAMPLE_WARMUP_MS;
  // Wait for boot/transition jank to settle before judging frame rate.
  if (now < sampleStart) return;
  // Ignore isolated hitches (GC, first photo decode, import) so a one-off
  // stall never permanently flattens the visuals.
  if (dt > 100) return;
  frameTimes.push(dt);
  if (frameTimes.length < FRAME_BUDGET) return;
  const times = frameTimes;
  frameTimes = [];
  let sum = 0;
  let slow = 0;
  for (const t of times) {
    sum += t;
    if (t > 28) slow++;
  }
  const sorted = times.slice().sort((a, b) => a - b);
  const median = sorted[sorted.length >> 1];
  const avg = sum / times.length;
  // Only fall back when the phone is genuinely below ~40fps on average.
  if (median > 24 || avg > 26 || slow >= times.length * 0.5) enableAutoLow();
}

function frame(now) {
  rafId = 0;
  if (document.hidden || isReducedFx()) {
    lastFrame = 0;
    sampleStart = 0;
    return;
  }
  const dt = lastFrame ? now - lastFrame : 16;
  lastFrame = now;

  // adaptive quality: if this phone struggles, flatten the water automatically
  sampleFrames(now, dt);
  if (isReducedFx()) return;

  if (vizActive()) drawViz(now);
  else clearViz();

  if (waterActive()) {
    const soft = rootEl().dataset.fx === "soft";
    const fps = soft ? 20 : CAUSTICS_FPS;
    if (now - lastCausticsDraw >= 1000 / fps) {
      lastCausticsDraw = now;
      drawCaustics(now / 1000);
    }
  }

  if (needsLoop()) rafId = requestAnimationFrame(frame);
  else {
    lastFrame = 0;
    sampleStart = 0;
  }
}

function wake() {
  if (rafId || document.hidden) return;
  if (!needsLoop()) {
    clearViz();
    return;
  }
  lastFrame = 0;
  sampleStart = 0;
  rafId = requestAnimationFrame(frame);
}

export function initVisuals() {
  scene = document.getElementById("scene");
  glow = document.getElementById("pointerGlow");
  canvas = document.getElementById("caustics");
  viz = document.getElementById("viz");
  if (canvas) ctx = canvas.getContext("2d");
  if (viz) vctx = viz.getContext("2d");

  reducedMotion = prefersReduced();
  makeBlobs();
  resize();
  window.addEventListener("resize", debounce(resize, 180));
  window.addEventListener("orientationchange", () => setTimeout(resize, 240));

  if (reducedMotion) {
    enableAutoLow();
  }

  document.addEventListener(
    "pointerdown",
    (event) => {
      if (isReducedFx()) return;
      if (event.target.closest("input, textarea, select")) return;
      spawnRipple(event.clientX, event.clientY);
      spawnTouchRing(event.clientX, event.clientY);
      queueGlow(event.clientX, event.clientY);
    },
    { passive: true }
  );

  window.addEventListener(
    "pointermove",
    (event) => {
      if (event.pointerType === "mouse" && !isReducedFx()) {
        queueGlow(event.clientX, event.clientY);
      }
    },
    { passive: true }
  );

  document.addEventListener(
    "scroll",
    () => {
      if (isReducedFx()) return;
      pendingScroll = window.scrollY || 0;
      if (!scrollRaf) {
        scrollRaf = requestAnimationFrame(() => {
          scrollRaf = 0;
          if (scene && !isReducedFx()) {
            scene.style.setProperty("--py", `${-pendingScroll * 0.1}px`);
          }
        });
      }
    },
    { passive: true }
  );

  // Wake/stop the loop when a settings level changes or Now Playing opens/closes.
  on("settings", (detail) => {
    if (!detail || detail.key === "fx" || detail.key === "perf") {
      resetAutoLow();
      wake();
    }
  });

  if (typeof MutationObserver !== "undefined") {
    rootObserver = new MutationObserver(() => wake());
    rootObserver.observe(rootEl(), { attributes: true, attributeFilter: ["class", "data-fx"] });
    bodyObserver = new MutationObserver(() => wake());
    bodyObserver.observe(document.body, { attributes: true, attributeFilter: ["class"] });
    overlayObserver = new MutationObserver(() => wake());
    for (const id of ["sheetHost", "dialogHost", "photoViewer"]) {
      const el = document.getElementById(id);
      if (el) overlayObserver.observe(el, { attributes: true, attributeFilter: ["class"] });
    }
  }

  initArtTilt();
  document.addEventListener("visibilitychange", () => {
    if (document.hidden) {
      frameTimes = [];
      lastFrame = 0;
      sampleStart = 0;
    } else {
      wake();
    }
  });
  wake();
}

function queueGlow(x, y) {
  if (!scene || isReducedFx()) return;
  pendingGlow = { x, y };
  if (!glowRaf) {
    glowRaf = requestAnimationFrame(() => {
      glowRaf = 0;
      if (!pendingGlow || !scene || isReducedFx()) return;
      scene.style.setProperty("--px", `${pendingGlow.x}px`);
      scene.style.setProperty("--py2", `${pendingGlow.y}px`);
      scene.classList.add("has-pointer");
      clearTimeout(glowTimer);
      glowTimer = setTimeout(() => scene.classList.remove("has-pointer"), 1200);
    });
  }
}

function spawnRipple(x, y) {
  if (isReducedFx() || ripples.length > 5) return;
  ripples.push({
    x,
    y,
    start: 8,
    spread: 130 + Math.random() * 60,
    life: 1,
    decay: 0.028,
  });
}

function spawnTouchRing(x, y) {
  if (isReducedFx()) return;
  const ring = document.createElement("div");
  ring.className = "touch-ripple";
  ring.style.left = `${x}px`;
  ring.style.top = `${y}px`;
  document.body.appendChild(ring);
  setTimeout(() => ring.remove(), 700);
}

function initArtTilt() {
  const wrap = document.getElementById("npArtWrap");
  const art = document.getElementById("npArt");
  if (!wrap || !art) return;
  wrap.addEventListener(
    "pointermove",
    (event) => {
      if (isReducedFx()) return;
      pendingTilt = { x: event.clientX, y: event.clientY };
      if (tiltRaf) return;
      tiltRaf = requestAnimationFrame(() => {
        tiltRaf = 0;
        if (!pendingTilt || isReducedFx()) return;
        const rect = wrap.getBoundingClientRect();
        if (!rect.width || !rect.height) return;
        const nx = (pendingTilt.x - rect.left) / rect.width - 0.5;
        const ny = (pendingTilt.y - rect.top) / rect.height - 0.5;
        const ry = clamp(nx * 8, -4, 4);
        const rx = clamp(-ny * 8, -4, 4);
        art.style.transform = `rotateX(${rx.toFixed(2)}deg) rotateY(${ry.toFixed(2)}deg)`;
      });
    },
    { passive: true }
  );
  wrap.addEventListener("pointerleave", () => {
    art.style.transform = "";
  });
}

export function stopVisuals() {
  if (rafId) cancelAnimationFrame(rafId);
  if (glowRaf) cancelAnimationFrame(glowRaf);
  if (scrollRaf) cancelAnimationFrame(scrollRaf);
  if (tiltRaf) cancelAnimationFrame(tiltRaf);
  clearTimeout(glowTimer);
  rafId = 0;
  glowRaf = 0;
  scrollRaf = 0;
  tiltRaf = 0;
  if (rootObserver) rootObserver.disconnect();
  if (bodyObserver) bodyObserver.disconnect();
  if (overlayObserver) overlayObserver.disconnect();
  rootObserver = null;
  bodyObserver = null;
  overlayObserver = null;
}
