// Page building blocks: a title and flat groups separated by lines (no nested cards).
import React from 'react';
import { ChevronRight } from 'lucide-react';
import { cn } from '@ui/lib/utils';
import { useI18n } from './i18n.jsx';

export function PageTitle({ children, actions }) {
  return (
    <div className="flex min-h-11 items-center justify-between gap-3">
      <h2 className="text-xl font-semibold tracking-tight">{children}</h2>
      {actions}
    </div>
  );
}

export function Group({ title, children, actions, id }) {
  return (
    <section id={id} tabIndex={id ? -1 : undefined} aria-labelledby={id && title ? `${id}-heading` : undefined}
             className="grid scroll-mt-6 gap-3 border-t pt-5">
      {(title || actions) && (
        <div className="flex min-h-9 items-center justify-between gap-3">
          {title && <h3 id={id ? `${id}-heading` : undefined} className="text-sm font-semibold">{title}</h3>}
          {actions}
        </div>
      )}
      {children}
    </section>
  );
}

export function Disclosure({ title, children }) {
  return (
    <details className="group min-w-0">
      <summary className="flex min-h-11 cursor-pointer list-none items-center gap-2 rounded-md text-sm font-medium outline-none hover:text-foreground focus-visible:ring-1 focus-visible:ring-ring [&::-webkit-details-marker]:hidden">
        <ChevronRight className="size-4 shrink-0 text-muted-foreground group-open:rotate-90" aria-hidden="true" />
        {title}
      </summary>
      <div className="grid min-w-0 gap-4 pb-2 pt-2">{children}</div>
    </details>
  );
}

export function Fact({ label, children }) {
  return (
    <div className="flex min-h-9 items-baseline justify-between gap-4 text-sm">
      <dt className="text-muted-foreground">{label}</dt>
      <dd className="min-w-0 break-words text-right font-medium">{children}</dd>
    </div>
  );
}

// Connection in words plus a dot (state never by colour alone).
export function ConnectionBadge({ state, className }) {
  const { t } = useI18n();
  const h = state.health;
  const pending = h?.connected ? h.pending ?? 0 : 0;
  const text = !h ? t('status.noBridge') : h.connected ? t('status.connected') : t('status.disconnected');
  return (
    <span className={cn('inline-flex flex-wrap items-center gap-2 text-xs text-muted-foreground', className)} role="status" aria-live="polite">
      <span aria-hidden="true" className={cn('h-2.5 w-2.5 rounded-full border',
        h?.connected ? 'border-transparent bg-face' : 'border-muted-foreground bg-transparent')} />
      {text}
      {pending > 0 && <span className="rounded-full bg-primary px-2 py-0.5 text-[11px] font-semibold text-primary-foreground">{t('status.pending', { n: pending })}</span>}
    </span>
  );
}

export function Message({ children, tone = 'muted' }) {
  return (
    <p role={tone === 'error' ? 'alert' : undefined}
       className={cn('rounded-md border px-3 py-2.5 text-sm', tone === 'error' ? 'border-destructive/50 text-destructive' : 'bg-muted/40 text-muted-foreground')}>
      {children}
    </p>
  );
}
