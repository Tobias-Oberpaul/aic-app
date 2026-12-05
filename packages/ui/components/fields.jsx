// Form rows used across the Creator. Every row is at least 44 px high and the whole row is
// the hit area (Creator target rule in .kiro/steering/ui-design.md).
import React, { createContext, useCallback, useContext, useEffect, useId, useMemo, useRef, useState } from 'react';
import { Label } from '@ui/components/ui/label';
import { Slider } from '@ui/components/ui/slider';
import { Switch } from '@ui/components/ui/switch';
import { Input } from '@ui/components/ui/input';
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from '@ui/components/ui/select';
import { Tooltip, TooltipContent, TooltipTrigger } from '@ui/components/ui/tooltip';
import { ChevronDown } from 'lucide-react';
import { cn } from '@ui/lib/utils';

// Panel sections, as in the 3d-editor (Tobias-Oberpaul/3d-editor, Inspector.jsx):
// - docked panels: flat sections separated by a line, never cards inside a panel
// - floating panels: every section is its own card over the viewer
// - accordion per scope: one section open at a time, remembered; without a stored choice
//   the first one is open. The open section takes the height that is left and scrolls
//   inside, the panel itself never scrolls.
const OPEN_KEY = 'aic-creator-open';
const Sections = createContext(null);
export const PanelMode = createContext(false);          // true = floating
export const floatingCard = 'pointer-events-auto rounded-xl border bg-background shadow-sm';

export function SectionsProvider({ scope, children }) {
  const [open, setOpen] = useState(() => { try { return JSON.parse(localStorage.getItem(OPEN_KEY) || '{}'); } catch { return {}; } });
  const first = useRef({});
  const toggle = useCallback((sc, id, isOpen) => setOpen((prev) => {
    const next = { ...prev, [sc]: isOpen ? null : id };
    try { localStorage.setItem(OPEN_KEY, JSON.stringify(next)); } catch { /* private mode */ }
    return next;
  }), []);
  const value = useMemo(() => ({ scope, open, first, toggle }), [scope, open, toggle]);
  return <Sections.Provider value={value}>{children}</Sections.Provider>;
}

export function Section({ id, title, actions, children, className }) {
  const ctx = useContext(Sections), floating = useContext(PanelMode);
  const contentId = useId();
  const key = id ?? title;
  let open = true, toggle = null;
  if (ctx) {
    const { scope, first } = ctx;
    if (first.current[scope] === undefined) first.current[scope] = key;
    open = (scope in ctx.open && ctx.open[scope] !== undefined ? ctx.open[scope] : first.current[scope]) === key;
    toggle = () => ctx.toggle(scope, key, open);
  }
  return (
    <section data-motion-content-group="" className={cn('flex flex-col', open ? 'min-h-0' : 'shrink-0',
      floating ? floatingCard : 'border-b last:border-b-0', className)}>
      <div className="flex shrink-0 items-center gap-1 px-2">
        {toggle ? (
          <button type="button" className="flex min-h-12 flex-1 items-center justify-between gap-2 rounded-md px-2 text-left text-sm font-semibold outline-none focus-visible:ring-1 focus-visible:ring-ring"
                  aria-expanded={open} aria-controls={contentId} onClick={toggle}>
            {title}
            <ChevronDown aria-hidden="true" className={cn('h-4 w-4 shrink-0 text-muted-foreground', !open && '-rotate-90')} />
          </button>
        ) : (
          <h3 className="flex min-h-12 flex-1 items-center px-2 text-sm font-semibold">{title}</h3>
        )}
        {actions}
      </div>
      {open && (
        <div id={contentId} className="min-h-0 overflow-y-auto overscroll-contain">
          <div className="grid gap-2 px-4 pb-4">{children}</div>
        </div>
      )}
    </section>
  );
}

export function Hint({ text, children }) {
  if (!text) return children;
  return (
    <Tooltip>
      <TooltipTrigger asChild>{children}</TooltipTrigger>
      <TooltipContent>{text}</TooltipContent>
    </Tooltip>
  );
}

// label + value + slider; `changed` marks a value that differs from the saved one
export function SliderRow({ label, value, min, max, step = 0.01, format = (v) => v, onChange, onCommit, changed, disabled, dim }) {
  const id = useId();
  return (
    <div className={cn('grid gap-0', dim && 'opacity-50')}>
      <div className="flex min-h-6 items-center justify-between gap-2">
        <Label id={`${id}-l`} className={cn('text-xs font-normal', changed && 'font-semibold')}>
          {label}{changed ? ' •' : ''}
        </Label>
        <output className="font-mono text-[11px] text-muted-foreground">{format(value)}</output>
      </div>
      <Slider aria-labelledby={`${id}-l`} value={[value]} min={min} max={max} step={step} disabled={disabled}
              onValueChange={(v) => onChange(v[0])} onValueCommit={() => onCommit?.()} />
    </div>
  );
}

// label + slider + number field (case editor rows); committing records one undo step
export function NumberRow({ label, value, min, max, step, onChange, onCommit }) {
  const id = useId();
  const [text, setText] = useState(String(+(+value).toFixed(2)));
  const [focus, setFocus] = useState(false);
  useEffect(() => { if (!focus) setText(String(+(+value).toFixed(2))); }, [value, focus]);
  return (
    <div className="grid grid-cols-[minmax(5.5rem,1fr)_minmax(4rem,1.4fr)_4.75rem] items-center gap-2">
      <Label htmlFor={id} className="text-xs font-normal">{label}</Label>
      <Slider aria-hidden="true" tabIndex={-1} value={[+value]} min={min} max={max} step={step}
              onValueChange={(v) => onChange(v[0])} onValueCommit={() => onCommit?.()} />
      <Input id={id} type="number" inputMode="decimal" min={min} max={max} step={step} value={text}
             className="px-2 text-right font-mono text-xs"
             onFocus={() => setFocus(true)}
             onBlur={() => { setFocus(false); onCommit?.(); }}
             onChange={(e) => { setText(e.target.value); const v = parseFloat(e.target.value); if (Number.isFinite(v)) onChange(v); }}
             onKeyDown={(e) => { if (e.key === 'Enter') e.currentTarget.blur(); }} />
    </div>
  );
}

export function SwitchRow({ label, checked, onChange, disabled }) {
  const id = useId();
  return (
    <div className="flex min-h-11 items-center gap-3">
      <Switch id={id} checked={checked} disabled={disabled} onCheckedChange={onChange} />
      <Label htmlFor={id} className="cursor-pointer text-xs font-normal leading-snug">{label}</Label>
    </div>
  );
}

export function SelectRow({ label, value, options, onChange, className }) {
  const id = useId();
  return (
    <div className={cn('grid gap-1.5', className)}>
      {label && <Label htmlFor={id} className="text-xs font-normal text-muted-foreground">{label}</Label>}
      <Select value={value} onValueChange={onChange}>
        <SelectTrigger id={id} aria-label={label}><SelectValue /></SelectTrigger>
        <SelectContent>
          {options.map(([v, text]) => <SelectItem key={v} value={v}>{text}</SelectItem>)}
        </SelectContent>
      </Select>
    </div>
  );
}

export function Note({ children, className }) {
  return <p className={cn('text-[11px] leading-relaxed text-muted-foreground', className)}>{children}</p>;
}
