import React, { useState } from 'react';
import { Button } from '@ui/components/ui/button';
import { useI18n } from '../i18n.jsx';
import { Fact, Group, Message } from '../layout.jsx';
import { FirmwareControls } from './firmware.jsx';

export function UpdateNotice({ state, page, setPage }) {
  const { t } = useI18n();
  const notices = [];
  if (state.appUpdateStatus === 'available') notices.push(t('updates.appAvailable'));
  if (state.firmwareUpdate) notices.push(t('updates.firmwareAvailable', { version: state.firmwareUpdate }));
  if (page === 'settings' || notices.length === 0) return null;
  return (
    <div className="flex flex-wrap items-center justify-between gap-2 rounded-md border bg-muted/40 p-3 text-sm">
      <div role="status">{notices.map((notice) => <p key={notice}>{notice}</p>)}</div>
      <Button variant="outline" size="sm" onClick={() => setPage('settings', 'updates')}>{t('updates.details')}</Button>
    </div>
  );
}

export function CompanionUpdates({ state, info }) {
  const { t } = useI18n();
  const [checkError, setCheckError] = useState(false);
  const [installError, setInstallError] = useState(null);
  const [requested, setRequested] = useState(false);
  const updating = requested || state.appUpdating;
  const install = async () => {
    setRequested(true); setInstallError(null);
    try { const result = await window.aic.installAppUpdate(); if (!result.ok) setInstallError(result.error); }
    catch { setInstallError(t('updates.appInstallFailed')); }
    finally { setRequested(false); }
  };
  const status = state.releaseStatus;
  const appStatus = state.appUpdateStatus;
  const search = async () => {
    setCheckError(false);
    try { await window.aic.checkReleases(); }
    catch { setCheckError(true); }
  };
  const checkStatus = checkError ? 'error' : status;
  return (
    <Group id="updates" title={t('updates.title')} actions={(
      <Button variant="outline" size="sm" disabled={updating || status === 'checking'} onClick={search}>
        {t('updates.check')}
      </Button>
    )}>
      <dl>
        <Fact label={t('updates.desktopVersion')}>
          {info?.version ?? '–'}{info?.revision && <span className="ml-2 font-mono text-xs text-muted-foreground">{info.revision.slice(0, 7)}</span>}
        </Fact>
      </dl>
      {!updating && appStatus && appStatus !== 'idle' && <div role="status">
        <Message tone={appStatus === 'error' ? 'error' : 'muted'}>{t(`updates.app.${appStatus}`)}</Message>
      </div>}
      {(appStatus === 'available' || state.appUpdateError || updating) && <div className="space-y-2 text-sm">
        <p>{t('updates.appRestartHint')}</p>
        <Button size="sm" disabled={updating || status === 'checking'} onClick={install}>
          {t(updating ? 'updates.appUpdating' : 'updates.appInstall')}
        </Button>
      </div>}
      {state.appUpdating && <div role="status" aria-live="polite"><Message>{t('updates.step.' + (state.appUpdateStep || 'fetch'))}</Message></div>}
      {(installError || state.appUpdateError) && <Message tone="error">{installError || state.appUpdateError}</Message>}
      <dl>
        <Fact label={t('home.firmware')}>{state.health?.connected ? state.health.fw ?? '–' : '–'}</Fact>
      </dl>
      {checkStatus && checkStatus !== 'idle' && <div role="status">
        <Message tone={checkStatus === 'error' ? 'error' : 'muted'}>{t(`updates.${checkStatus}`)}</Message>
      </div>}
      <FirmwareControls state={state} />
    </Group>
  );
}
