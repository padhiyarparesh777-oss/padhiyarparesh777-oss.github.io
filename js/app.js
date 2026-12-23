// Reet Music — app bootstrap

import { initStore, state, on } from "./store.js";
import { initPhotos, onPhotosChanged } from "./photos.js";
import { enrichSongMetadata } from "./library.js";
import { initPlayer, restoreLast } from "./player.js";
import { initVisuals } from "./visuals.js";
import { initNative, autoSyncNative } from "./native.js";
import { initOnline } from "./online.js";
import { initUI } from "./ui.js";

function showFatal() {
  const view = document.getElementById("view");
  if (!view) return;
  view.innerHTML = `
    <div class="empty glass-soft" style="margin-top:48px">
      <h3>Storage unavailable</h3>
      <p>Reet Music keeps your songs and photos in this browser's on-device storage. Open it in Chrome on localhost or HTTPS, turn off private mode, then reload.</p>
      <button class="btn btn-primary" style="margin-top:8px" onclick="location.reload()">Reload</button>
    </div>`;
}

function registerServiceWorker() {
  if (!("serviceWorker" in navigator)) return;
  if (!/^https?:$/.test(location.protocol)) return;
  const register = () => {
    navigator.serviceWorker
      .register("./sw.js")
      .catch((err) => console.warn("[sw] registration failed", err));
  };
  if (document.readyState === "complete") register();
  else window.addEventListener("load", register, { once: true });
}

async function boot() {
  try {
    await initStore();
  } catch (err) {
    console.error("[boot] storage unavailable", err);
    showFatal();
    return;
  }

  initPhotos();
  on("photos", onPhotosChanged);
  initPlayer();
  initVisuals();
  initNative();
  initUI();
  initOnline();

  if (state.songs.length) {
    try {
      await restoreLast();
    } catch (err) {
      console.error("[boot] could not restore last track", err);
    }
    // Songs saved before year/genre scanning existed get enriched quietly in the background.
    enrichSongMetadata().catch((err) => console.warn("[boot] metadata enrich failed", err));
  }

  document.documentElement.classList.add("is-ready");
  registerServiceWorker();

  // Android app: ask for music access on first launch, then auto-import phone songs.
  // After "Reset all data" we pause this once so the onboarding screen can show first.
  let skipNativeSync = false;
  try {
    skipNativeSync = sessionStorage.getItem("reet:skipNativeSync") === "1";
    if (skipNativeSync) sessionStorage.removeItem("reet:skipNativeSync");
  } catch {
    /* storage may be unavailable */
  }
  if (!skipNativeSync) {
    autoSyncNative().catch((err) => console.warn("[native] auto-sync failed", err));
  }
}

boot();
