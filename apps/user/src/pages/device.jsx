// The user's settings of the companion. Changes are live on the device while dragging and
// stored there (NVS), like changes in the device menu. Changes on the device show up here.
import React, { useEffect, useState } from 'react';
import { Laptop, Mic, Plus, RotateCcw } from 'lucide-react';
import { Button } from '@ui/components/ui/button';
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from '@ui/components/ui/dialog';
import { SelectRow, SliderRow, SwitchRow } from '@ui/components/fields';
import { useI18n } from '../i18n.jsx';
import { DEVICE, PARAM, hex, settingsProblem, stepOf, useDeviceSettings } from '../state.js';
import { Disclosure, Fact, Group, Message } from '../layout.jsx';
import { BatteryStatus } from './battery.jsx';

const percent = (v) => `${Math.round(v)} %`;
const FORMAT = {
  brightness: percent, volume: percent, sat: percent, lum: percent,
  hue: (v) => `${Math.round(v)}°`,
  rest: (v) => `${Math.round(v)} min`,
};

export function ProblemMessage({ problem, state }) {
  const { t } = useI18n();
  if (!problem) return null;
  return <Message>{t(`device.${problem}`, { fw: state.health?.fw ?? '?' })}</Message>;
}

export function ConnectionGroup({ state }) {
  const { t } = useI18n();
  const [transport, setTransport] = useState(null);
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState(false);
  useEffect(() => {
    window.aic.getConfig().then((cfg) => setTransport(cfg.transport)).catch(() => setError(true));
  }, []);
  const changeTransport = async (value) => {
    setSaving(true);
    setError(false);
    try { setTransport((await window.aic.setConfig({ transport: value })).transport); }
    catch { setError(true); }
    finally { setSaving(false); }
  };
  const h = state.health;
  return (
    <Group id="connection" title={t('voice.connection')}>
      {transport && <fieldset disabled={saving} className="min-w-0">
        <SelectRow label={t('voice.transport')} value={transport}
          options={['auto', 'usb', 'ble'].map((value) => [value, t(`transport.${value}`)])}
          onChange={changeTransport} />
      </fieldset>}
      {h?.connected && <dl>
        <Fact label={t('device.currentConnection')}>{t(h.port?.startsWith('BLE:') ? 'home.bluetooth' : 'home.usb')}</Fact>
      </dl>}
      {state.bridge.kind === 'external' && <Message>{t('voice.external')}</Message>}
      {transport && transport !== 'usb' && !(h?.connected && h.port?.startsWith('BLE:')) &&
        <Disclosure title={t('device.pairing')}><p className="text-sm text-muted-foreground">{t('voice.bluetoothNote')}</p></Disclosure>}
      {error && <Message tone="error">{t('device.connectionSettingsFailed')}</Message>}
    </Group>
  );
}

// The computers connected to the Companion, as tiles. Firmware 0.1.4+ lists all of them
// in its pong; older firmware only tells us about this computer.
const PAIR_MS = 90_000;

function DeviceTile({ host, transport }) {
  const { t } = useI18n();
  return (
    <li className={`grid min-h-32 content-between gap-3 rounded-lg border p-4 ${host.self ? 'border-foreground/40 bg-accent/40' : ''}`}>
      <div className="flex items-start justify-between gap-2">
        <Laptop aria-hidden="true" className="h-6 w-6 text-muted-foreground" />
        {host.voice && (
          <span className="flex items-center gap-1 rounded-full border px-2 py-0.5 text-xs font-medium">
            <Mic aria-hidden="true" className="h-3 w-3" />{t('connections.voice')}
          </span>
        )}
      </div>
      <div className="grid gap-0.5">
        <p className="truncate text-sm font-semibold" title={host.name}>{host.name || t('connections.unnamed')}</p>
        <p className="text-xs text-muted-foreground">
          {[host.self ? t('connections.thisComputer') : null, transport, t('connections.chats', { n: host.chats })]
            .filter(Boolean).join(' · ')}
        </p>
      </div>
    </li>
  );
}

function PairTile() {
  const { t } = useI18n();
  const [until, setUntil] = useState(0);
  const [failed, setFailed] = useState(false);
  const [, tick] = useState(0);
  useEffect(() => {
    if (!until) return undefined;
    const timer = setInterval(() => { tick((n) => n + 1); if (Date.now() >= until) setUntil(0); }, 1000);
    return () => clearInterval(timer);
  }, [until]);
  const open = until > Date.now();
  const start = async () => {
    setFailed(false);
    const r = await window.aic.pairAnother().catch(() => ({ ok: false }));
    if (r?.ok === false) setFailed(true);
    else setUntil(Date.now() + PAIR_MS);
  };
  return (
    <li className="grid">
      <button type="button" onClick={start} disabled={open} aria-live="polite"
              className="grid min-h-32 content-between gap-3 rounded-lg border border-dashed p-4 text-left outline-none transition-colors hover:bg-accent focus-visible:ring-1 focus-visible:ring-ring disabled:cursor-default disabled:hover:bg-transparent">
        <Plus aria-hidden="true" className="h-6 w-6 text-muted-foreground" />
        <span className="grid gap-0.5">
          <span className="text-sm font-semibold">{t('device.pairAnother')}</span>
          <span className="text-xs text-muted-foreground">
            {failed ? t('connections.pairFailed')
              : open ? t('connections.pairOpen', { s: Math.ceil((until - Date.now()) / 1000) })
                : t('connections.pairHint')}
          </span>
        </span>
      </button>
    </li>
  );
}

export function DevicesGroup({ state }) {
  const { t } = useI18n();
  const h = state.health;
  if (!h?.connected) return null;
  const bluetooth = h.port?.startsWith('BLE:');
  const hosts = h.hosts?.length ? h.hosts : [{
    name: h.computer ?? '', self: true, voice: !!h.voiceChat, chats: h.voiceChatOptions?.length ?? 0,
  }];
  const transport = (host) => (host.self ? t(bluetooth ? 'home.bluetooth' : 'home.usb') : t('home.bluetooth'));
  return (
    <Group id="devices" title={t('connections.devices')}>
      <ul className="grid grid-cols-[repeat(auto-fill,minmax(11rem,1fr))] gap-3">
        {hosts.map((host, i) => <DeviceTile key={`${host.name}-${i}`} host={host} transport={transport(host)} />)}
        {bluetooth && hosts.length < 3 && <PairTile />}
      </ul>
      {hosts.length > 1 && <p className="text-sm text-muted-foreground">{t('connections.voiceNote')}</p>}
    </Group>
  );
}

export function DeviceSettings({ state }) {
  const { t } = useI18n();
  const problem = settingsProblem(state);
  const { settings, change, error } = useDeviceSettings(state);
  const ready = !problem && settings;
  const v = settings?.v ?? {};

  const slider = (name, label = t(`set.${name}`)) => {
    const p = PARAM[name];
    if (!p) return null;
    return (
      <SliderRow key={name} label={label} value={v[name] ?? p.def} min={p.min} max={p.max} step={stepOf(name)}
                 format={FORMAT[name] ?? percent} disabled={!ready}
                 onChange={(x) => change({ v: { [name]: x } })} />
    );
  };
  const toggle = (name, label = t(`set.${name}`)) => (
    <SwitchRow key={name} label={label} checked={(v[name] ?? PARAM[name]?.def) >= 0.5} disabled={!ready}
               onChange={(on) => change({ v: { [name]: on ? 1 : 0 } })} />
  );
  const custom = v.custom_color >= 0.5;

  return (
    <>
      <Group id="appearance" title={t('device.appearance')}>
        <ProblemMessage problem={problem} state={state} />
        {error && <Message tone="error">{t('device.failed', { error })}</Message>}
        <div role="radiogroup" aria-label={t('device.identity')} className="grid grid-cols-3 gap-2">
          {DEVICE.identities.map((d) => {
            const active = Math.round(v.identity ?? PARAM.identity.def) === d.i;
            return (
              <button key={d.name} type="button" role="radio" aria-checked={active} disabled={!ready}
                      onClick={() => change({ v: { identity: d.i } })}
                      className={`grid min-h-24 place-items-center gap-2 rounded-lg border p-3 text-sm font-medium outline-none transition-colors focus-visible:ring-1 focus-visible:ring-ring disabled:opacity-50 ${active ? 'border-foreground bg-accent' : 'hover:bg-accent'}`}>
                <svg viewBox="0 0 10 10" className="h-10 w-10" aria-hidden="true">
                  {d.icon.flatMap((row, y) => [...row].map((c, x) => (c === '#' ? <rect key={`${x}-${y}`} x={x} y={y} width="1" height="1" rx="0.3" fill="currentColor" /> : null)))}
                </svg>
                {t(`identity.${d.key}`)}
              </button>
            );
          })}
        </div>
        {slider('brightness')}
        <p className="text-sm font-medium">{t('device.color')}</p>
        <div role="group" aria-label={t('device.presets')} className="flex flex-wrap gap-1">
          {DEVICE.presets.map((p) => {
            const active = !custom && (settings?.color ?? -1) === p.rgb;
            return (
              <button key={p.name} type="button" className="swatch" style={{ '--c': hex(p.rgb) }} disabled={!ready}
                      aria-pressed={active} aria-label={t(`preset.${p.name}`)} title={t(`preset.${p.name}`)}
                      onClick={() => change({ v: { custom_color: 0 }, color: p.rgb })} />
            );
          })}
        </div>
        {toggle('custom_color')}
        {custom && (
          <div className="grid gap-3">
            {slider('hue')}
            {slider('sat')}
            {slider('lum')}
          </div>
        )}
      </Group>

      <Group id="sound" title={t('device.sound')}>
        {slider('volume')}
        <SwitchRow label={t('set.muted')} checked={!!settings?.muted} disabled={!ready}
                   onChange={(on) => change({ muted: on })} />
      </Group>

      <Group id="power" title={t('device.power')}>
        <BatteryStatus state={state} />
        {/* Older firmware does not report rest: no control then. */}
        {(!settings || v.rest !== undefined) && <>
          {slider('rest')}
          <p className="text-sm text-muted-foreground">{t('device.restNote')}</p>
        </>}
      </Group>
    </>
  );
}

export function DeviceReset({ state }) {
  const { t } = useI18n();
  const [resetOpen, setResetOpen] = useState(false);
  const ready = !settingsProblem(state) && state.settings;

  return (
    <>
      <Button variant="outline" size="sm" className="justify-self-start" disabled={!ready} onClick={() => setResetOpen(true)}>
        <RotateCcw aria-hidden="true" />{t('device.reset')}
      </Button>
      <Dialog open={resetOpen} onOpenChange={setResetOpen}>
        <DialogContent>
          <DialogHeader>
            <DialogTitle>{t('device.resetTitle')}</DialogTitle>
            <DialogDescription>{t('device.resetText')}</DialogDescription>
          </DialogHeader>
          <DialogFooter className="gap-2">
            <Button variant="outline" onClick={() => setResetOpen(false)}>{t('common.cancel')}</Button>
            <Button variant="destructive" onClick={async () => { setResetOpen(false); await window.aic.resetSettings(); }}>
              {t('device.resetConfirm')}
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>
    </>
  );
}
