import React, { useState } from 'react';
import { Button } from '@ui/components/ui/button';
import { useI18n } from '../i18n.jsx';
import { Fact, Group, Message } from '../layout.jsx';
import { FirmwareControls } from './firmware.jsx';

export function UpdateNotice({ state, page, setPage }) {
  const { t } = useI18n();
  if (page === 'settings' || !state.firmwareUpdate) return null;
  return (
    <div className="flex flex-wrap items-center justify-between gap-2 rounded-md border bg-muted/40 p-3 text-sm">
      <span role="status">{t('updates.firmwareAvailable', { version: state.firmwareUpdate })}</span>
      <Button variant="outline" size="sm" onClick={() => setPage('settings', 'updates')}>{t('updates.details')}</Button>
    </div>
  );
}

export function CompanionUpdates({ state, info }) {
  const { t } = useI18n();
  const [checkError, setCheckError] = useState(false);
  const status = state.releaseStatus;
  const search = async () => {
    setCheckError(false);
    try { await window.aic.checkReleases(); }
    catch { setCheckError(true); }
  };
  const checkStatus = checkError ? 'error' : status;
  return (
    <Group id="updates" title={t('updates.title')} actions={(
      <Button variant="outline" size="sm" disabled={status === 'checking'} onClick={search}>
        {t('updates.check')}
      </Button>
    )}>
      {checkStatus && checkStatus !== 'idle' && <div role="status">
        <Message tone={checkStatus === 'error' ? 'error' : 'muted'}>{t(`updates.${checkStatus}`)}</Message>
      </div>}
      <dl>
        <Fact label={t('updates.desktopVersion')}>{info?.version ?? '–'}</Fact>
        <Fact label={t('home.firmware')}>{state.health?.connected ? state.health.fw ?? '–' : '–'}</Fact>
      </dl>
      <FirmwareControls state={state} />
    </Group>
  );
}
