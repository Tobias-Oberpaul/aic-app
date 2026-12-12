// Connections: the Companion link, connected computers, and the agents (voice targets,
// approval mode, Kiro hooks and the policy for risky commands).
import React, { useEffect, useId, useState } from 'react';
import { Button } from '@ui/components/ui/button';
import { Label } from '@ui/components/ui/label';
import { SelectRow, SliderRow, SwitchRow } from '@ui/components/fields';
import { useI18n } from '../i18n.jsx';
import { settingsProblem, useDeviceSettings } from '../state.js';
import { Disclosure, Fact, Group, Message, PageTitle } from '../layout.jsx';
import { ConnectionGroup, DevicesGroup, ProblemMessage } from './device.jsx';
import { AgentVoiceGroups } from './voice.jsx';

function KiroHooks() {
  const { t } = useI18n();
  const [status, setStatus] = useState(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState(null);
  useEffect(() => { window.aic.hooks('status').then(setStatus).catch(e => setError(String(e.message || e))); }, []);
  const run = async (action) => {
    setBusy(true);
    setError(null);
    try { setStatus(await window.aic.hooks(action)); } catch (e) { setError(String(e.message || e)); }
    setBusy(false);
  };
  const state = !status ? (error ? 'error' : 'loading') : !status.installed ? 'missing' : status.outdated ? 'outdated' : 'installed';
  return (
    <Group title={t('agents.kiroSetup')} actions={(
      <div className="flex gap-2">
        {status?.installed && <Button variant="outline" size="sm" disabled={busy} onClick={() => run('uninstall')}>{t('agents.remove')}</Button>}
        {status && state !== 'installed' && (
          <Button size="sm" disabled={busy || !status.python} onClick={() => run('install')}>
            {state === 'outdated' ? t('agents.update') : t('agents.install')}
          </Button>
        )}
      </div>
    )}>
      <p className="text-sm text-muted-foreground">{t('agents.kiroIntro')}</p>
      <dl className="grid">
        <Fact label={t('agents.hooks')}>{t(`agents.hooks.${state}`)}</Fact>
      </dl>
      {status && !status.python && <Message tone="error">{t('agents.noPython')}</Message>}
      {status?.installed && <Message>{t('agents.newSession')}</Message>}
      {error && <Message tone="error">{error}</Message>}
      {status?.installed && <Disclosure title={t('agents.advancedRules')}><Policy /></Disclosure>}
    </Group>
  );
}

function Approvals({ state }) {
  const { t } = useI18n();
  const problem = settingsProblem(state);
  const { settings, change } = useDeviceSettings(state);
  return (
    <Group title={t('agents.approvals')}>
      <SwitchRow label={t('agents.auto')} checked={(settings?.v?.agent_auto ?? 0) >= 0.5} disabled={!!problem || !settings}
                 onChange={(on) => change({ v: { agent_auto: on ? 1 : 0 } })} />
      <ProblemMessage problem={problem} state={state} />
      <p className="text-sm text-muted-foreground">{t('agents.decideOnDevice')}</p>
    </Group>
  );
}

function Policy() {
  const { t } = useI18n();
  const id = useId();
  const [policy, setPolicy] = useState(null);
  const [text, setText] = useState('');
  const [result, setResult] = useState(null);
  useEffect(() => {
    window.aic.getPolicy().then((p) => { setPolicy(p); setText((p.always_ask || []).join('\n')); });
  }, []);
  if (!policy) return null;
  const save = async () => {
    const r = await window.aic.setPolicy({ ...policy, always_ask: text.split('\n') });
    setResult(r);
    if (r.ok) setPolicy(r.policy);
  };
  const edit = (patch) => { setPolicy((p) => ({ ...p, ...patch })); setResult(null); };
  return (
    <Group title={t('agents.policy')} actions={<Button size="sm" onClick={save}>{t('agents.save')}</Button>}>
      <SelectRow label={t('agents.scope')} value={policy.pretool_scope ?? 'risky'}
                 options={['risky', 'all', 'off'].map((s) => [s, t(`scope.${s}`)])}
                 onChange={(s) => edit({ pretool_scope: s })} />
      <SliderRow label={t('agents.timeout')} value={policy.timeout_seconds ?? 100} min={10} max={600} step={10}
                 format={(s) => t('common.seconds', { n: s })} onChange={(s) => edit({ timeout_seconds: s })} />
      <div className="grid gap-1.5">
        <Label htmlFor={id} className="text-xs font-normal text-muted-foreground">{t('agents.patterns')}</Label>
        <textarea id={id} value={text} spellCheck={false} rows={8}
                  onChange={(e) => { setText(e.target.value); setResult(null); }}
                  className="min-h-40 w-full rounded-md border border-input bg-background px-3 py-2 font-mono text-xs leading-relaxed outline-none focus-visible:ring-1 focus-visible:ring-ring" />
      </div>
      {result?.ok && <Message>{t('agents.saved')}</Message>}
      {result && !result.ok && (
        <Message tone="error">{result.invalid ? t('agents.invalid', { list: result.invalid.join(', ') }) : t('agents.saveFailed')}</Message>
      )}
    </Group>
  );
}

export function ConnectionsPage({ state }) {
  const { t } = useI18n();
  return (
    <>
      <PageTitle>{t('nav.connections')}</PageTitle>
      <DevicesGroup state={state} />
      <ConnectionGroup state={state} />
      <AgentVoiceGroups state={state} />
      <Approvals state={state} />
      <KiroHooks />
    </>
  );
}
