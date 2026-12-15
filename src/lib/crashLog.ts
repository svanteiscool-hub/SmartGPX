/**
 * Lightweight crash diagnostics for the Android build (no adb needed).
 * Keeps a short breadcrumb trail in localStorage; when the native side reports
 * that the WebView died or Java crashed, the trail from that session is shown.
 */

const CRUMBS_KEY = 'smartgpx-crumbs';
const REPORT_KEY = 'smartgpx-last-crash';
const MAX_CRUMBS = 30;
const FLUSH_MS = 1000;
const HEARTBEAT_MS = 5000;

export interface CrashReport {
  kind: 'webview' | 'native' | 'js';
  message: string;
  at: number;
  crumbs: string[];
}

interface NativeCrash {
  kind: 'webview' | 'native';
  message: string;
  at: number;
}

let crumbs: string[] = [];
let previousSessionCrumbs: string[] = [];
let flushTimer: number | null = null;
let started = false;

function stamp(): string {
  const d = new Date();
  return `${d.toLocaleTimeString('sv-SE')}`;
}

function heapMb(): string {
  const mem = (performance as Performance & { memory?: { usedJSHeapSize: number } }).memory;
  return mem ? `${Math.round(mem.usedJSHeapSize / 1e6)} MB` : 'n/a';
}

function flush(): void {
  flushTimer = null;
  try {
    localStorage.setItem(CRUMBS_KEY, JSON.stringify(crumbs));
  } catch {
    /* ignore */
  }
}

function scheduleFlush(immediate = false): void {
  if (immediate) {
    if (flushTimer !== null) window.clearTimeout(flushTimer);
    flush();
    return;
  }
  if (flushTimer === null) {
    flushTimer = window.setTimeout(flush, FLUSH_MS);
  }
}

export function breadcrumb(message: string, immediate = false): void {
  crumbs.push(`${stamp()} ${message}`);
  if (crumbs.length > MAX_CRUMBS) crumbs = crumbs.slice(-MAX_CRUMBS);
  scheduleFlush(immediate);
}

function saveReport(report: CrashReport): void {
  try {
    localStorage.setItem(REPORT_KEY, JSON.stringify(report));
  } catch {
    /* ignore */
  }
  window.dispatchEvent(new CustomEvent('smartgpx-crash-report'));
}

function handleNativeCrash(native: NativeCrash | undefined): void {
  if (!native) return;
  saveReport({
    kind: native.kind,
    message: native.message,
    at: native.at,
    crumbs: previousSessionCrumbs,
  });
}

export function startCrashLog(): void {
  if (started) return;
  started = true;

  try {
    previousSessionCrumbs = JSON.parse(localStorage.getItem(CRUMBS_KEY) ?? '[]') as string[];
  } catch {
    previousSessionCrumbs = [];
  }
  crumbs = [];
  breadcrumb(`app start, heap ${heapMb()}`);

  window.addEventListener('error', (e) => {
    breadcrumb(`JS error: ${e.message}`);
    scheduleFlush(true);
  });
  window.addEventListener('unhandledrejection', (e) => {
    const reason = e.reason instanceof Error ? e.reason.message : String(e.reason);
    breadcrumb(`unhandled promise: ${reason}`);
    scheduleFlush(true);
  });

  const win = window as Window & { __smartgpxNativeCrash?: NativeCrash };
  handleNativeCrash(win.__smartgpxNativeCrash);
  window.addEventListener('smartgpx-native-crash', (e) => {
    handleNativeCrash((e as CustomEvent<NativeCrash>).detail);
  });

  window.setInterval(() => breadcrumb(`heartbeat, heap ${heapMb()}`), HEARTBEAT_MS);
}

export function getLastCrashReport(): CrashReport | null {
  try {
    const raw = localStorage.getItem(REPORT_KEY);
    return raw ? (JSON.parse(raw) as CrashReport) : null;
  } catch {
    return null;
  }
}

export function clearLastCrashReport(): void {
  localStorage.removeItem(REPORT_KEY);
  window.dispatchEvent(new CustomEvent('smartgpx-crash-report'));
}
