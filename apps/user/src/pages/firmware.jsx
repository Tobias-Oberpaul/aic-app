// Firmware update without a cable (Bluetooth, or USB lines): pick the image, confirm,
// follow the progress. The device checks the image and restarts; a firmware that does
// not start rolls back (firmware/main/ota.c).
import React, { useState } from 'react';
import { Upload } from 'lucide-react';
import { Button } from '@ui/components/ui/button';
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from '@ui/components/ui/dialog';
import { useI18n } from '../i18n.jsx';
import { Disclosure, Message } from '../layout.jsx';

const mb = (n) => `${(n / 1024 / 1024).toFixed(2)} MB`;

export function FirmwareControls({ state }) {
  const { t } = useI18n();
  const [image, setImage] = useState(null);
  const [error, setError] = useState(null);
  const h = state.health;
  const u = h?.update ?? { state: 'idle' };
  const running = u.state === 'running';
  const ours = state.bridge.kind === 'app';
  const appInstalling = state.appInstall === 'downloading' || state.appInstall === 'restarting';
  const ready = !!h?.connected && ours && !running && !state.firmwareDownload && !appInstalling;
  const bluetooth = h?.port?.startsWith('BLE:');
  const via = t(bluetooth ? 'home.bluetooth' : 'home.usb');

  const pick = async () => {
    setError(null);
    const img = await window.aic.pickFirmware();
    if (img) setImage(img);
  };
  const start = async () => {
    const img = image;
    setImage(null);
    const r = await (img.version ? window.aic.installFirmwareUpdate(img.version, img.source) : window.aic.updateFirmware(img.file))
      .catch((e) => ({ ok: false, error: e.message }));
    if (r.ok === false) setError(r.error);
  };

  return (
    <>
      {!ours && h && <Message>{t('fw.externalBridge')}</Message>}
      {state.firmwareUpdate && (
        <div className="flex flex-wrap items-center justify-between gap-2 text-sm">
          <span>{t(state.firmwareUpdateSource === 'bundled' ? 'fw.bundledAvailable' : 'updates.firmwareAvailable',
                   { version: state.firmwareUpdate })}</span>
          <Button size="sm" disabled={!ready} onClick={() => {
            setError(null);
            setImage({ version: state.firmwareUpdate, source: state.firmwareUpdateSource ?? null });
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
      <Disclosure title={t('fw.manual')}>
        <Button variant="ghost" size="sm" disabled={!ready} onClick={pick}>
          <Upload aria-hidden="true" />{t('fw.choose')}
        </Button>
      </Disclosure>

      <Dialog open={!!image} onOpenChange={(o) => !o && setImage(null)}>
        <DialogContent>
          <DialogHeader>
            <DialogTitle>{t('fw.confirmTitle')}</DialogTitle>
            <DialogDescription>
              {image?.version
                ? t(image.source === 'bundled' ? 'fw.bundledConfirm' : 'updates.firmwareConfirm', { version: image.version, via })
                : t('fw.confirmText', { name: image?.name ?? '', size: image ? mb(image.size) : '', via,
                                        date: image ? new Date(image.modified).toLocaleString() : '' })}
            </DialogDescription>
          </DialogHeader>
          {bluetooth && <p className="text-sm text-muted-foreground">{t('fw.bluetoothAudio')}</p>}
          <DialogFooter className="gap-2">
            <Button variant="outline" onClick={() => setImage(null)}>{t('common.cancel')}</Button>
            <Button disabled={!ready || (!!image?.version && (image.version !== state.firmwareUpdate ||
              image.source !== (state.firmwareUpdateSource ?? null)))} onClick={start}>{t('fw.start')}</Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>
    </>
  );
}
