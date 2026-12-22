// Reet Music — water background: caustics, ripples, parallax, visualizer
// Tuned for high-refresh phones: pre-rendered caustic sprites (no per-frame
// gradients), rAF-batched pointer/scroll writes, throttled canvas painting and
// compositor-only motion. The UI itself still animates at the display rate.

import { getAnalyser } from "./player.js";
import { debounce, clamp } from "./util.js";

const TAU = Math.PI * 2;
const CAUSTICS_FPS = 30; // slow water motion; keeps backdrop-filter cheap
const VIZ_FPS = 24;
const SPRITE_SIZE = 192;

let canvas;
let ctx;
let dpr = 1;
let W = 0;
let H = 0;
let ripples = [];
let blobs = [];
let sprites = [];
let rafId = 0;
let lastFrame = 0;
let frameTimes = [];
let lowFx = false;
let scene;
let glow;
let viz;
let vctx;
let vizW = 0;
let vizH = 0;
let lastVizDraw = 0;
let vizData = null;
let vizGradient = null;
let lastCausticsDraw = 0;

let pendingGlow = null;
let glowRaf = 0;
let glowTimer = 0;
let pendingScroll = null;
let scrollRaf = 0;
let tiltRaf = 0;
let pendingTilt = null;

function makeBlobs() {
  const hues = [168, 176, 200, 258, 285, 320];
  blobs = hues.map((h, i) => ({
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
  dpr = Math.min(window.devicePixelRatio || 1, 1.5);
  W = window.innerWidth;
  H = window.innerHeight;
  if (canvas) {
    canvas.width = Math.round(W * dpr);
    canvas.height = Math.round(H * dpr);
    ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
  }
  if (viz) {
    const rect = viz.getBoundingClientRect();
    vizW = rect.width;
    vizH = rect.height;
    viz.width = Math.round(vizW * dpr);
    viz.height = Math.round(vizH * dpr);
    vctx.setTransform(dpr, 0, 0, dpr, 0, 0);
    vizData = new Uint8Array(64);
    vizGradient = null;
  }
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
  ctx.globalCompositeOperation = "screen";
  ctx.strokeStyle = "rgba(150, 245, 230, 0.035)";
  ctx.lineWidth = 1;
  for (let line = 0; line < 2; line++) {
    ctx.beginPath();
    const baseY = H * (0.3 + line * 0.34);
    for (let x = 0; x <= W; x += 24) {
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

function drawViz(time) {
  if (!viz || !vctx) return;
  if (document.hidden) return;
  if (time - lastVizDraw < 1000 / VIZ_FPS) return;
  lastVizDraw = time;

  const open = document.body.classList.contains("np-open");
  if (!open) {
    vctx.clearRect(0, 0, vizW, vizH);
    return;
  }
  const analyser = getAnalyser();
  vctx.clearRect(0, 0, vizW, vizH);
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

  for (let i = 0; i < bars; i++) {
    let sum = 0;
    for (let j = 0; j < step; j++) sum += vizData[i * step + j] || 0;
    const value = sum / step / 255;
    const h = Math.max(2, value * vizH * 0.88);
    const x = i * gap + (gap - barW) / 2;
    const r = Math.min(barW / 2, 3);
    vctx.beginPath();
    vctx.roundRect(x, vizH - h, barW, h, r);
    vctx.fill();
  }
}

function frame(now) {
  rafId = requestAnimationFrame(frame);
  if (document.hidden) {
    lastFrame = now;
    return;
  }
  const dt = lastFrame ? now - lastFrame : 16;
  lastFrame = now;

  // adaptive quality: if the phone struggles, flatten the water
  if (!lowFx && frameTimes.length > 90) {
    const avg = frameTimes.reduce((a, b) => a + b, 0) / frameTimes.length;
    frameTimes = [];
    if (avg > 22) {
      lowFx = true;
      document.documentElement.classList.add("fx-low");
      if (canvas) ctx.clearRect(0, 0, W, H);
    }
  } else if (!lowFx) {
    frameTimes.push(dt);
  }

  const waterOn =
    !lowFx &&
    !document.documentElement.classList.contains("fx-low") &&
    canvas &&
    !document.documentElement.classList.contains("is-hidden");
  if (waterOn && now - lastCausticsDraw >= 1000 / CAUSTICS_FPS) {
    lastCausticsDraw = now;
    drawCaustics(now / 1000);
  }
  drawViz(now);
}

export function initVisuals() {
  scene = document.getElementById("scene");
  glow = document.getElementById("pointerGlow");
  canvas = document.getElementById("caustics");
  viz = document.getElementById("viz");
  if (canvas) ctx = canvas.getContext("2d");
  if (viz) vctx = viz.getContext("2d");

  makeBlobs();
  resize();
  window.addEventListener("resize", debounce(resize, 180));
  window.addEventListener("orientationchange", () => setTimeout(resize, 240));

  if (window.matchMedia("(prefers-reduced-motion: reduce)").matches) {
    lowFx = true;
    document.documentElement.classList.add("fx-low");
  }

  document.addEventListener(
    "pointerdown",
    (event) => {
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
      if (event.pointerType === "mouse") queueGlow(event.clientX, event.clientY);
    },
    { passive: true }
  );

  document.addEventListener(
    "scroll",
    () => {
      pendingScroll = window.scrollY || 0;
      if (!scrollRaf) {
        scrollRaf = requestAnimationFrame(() => {
          scrollRaf = 0;
          if (scene) scene.style.setProperty("--py", `${-pendingScroll * 0.1}px`);
        });
      }
    },
    { passive: true }
  );

  initArtTilt();
  rafId = requestAnimationFrame(frame);
  document.addEventListener("visibilitychange", () => {
    if (document.hidden) {
      frameTimes = [];
      lastFrame = 0;
    }
  });
}

function queueGlow(x, y) {
  if (!scene || lowFx) return;
  pendingGlow = { x, y };
  if (!glowRaf) {
    glowRaf = requestAnimationFrame(() => {
      glowRaf = 0;
      if (!pendingGlow || !scene) return;
      scene.style.setProperty("--px", `${pendingGlow.x}px`);
      scene.style.setProperty("--py2", `${pendingGlow.y}px`);
      scene.classList.add("has-pointer");
      clearTimeout(glowTimer);
      glowTimer = setTimeout(() => scene.classList.remove("has-pointer"), 1200);
    });
  }
}

function spawnRipple(x, y) {
  if (lowFx || ripples.length > 6) return;
  ripples.push({
    x,
    y,
    start: 8,
    spread: 130 + Math.random() * 60,
    life: 1,
    decay: 0.02,
  });
}

function spawnTouchRing(x, y) {
  if (lowFx || window.matchMedia("(prefers-reduced-motion: reduce)").matches) return;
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
      if (lowFx) return;
      pendingTilt = { x: event.clientX, y: event.clientY };
      if (tiltRaf) return;
      tiltRaf = requestAnimationFrame(() => {
        tiltRaf = 0;
        if (!pendingTilt || lowFx) return;
        const rect = wrap.getBoundingClientRect();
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
  rafId = 0;
  glowRaf = 0;
  scrollRaf = 0;
  tiltRaf = 0;
}
