// App state from the main process, and the device settings with live editing.
import { useCallback, useEffect, useRef, useState } from 'react';

// Ranges and presets from the firmware sources (build.mjs).
/* global __DEVICE__ */
export const DEVICE = __DEVICE__;
export const PARAM = Object.fromEntries(DEVICE.settings.map((p) => [p.name, p]));
// UI step per setting: user values in steps of 5 (ui-design.md), look values finer.
export const STEP = { brightness: 5, volume: 5, hue: 5, sat: 5, lum: 5, glow: 0.05, pitch: 2, rest: 1 };
export const stepOf = (name) => STEP[name] ?? 0.05;
export const PROTO_SETTINGS = 2;

const EMPTY = { bridge: { kind: 'none' }, health: null, settings: null, settingsBlocked: null };

export function useAppState() {
  const [state, setState] = useState(EMPTY);
  useEffect(() => {
    let alive = true;
    window.aic.getState().then((s) => alive && setState(s));
    const off = window.aic.onState(setState);
    return () => { alive = false; off(); };
  }, []);
  return state;
}

// Why settings are not available right now (null = available).
export function settingsProblem(state) {
  const h = state.health;
  if (!h) return 'noBridge';
  if (!h.connected) return 'offline';
  if ((h.proto ?? 1) < PROTO_SETTINGS) return 'oldFirmware';
  if (state.settingsBlocked === 'bridge') return 'oldBridge';
  if (!state.settings) return 'loading';
  return null;
}

const EDIT_HOLD_MS = 600;     // remote updates wait this long after the last local change
const SEND_EVERY_MS = 60;     // live while dragging, without flooding the serial line

// Device settings: optimistic local copy, changes sent live (throttled). Reports from
// the device win again once the user stops changing values.
export function useDeviceSettings(state) {
  const remote = state.settings;
  const [local, setLocal] = useState(remote);
  const remoteRef = useRef(remote);
  const lastEdit = useRef(0);
  const pending = useRef(null);
  const sendTimer = useRef(null);
  const holdTimer = useRef(null);
  const [error, setError] = useState(null);

  useEffect(() => {
    remoteRef.current = remote;
    if (Date.now() - lastEdit.current > EDIT_HOLD_MS) setLocal(remote);
  }, [remote]);
  useEffect(() => () => { clearTimeout(sendTimer.current); clearTimeout(holdTimer.current); }, []);

  const flush = useCallback(() => {
    sendTimer.current = null;
    const body = pending.current;
    pending.current = null;
    if (!body) return;
    window.aic.setSettings(body).then((r) => setError(r.ok === false ? r.error : null));
  }, []);

  // patch: { v: { name: value }, color, muted }
  const change = useCallback((patch) => {
    lastEdit.current = Date.now();
    setLocal((prev) => prev && ({
      ...prev,
      ...(patch.color !== undefined && { color: patch.color }),
      ...(patch.muted !== undefined && { muted: patch.muted }),
      v: { ...prev.v, ...patch.v },
    }));
    const p = pending.current ?? { v: {} };
    Object.assign(p.v, patch.v);
    if (patch.color !== undefined) p.color = patch.color;
    if (patch.muted !== undefined) p.muted = patch.muted;
    pending.current = p;
    if (!sendTimer.current) sendTimer.current = setTimeout(flush, SEND_EVERY_MS);
    clearTimeout(holdTimer.current);
    holdTimer.current = setTimeout(() => setLocal(remoteRef.current), EDIT_HOLD_MS + 50);
  }, [flush]);

  return { settings: local, change, error };
}

export const hex = (rgb) => `#${(rgb >>> 0 & 0xffffff).toString(16).padStart(6, '0')}`;
