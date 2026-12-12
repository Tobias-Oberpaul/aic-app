// Chat routing, local speech commands and speech diagnostics for the Agents page.
import React, { useEffect, useState } from 'react';
import { SelectRow, SwitchRow } from '@ui/components/fields';
import { Button } from '@ui/components/ui/button';
import { useI18n } from '../i18n.jsx';
import { Disclosure, Fact, Group, Message } from '../layout.jsx';

const short = (p) => (p ? p.replace(/^\/Users\/[^/]+/, '~') : '');

export function AgentVoiceGroups({ state }) {
  const { t } = useI18n();
  const [cfg, setCfg] = useState(null);
  const [busy, setBusy] = useState(false);
  const [arrival, setArrival] = useState(null);
  const [chatError, setChatError] = useState(false);
  const [configError, setConfigError] = useState(false);
  const [modelRequestPending, setModelRequestPending] = useState(false);
  const [modelRequestError, setModelRequestError] = useState(false);
  const download = state.whisperDownload;
  const downloading = Number.isInteger(download?.percent);
  useEffect(() => { window.aic.getConfig().then(setCfg).catch(() => setConfigError(true)); }, [download?.complete]);
  const save = async (patch) => {
    setBusy(true);
    setConfigError(false);
    try { setCfg(await window.aic.setConfig(patch)); }
    catch { setConfigError(true); }
    finally { setBusy(false); }
  };
  const found = (ok, path) => (ok ? short(path) : t('voice.missing'));
  const s = cfg?.status;
  const installModel = async () => {
    setModelRequestPending(true);
    setModelRequestError(false);
    try { setCfg(await window.aic.downloadWhisperModel()); }
    catch { setModelRequestError(true); }
    finally { setModelRequestPending(false); }
  };
  const chats = state.health?.voiceChatOptions ?? [];
  const selectedChat = state.health?.voiceChatSelected ?? 'auto';
  const chatOptions = [['auto', t('voice.autoChat')], ...chats.map(chat => [chat.key, chat.agent + ' · ' + chat.name])];
  if (selectedChat !== 'auto' && !chats.some(chat => chat.key === selectedChat)) {
    chatOptions.push([selectedChat, t('voice.missingChat')]);
  }
  const selectChat = async (key) => {
    try { setChatError(!(await window.aic.selectVoiceChat(key)).ok); }
    catch { setChatError(true); }
  };
  const measurements = state.health?.voiceMeasurements ?? [];
  const duration = (ms) => ms == null ? '—' : (ms / 1000).toLocaleString(undefined, {
    minimumFractionDigits: 2, maximumFractionDigits: 2,
  }) + ' s';
  return (
    <>
      <Group title={t('voice.agents')}>
        {state.health?.voiceGpuPaused && <Message>{t('voice.gpuPaused')}</Message>}
        <dl>
          <Fact label={t('voice.chatConnection')}>{state.health?.voiceChat?.name || t('voice.noChat')}</Fact>
        </dl>
        {(chats.length > 1 || selectedChat !== 'auto') && <SelectRow label={t('voice.chatTarget')}
          value={selectedChat} options={chatOptions} onChange={selectChat} />}
        {chatError && <Message tone="error">{t('voice.chatSelectionFailed')}</Message>}
        {!state.health?.voiceChat && <Message>{t(state.health?.detectedChat ? 'voice.chatDetected' : 'voice.chatUnavailable')}</Message>}
        {state.health?.voiceChat && !state.health?.voiceGpuPaused && <p className="text-sm text-muted-foreground">{t('voice.holdToSpeak')}</p>}
        {state.health?.voice && <Message tone={state.health.voice.phase === 'error' ? 'error' : undefined}>
          {state.health.voice.agent} · {t(state.health.voice.phase === 'done' ? 'voice.chatSubmitted' : `voice.phase.${state.health.voice.phase}`)}
        </Message>}
        {s?.whisperRuntime && !s.whisperModel && <div className="flex flex-wrap items-center gap-3">
          {downloading ? <>
            <progress className="grow" max="100" value={download.percent} aria-label={t('voice.downloadModel')} />
            <span className="tabular-nums">{download.percent} %</span>
            <Button type="button" variant="outline" size="sm"
              onClick={() => window.aic.cancelWhisperDownload()}>{t('voice.cancelModelDownload')}</Button>
          </> : <Button type="button" variant="outline" size="sm" disabled={modelRequestPending}
            onClick={installModel}>{t('voice.downloadModel')}</Button>}
        </div>}
        {(download?.failed || modelRequestError) && <Message tone="error">{t('voice.modelDownloadFailed')}</Message>}
        {configError && <Message tone="error">{t('voice.configFailed')}</Message>}
        <Disclosure title={t('voice.diagnostics')}>
          {s && <dl>
            <Fact label="Whisper">{found(s.whisperRuntime, cfg.whisperCli)}</Fact>
            <Fact label={t('voice.model')}>{found(s.whisperModel, cfg.whisperModel)}</Fact>
          </dl>}
          {state.health?.voiceWarmup === 'warming' && <Message>{t('voice.cudaWarming')}</Message>}
          {measurements.length > 0 && <>
            <h4 className="text-sm font-semibold">{t('voice.latency.title')}</h4>
            <p className="text-sm text-muted-foreground">{t('voice.latency.hint')}</p>
            <div className="overflow-x-auto" tabIndex={0} role="region" aria-label={t('voice.latency.title')}>
              <table className="w-full text-left text-sm tabular-nums">
                <thead>
                  <tr className="border-b">
                    {['time', 'hold', 'audio', 'whisper', 'handoff', 'total', 'codex', 'visible'].map(key =>
                      <th scope="col" key={key} className="px-2 py-2">{t('voice.latency.' + key)}</th>)}
                  </tr>
                </thead>
                <tbody>
                  {measurements.map((row, i) => <tr key={row.id} className="border-b">
                    <td className="whitespace-nowrap px-2 py-2">{new Date(row.at).toLocaleTimeString()} · {row.agent}</td>
                    {[row.holdMs, row.audioMs, row.whisperMs, row.deliveryMs, row.totalMs, row.codexReceivedMs].map((ms, j) =>
                      <td key={j} className="whitespace-nowrap px-2 py-2">{duration(ms)}</td>)}
                    <td className="whitespace-nowrap px-2 py-2">
                      {arrival?.id === row.id ? duration(arrival.ms) : i === 0 && row.totalMs != null
                        ? <button type="button" className="rounded border px-2 py-1"
                            onClick={() => setArrival({ id: row.id, ms: Date.now() - row.at })}>{t('voice.latency.mark')}</button>
                        : '—'}
                    </td>
                  </tr>)}
                </tbody>
              </table>
            </div>
          </>}
        </Disclosure>
      </Group>

      <Group title={t('voice.commands')}>
        <p className="text-sm text-muted-foreground">{t('voice.commandsIntro')}</p>
        <SwitchRow label={t('voice.commandsOn')} checked={!!cfg?.voiceCommands} disabled={busy || !s?.whisper}
                   onChange={(on) => save({ voiceCommands: on })} />
        <p className="text-sm text-muted-foreground">{t(s?.voiceCommands ? 'voice.commandsHow' : 'voice.commandsDevice')}</p>
      </Group>
    </>
  );
}
