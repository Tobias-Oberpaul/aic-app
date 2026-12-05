// One settings page for the Companion and this computer.
import React, { useEffect, useState } from 'react';
import { Button } from '@ui/components/ui/button';
import { SelectRow, SwitchRow } from '@ui/components/fields';
import { LANGUAGES, loadPref, savePref, useI18n } from '../i18n.jsx';
import { Disclosure, Fact, Group, Message, PageTitle } from '../layout.jsx';
import { CompanionUpdates } from './updates.jsx';
import { ConnectionGroup, DeviceReset, DeviceSettings } from './device.jsx';

const SECTIONS = [
  ['connection', 'voice.connection'],
  ['appearance', 'device.appearance'],
  ['sound', 'device.sound'],
  ['general', 'settings.general'],
  ['updates', 'updates.title'],
];

function applyTheme(theme) {
  const dark = theme === 'system' ? matchMedia('(prefers-color-scheme: dark)').matches : theme === 'dark';
  document.documentElement.classList.toggle('dark', dark);
  document.documentElement.style.colorScheme = dark ? 'dark' : 'light';
}

export function SettingsPage({ state, setPage }) {
  const { t, lang, system, following, setLang } = useI18n();
  const [info, setInfo] = useState(null);
  const [loginBusy, setLoginBusy] = useState(false);
  const [loginError, setLoginError] = useState(false);
  const [theme, setTheme] = useState(() => loadPref('theme', 'system'));
  useEffect(() => { window.aic.getApp().then(setInfo); }, [state.health?.connected]);
  useEffect(() => {
    applyTheme(theme);
    const mq = matchMedia('(prefers-color-scheme: dark)');
    const follow = () => theme === 'system' && applyTheme('system');
    mq.addEventListener('change', follow);
    return () => mq.removeEventListener('change', follow);
  }, [theme]);
  const systemLabel = LANGUAGES.find((l) => l.code === system)?.label ?? system;
  const changeLogin = async (on) => {
    setLoginBusy(true);
    setLoginError(false);
    try {
      await window.aic.setOpenAtLogin(on);
      setInfo(await window.aic.getApp());
    } catch {
      setLoginError(true);
      setInfo(await window.aic.getApp().catch(() => null));
    } finally {
      setLoginBusy(false);
    }
  };
  return (
    <>
      <PageTitle>{t('nav.settings')}</PageTitle>
      <nav aria-label={t('settings.sections')} className="flex flex-wrap gap-1">
        {SECTIONS.map(([id, label]) => (
          <Button key={id} type="button" variant="outline" size="sm" onClick={() => setPage('settings', id)}>
            {t(label)}
          </Button>
        ))}
      </nav>
      <ConnectionGroup state={state} />
      <DeviceSettings state={state} />
      <Group id="general" title={t('settings.general')}>
        <SwitchRow label={t('app.login')} checked={!!info?.openAtLogin} disabled={!info || loginBusy}
                   onChange={changeLogin} />
        {info?.loginApprovalNeeded && <Message>{t('app.loginApproval')}</Message>}
        {loginError && <Message tone="error">{t('app.loginFailed')}</Message>}
        <SelectRow label={t('app.language')} value={following ? 'system' : lang}
                   options={[['system', t('app.languageSystem', { lang: systemLabel })], ...LANGUAGES.map((l) => [l.code, l.label])]}
                   onChange={(v) => setLang(v === 'system' ? null : v)} />
        <SelectRow label={t('app.theme')} value={theme}
                   options={['system', 'light', 'dark'].map((x) => [x, t(`theme.${x}`)])}
                   onChange={(x) => { setTheme(x); savePref('theme', x); }} />
      </Group>
      <CompanionUpdates state={state} info={info} />
      <Group>
        <Disclosure title={t('app.diagnostics')}>
          <dl className="grid">
            {state.health?.connected && state.health.board && <Fact label={t('home.board')}>{state.health.board}</Fact>}
            <Fact label={t('home.bridge')}>{t(`bridge.${state.bridge.kind}`, { error: state.bridge.error })}</Fact>
          </dl>
          <pre aria-label={t('app.log')} tabIndex={0} className="max-h-64 overflow-auto rounded-md border bg-muted/40 p-3 font-mono text-[11px] leading-relaxed text-muted-foreground">
            {info?.logs?.length ? info.logs.join('\n') : t('app.logEmpty')}
          </pre>
          <DeviceReset state={state} />
        </Disclosure>
      </Group>
    </>
  );
}
