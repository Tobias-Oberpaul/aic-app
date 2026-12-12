// Firmware updates from GitHub Releases (Bluetooth or USB): confirm the offer,
// follow the progress. The device checks the image and restarts; a firmware that does
// not start rolls back (firmware/main/ota.c).
import React, { useState } from 'react';
import { Button } from '@ui/components/ui/button';
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from '@ui/components/ui/dialog';
import { useI18n } from '../i18n.jsx';
import { Message } from '../layout.jsx';

export function FirmwareControls({ state }) {
  const { t } = useI18n();
  const [image, setImage] = useState(null);
  const [error, setError] = useState(null);
  const h = state.health;
  const u = h?.update ?? { state: 'idle' };
  const running = u.state === 'running';
  const ours = state.bridge.kind === 'app';
  const ready = !!h?.connected && ours && !running && !state.firmwareDownload && !state.appUpdating;
  const bluetooth = h?.port?.startsWith('BLE:');
  const via = t(bluetooth ? 'home.bluetooth' : 'home.usb');

  const start = async () => {
    const img = image;
    setImage(null);
    const r = await window.aic.installFirmwareUpdate(img.version)
      .catch((e) => ({ ok: false, error: e.message }));
    if (r.ok === false) setError(r.error);
  };

  return (
    <>
      {!ours && h && <Message>{t('fw.externalBridge')}</Message>}
      {state.firmwareUpdate && (
        <div className="flex flex-wrap items-center justify-between gap-2 text-sm">
          <span>{t('updates.firmwareAvailable',
                   { version: state.firmwareUpdate })}</span>
          <Button size="sm" disabled={!ready} onClick={() => {
            setError(null);
            setImage({ version: state.firmwareUpdate });
          }}>{t('updates.install')}</Button>
        </div>
      )}
      {state.firmwareDownload && <div role="status"><Message>{t('updates.firmwareDownload')}</Message></div>}
      {running && (
        <div className="grid gap-2" role="status" aria-live="polite">
          <div className="flex justify-between text-sm"><span>{t('fw.running', { via: u.transport === 'ble' ? t('home.bluetooth') : t('home.usb') })}</span><span className="font-mono">{u.pct} %</span></div>
          <div className="h-2 overflow-hidden rounded-full bg-muted" aria-hidden="true">
            <div className="h-full bg-primary transition-[width]" style={{ width: `${u.pct}%` }} />
          </div>
          <p className="text-xs text-muted-foreground">{t('fw.keepClose')}</p>
        </div>
      )}
      {u.state === 'done' && <Message>{t('fw.done', { s: u.seconds ?? '?' })}</Message>}
      {u.state === 'error' && <Message tone="error">{t('fw.failed', { error: u.error })}</Message>}
      {error && <Message tone="error">{t('fw.failed', { error })}</Message>}

      <Dialog open={!!image} onOpenChange={(o) => !o && setImage(null)}>
        <DialogContent>
          <DialogHeader>
            <DialogTitle>{t('fw.confirmTitle')}</DialogTitle>
            <DialogDescription>
              {t('updates.firmwareConfirm', { version: image?.version ?? '', via })}
            </DialogDescription>
          </DialogHeader>
          {bluetooth && <p className="text-sm text-muted-foreground">{t('fw.bluetoothAudio')}</p>}
          <DialogFooter className="gap-2">
            <Button variant="outline" onClick={() => setImage(null)}>{t('common.cancel')}</Button>
            <Button disabled={!ready || (image?.version !== state.firmwareUpdate)} onClick={start}>{t('fw.start')}</Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>
    </>
  );
}
