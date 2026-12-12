// Shell: navigation on the left, one page at a time on the right.
import React, { useEffect, useRef, useState } from 'react';
import { Cable, Gauge, Settings2 } from 'lucide-react';
import { cn } from '@ui/lib/utils';
import { useI18n } from './i18n.jsx';
import { useAppState } from './state.js';
import { ConnectionBadge } from './layout.jsx';
import { HomePage } from './pages/home.jsx';
import { ConnectionsPage } from './pages/agents.jsx';
import { SettingsPage } from './pages/app-page.jsx';
import { UpdateNotice } from './pages/updates.jsx';
import { BatteryWarning } from './pages/battery.jsx';

const PAGES = [
  { id: 'home', icon: Gauge, Page: HomePage },
  { id: 'connections', icon: Cable, Page: ConnectionsPage },
  { id: 'settings', icon: Settings2, Page: SettingsPage },
];
const routeFromHash = () => {
  const [id, section] = location.hash.slice(1).split('/');
  if (id === 'voice' || id === 'agents') return { page: 'connections' };
  if (id === 'device' && !section?.startsWith('updates-')) return { page: 'connections', section: 'connection' };
  if (id === 'device' || id === 'app') return { page: 'settings', section: section?.startsWith('updates-') ? 'updates' : 'general' };
  return PAGES.some((p) => p.id === id) ? { page: id, section } : { page: 'home' };
};

export function App() {
  const { t } = useI18n();
  const state = useAppState();
  const [route, setRoute] = useState(routeFromHash);
  const { page } = route;
  const content = useRef(null);
  const setPage = (page, section) => setRoute({ page, section });
  useEffect(() => {
    const { page, section } = route;
    history.replaceState(null, '', section ? `#${page}/${section}` : `#${page}`);
    const target = section && content.current?.querySelector(`[id="${CSS.escape(section)}"]`);
    if (target) {
      target.focus({ preventScroll: true });
      target.scrollIntoView({ block: 'start' });
    }
    else content.current?.scrollTo(0, 0);
  }, [route]);
  const { Page } = PAGES.find((p) => p.id === page);
  return (
    <div className="app-shell">
      <aside className="flex min-h-0 flex-col border-r bg-muted/30">
        <div className="px-4 pb-3 pt-5">
          <h1 className="text-sm font-semibold">{t('app.name')}</h1>
          <ConnectionBadge state={state} className="mt-2" />
        </div>
        <nav aria-label={t('nav.label')} className="grid gap-1 p-2">
          {PAGES.map(({ id, icon: Icon }) => (
            <button key={id} type="button" aria-current={page === id ? 'page' : undefined} onClick={() => setPage(id)}
                    className={cn('flex h-11 items-center gap-3 rounded-md px-3 text-left text-sm outline-none transition-colors',
                      'focus-visible:ring-1 focus-visible:ring-ring',
                      page === id ? 'bg-background font-medium text-foreground shadow-sm' : 'text-muted-foreground hover:bg-accent hover:text-accent-foreground')}>
              <Icon aria-hidden="true" className="h-4 w-4 shrink-0" />
              {t(`nav.${id}`)}
            </button>
          ))}
        </nav>
      </aside>
      <main ref={content} className="app-content">
        <div className="mx-auto grid min-w-0 max-w-2xl gap-5 px-5 py-5 sm:px-7 sm:py-6">
          <UpdateNotice state={state} page={page} setPage={setPage} />
          {page !== 'settings' && <BatteryWarning state={state} />}
          <Page state={state} setPage={setPage} />
        </div>
      </main>
    </div>
  );
}
