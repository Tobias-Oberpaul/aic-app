// Overview: is the companion there, what runs on it, quick commands.
import React, { useState } from 'react';
import { Music, Sun, SunDim, Volume1, Volume2, VolumeX } from 'lucide-react';
import { Button } from '@ui/components/ui/button';
import { useI18n } from '../i18n.jsx';
import { Fact, Group, Message, PageTitle } from '../layout.jsx';
import { connectedBattery } from './battery.jsx';

export function HomePage({ state, setPage }) {
  const { t } = useI18n();
  const h = state.health;
  const connected = !!h?.connected;
  const battery = connectedBattery(state);
  const connectionHint = h?.transport === 'ble' ? 'home.findBluetooth'
    : h?.transport === 'auto' ? 'home.findAutomatically'
    : h?.transport === 'usb' ? 'home.plugIn'
    : h ? 'home.waitForCompanion' : 'home.bridgeStarting';
  const [error, setError] = useState(null);
  const run = async (name) => {
    const r = await window.aic.command(name);
    setError(r.ok === false ? t('cmd.failed', { error: r.error }) : null);
  };
  const muted = state.settings?.muted;
  const commands = [
    ['sing', Music],
    [muted ? 'unmute' : 'mute', muted ? Volume2 : VolumeX],
    ['volume_down', Volume1], ['volume_up', Volume2],
    ['darker', SunDim], ['brighter', Sun],
  ];
  return (
    <>
      <PageTitle>{t('nav.home')}</PageTitle>
      <section className="grid gap-3 rounded-lg border bg-muted/25 p-4">
        <h3 className="text-sm font-semibold">{t(connected ? 'home.connected' : 'home.notConnected')}</h3>
        {connected ? <dl>
          <Fact label={t('home.port')}>{h.port?.startsWith('BLE:') ? t('home.bluetooth') : t('home.usb')}</Fact>
          {battery && <Fact label={t('battery.level')}>{battery.percent} %{battery.charging && ` · ${t('battery.charging')}`}</Fact>}
          <Fact label={t('voice.chatConnection')}>{h.voiceChat?.name || t('voice.noChat')}</Fact>
        </dl> : <>
          <p className="text-sm text-muted-foreground">{t(connectionHint)}</p>
          <Button variant="outline" size="sm" className="justify-self-start" onClick={() => setPage('connections', 'connection')}>
            {t('home.connectionSettings')}
          </Button>
        </>}
        {state.bridge.kind === 'error' && <Message tone="error">{t('bridge.error', { error: state.bridge.error })}</Message>}
      </section>
      {connected && <Group title={t('home.commands')}>
        <div className="grid grid-cols-2 gap-2 sm:grid-cols-3">
          {commands.map(([name, Icon]) => (
            <Button key={name} variant="outline" onClick={() => run(name)}>
              <Icon aria-hidden="true" />{t(`cmd.${name}`)}
            </Button>
          ))}
        </div>
        {error && <Message tone="error">{error}</Message>}
      </Group>}
    </>
  );
}
