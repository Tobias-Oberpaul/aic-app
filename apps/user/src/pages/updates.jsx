import React, { useEffect, useState } from 'react';
import { Button } from '@ui/components/ui/button';
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from '@ui/components/ui/dialog';
import { useI18n } from '../i18n.jsx';
import { Fact, Group, Message } from '../layout.jsx';
import { FirmwareControls } from './firmware.jsx';

export function UpdateNotice({ state, page, setPage }) {
  const { t } = useI18n();
  if (page === 'settings') return null;
  return [
    { kind: 'app', version: state.appReadyVersion ? null : state.appUpdate },
    { kind: 'firmware', version: state.firmwareUpdate },
  ].filter((update) => update.version).map((update) => (
    <div key={update.kind} className="flex flex-wrap items-center justify-between gap-2 rounded-md border bg-muted/40 p-3 text-sm">
      <span role="status">{t(`updates.${update.kind}Available`, { version: update.version })}</span>
      <Button variant="outline" size="sm" onClick={() => setPage('settings', 'updates')}>{t('updates.details')}</Button>
    </div>
  ));
}

export function AppRestartPrompt({ state }) {
  const { t } = useI18n();
  const version = state.appReadyVersion;
  const busy = state.appInstall === 'restarting';
  const firmwareBusy = state.firmwareDownload || state.health?.update?.state === 'running';
  const [open, setOpen] = useState(false);
  const [error, setError] = useState(false);
  useEffect(() => {
    setOpen(!!version);
    setError(false);
  }, [version]);
  if (!version && !busy) return null;

  const restart = async () => {
    const result = await window.aic.restartForAppUpdate(version).catch(() => null);
    setError(!result?.ok);
  };
  return (
    <>
      <div className="flex flex-wrap items-center justify-between gap-2 rounded-md border bg-muted/40 p-3 text-sm">
        <span role="status">{t(busy ? 'updates.app.restarting' : 'updates.restartReady', { version })}</span>
        <Button size="sm" disabled={busy} onClick={() => { setError(false); setOpen(true); }}>{t('updates.restartNow')}</Button>
      </div>
      <Dialog open={open && !!version} onOpenChange={(next) => !busy && setOpen(next)}>
        <DialogContent>
          <DialogHeader>
            <DialogTitle>{t('updates.restartTitle')}</DialogTitle>
            <DialogDescription>{t('updates.restartText', { version })}</DialogDescription>
          </DialogHeader>
          {error && <Message tone="error">{t('updates.installFailed')}</Message>}
          {busy && <div role="status"><Message>{t('updates.app.restarting')}</Message></div>}
          <DialogFooter>
            <Button variant="outline" disabled={busy} onClick={() => setOpen(false)}>{t('updates.later')}</Button>
            <Button disabled={busy || firmwareBusy} onClick={restart}>{t('updates.restartNow')}</Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>
    </>
  );
}

export function CompanionUpdates({ state, info }) {
  const { t } = useI18n();
  const [confirm, setConfirm] = useState(null);
  const [error, setError] = useState(false);
  const [checkError, setCheckError] = useState(false);
  const version = state.appUpdate;
  const status = state.releaseStatus;
  const install = state.appInstall;
  const busy = install === 'downloading' || install === 'restarting';
  const isMac = info?.platform === 'darwin';
  const action = t(isMac ? 'updates.download' : 'updates.install');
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
      {(error || install === 'error') && <Message tone="error">{t(isMac ? 'updates.downloadFailed' : 'updates.installFailed')}</Message>}
      {install === 'downloading' && <div role="status"><Message>{t('updates.app.downloading')}</Message></div>}
      {version && !state.appReadyVersion && <div className="flex flex-wrap items-center justify-between gap-2 text-sm">
        <span>{t('updates.appAvailable', { version })}</span>
        <Button size="sm" disabled={!info || busy || state.firmwareDownload || state.health?.update?.state === 'running'}
                onClick={() => { setError(false); setConfirm(version); }}>{action}</Button>
      </div>}
      <FirmwareControls state={state} />
      <Dialog open={!!confirm} onOpenChange={(open) => !open && setConfirm(null)}>
        <DialogContent>
          <DialogHeader>
            <DialogTitle>{t('updates.appAvailable', { version: confirm ?? '' })}</DialogTitle>
            <DialogDescription>{t(isMac ? 'updates.macInstall' : 'updates.winInstall')}</DialogDescription>
          </DialogHeader>
          <DialogFooter>
            <Button variant="outline" onClick={() => setConfirm(null)}>{t('common.cancel')}</Button>
            <Button disabled={confirm !== version} onClick={async () => {
              const accepted = confirm;
              setConfirm(null);
              const result = await window.aic.applyAppUpdate(accepted).catch(() => null);
              setError(!result?.ok);
            }}>{action}</Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>
    </Group>
  );
}
