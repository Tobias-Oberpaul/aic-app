import React from 'react';
import { useI18n } from '../i18n.jsx';
import { Fact, Message } from '../layout.jsx';

export function connectedBattery(state) {
  const battery = state.health?.connected ? state.health.battery : null;
  return Number.isInteger(battery?.percent) && battery.percent >= 0 && battery.percent <= 100 ? battery : null;
}

export function BatteryWarning({ state }) {
  const { t } = useI18n();
  const battery = connectedBattery(state);
  if (!battery?.low || battery.charging) return null;
  return <Message tone="error">{t('battery.low', { percent: battery.percent })}</Message>;
}

export function BatteryStatus({ state }) {
  const { t } = useI18n();
  const battery = connectedBattery(state);
  if (!state.health?.connected) return null;
  return (
    <>
      {battery ? <>
        <dl>
          <Fact label={t('battery.level')}>{battery.percent} %{battery.charging && ` · ${t('battery.charging')}`}</Fact>
        </dl>
        <progress className="h-2 w-full accent-current" max={100} value={battery.percent} aria-label={t('battery.level')} />
        <BatteryWarning state={state} />
      </> : <Message>{t('battery.unavailable')}</Message>}
    </>
  );
}
