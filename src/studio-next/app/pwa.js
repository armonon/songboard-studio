// Stands in for src/pwa/studioPwa.js in the studio build, with the same exports, so the existing
// "A new version is ready" notice (StudioPwaUi.jsx) works unchanged. The studio has its own
// origin, so one worker with scope "/" covers pages, workers and worklets.
import { useSyncExternalStore } from 'react';

export const STUDIO_SW_URL = '/sw.js';
export const STUDIO_SCOPE = '/';

let state = { updateReady: false, offlineReady: false, canInstall: false, installed: false };
const listeners = new Set();
let installEvent = null;
let registration = null;
let reloading = false;

function set(patch) {
  state = { ...state, ...patch };
  listeners.forEach((listener) => listener());
}
const subscribe = (listener) => {
  listeners.add(listener);
  return () => listeners.delete(listener);
};

if (typeof window !== 'undefined') {
  window.addEventListener('beforeinstallprompt', (event) => {
    event.preventDefault();
    installEvent = event;
    set({ canInstall: true });
  });
  window.addEventListener('appinstalled', () => {
    installEvent = null;
    set({ canInstall: false, installed: true });
  });
}

function watch(worker) {
  worker?.addEventListener('statechange', () => {
    if (worker.state !== 'installed') return;
    if (navigator.serviceWorker.controller) set({ updateReady: true });
    else set({ offlineReady: true });
  });
}

export async function registerStudioWorker() {
  if (registration || !import.meta.env.PROD || !('serviceWorker' in navigator)) return registration;
  try {
    registration = await navigator.serviceWorker.register(STUDIO_SW_URL, {
      scope: STUDIO_SCOPE,
      updateViaCache: 'none',
    });
  } catch {
    return null; // Private mode or blocked storage: the studio still works online.
  }
  if (registration.waiting && navigator.serviceWorker.controller) set({ updateReady: true });
  watch(registration.installing);
  registration.addEventListener('updatefound', () => watch(registration.installing));
  navigator.serviceWorker.addEventListener('controllerchange', () => {
    if (!reloading && state.updateReady) {
      reloading = true;
      window.location.reload();
    }
  });
  return registration;
}

export function applyUpdate() {
  registration?.waiting?.postMessage({ type: 'SKIP_WAITING' });
}

export async function promptInstall() {
  if (!installEvent) return false;
  const event = installEvent;
  installEvent = null;
  set({ canInstall: false });
  await event.prompt();
  return (await event.userChoice)?.outcome === 'accepted';
}

export function dismissOfflineReady() {
  set({ offlineReady: false });
}

export function useStudioPwa() {
  return useSyncExternalStore(
    subscribe,
    () => state,
    () => state
  );
}

export async function splitRuntimeOffline(action) {
  if (!('serviceWorker' in navigator)) return { saved: false, unsupported: true };
  const active = (await navigator.serviceWorker.getRegistration(STUDIO_SCOPE))?.active;
  if (!active) return { saved: false, unsupported: true };
  return new Promise((resolve) => {
    const channel = new MessageChannel();
    channel.port1.onmessage = ({ data }) => resolve(data);
    active.postMessage({ type: 'SPLIT_OFFLINE', action }, [channel.port2]);
  });
}
