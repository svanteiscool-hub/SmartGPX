import { Capacitor } from '@capacitor/core';
import { Geolocation } from '@capacitor/geolocation';
import { useEffect, useState } from 'react';
import type { GpsPosition } from '../types';
import {
  ANDROID_GPS_WATCH_OPTIONS, GPS_STALE_AFTER_MS, GPS_WATCH_OPTIONS, readGpsFix,
} from '../lib/liveGps';

interface UseGeolocationOptions {
  enabled: boolean;
}

interface UseGeolocationResult {
  position: GpsPosition | null;
  error: string | null;
  isWatching: boolean;
}

export function useGeolocation({
  enabled,
}: UseGeolocationOptions): UseGeolocationResult {
  const [position, setPosition] = useState<GpsPosition | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [isWatching, setIsWatching] = useState(false);

  useEffect(() => {
    if (!enabled) return;

    const android = Capacitor.getPlatform() === 'android';
    let cancelled = false;
    let nativeWatch: string | undefined;
    let webWatch: number | undefined;
    let staleTimer: number | undefined;
    let retryTimer: number | undefined;
    let precise = true;
    let previous: GpsPosition | null = null;
    setPosition(null);
    setError(null);
    setIsWatching(false);

    const applyFix = (
      coords: Parameters<typeof readGpsFix>[0],
      timestamp: number,
      course?: number | null,
    ) => {
      if (cancelled) return;
      const now = Date.now();
      const fix = readGpsFix(coords, timestamp, previous, now, course);
      if (!fix) return;
      previous = fix;
      setPosition(fix);
      setError(precise ? null : 'Enable Precise location in Android settings');
      window.clearTimeout(staleTimer);
      staleTimer = window.setTimeout(
        () => setError('Waiting for a fresh fix'),
        GPS_STALE_AFTER_MS - (now - timestamp),
      );
    };

    const stopNativeWatch = (id: string) => {
      void Geolocation.clearWatch({ id }).catch(() => {});
    };

    const startNativeWatch = async (checkPermission: boolean) => {
      try {
        if (checkPermission) {
          let status = await Geolocation.checkPermissions();
          if (cancelled) return;
          if (status.location !== 'granted' && status.coarseLocation !== 'granted') {
            status = await Geolocation.requestPermissions();
          }
          if (cancelled) return;
          precise = !android || status.location === 'granted';
          if (status.location !== 'granted' && status.coarseLocation !== 'granted') {
            setError('Location permission denied');
            return;
          }
        }

        const handleError = (err: { code?: string; message?: string } | undefined) => {
          if (cancelled) return;
          window.clearTimeout(staleTimer);
          setError(err?.message ?? 'Location unavailable');
          setIsWatching(false);
          if (err?.code !== 'OS-PLUG-GLOC-0002' && err?.code !== 'OS-PLUG-GLOC-0010') return;
          window.clearTimeout(retryTimer);
          retryTimer = window.setTimeout(() => {
            if (nativeWatch !== undefined) stopNativeWatch(nativeWatch);
            nativeWatch = undefined;
            void startNativeWatch(false);
          }, 3000);
        };
        let failed = false;
        const id = await Geolocation.watchPosition(
          { ...(android ? ANDROID_GPS_WATCH_OPTIONS : GPS_WATCH_OPTIONS), enableHighAccuracy: precise },
          (pos, err) => {
            if (cancelled) return;
            if (pos && !err) {
              applyFix(pos.coords, pos.timestamp, pos.coords.course);
            } else {
              failed = true;
              handleError(err);
            }
          },
        );
        if (cancelled || failed) {
          stopNativeWatch(id);
          return;
        }
        nativeWatch = id;
        setIsWatching(true);
      } catch (e) {
        if (!cancelled) {
          setError(e instanceof Error ? e.message : 'GPS error');
          setIsWatching(false);
        }
      }
    };

    if (Capacitor.isNativePlatform()) {
      void startNativeWatch(true);
    } else if (navigator.geolocation) {
      webWatch = navigator.geolocation.watchPosition(
        ({ coords, timestamp }) => applyFix(coords, timestamp, coords.heading),
        (err) => {
          if (cancelled) return;
          window.clearTimeout(staleTimer);
          setError(err.code === 1 ? 'Location permission denied' :
            err.code === 3 ? 'Location request timed out' : 'Location unavailable');
          if (err.code === 1) setIsWatching(false);
        },
        GPS_WATCH_OPTIONS,
      );
      setIsWatching(true);
    } else {
      setError('Geolocation not supported');
    }

    return () => {
      cancelled = true;
      window.clearTimeout(staleTimer);
      window.clearTimeout(retryTimer);
      if (nativeWatch !== undefined) stopNativeWatch(nativeWatch);
      if (webWatch !== undefined) navigator.geolocation.clearWatch(webWatch);
    };
  }, [enabled]);

  return enabled ? { position, error, isWatching } : { position: null, error: null, isWatching: false };
}
