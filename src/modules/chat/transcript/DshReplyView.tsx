import { createContext, useContext, useMemo, useState } from 'react';
import type { ReactNode } from 'react';
import JSON5 from 'json5';
import ReactMarkdown from 'react-markdown';
import { useTranslation } from 'react-i18next';

import { evaluateFormula } from '#dsh-formula';

import { IntelligentReplyDraftContext } from '@/modules/chat/context/IntelligentReplyDraftContext';
import { IntelligentReplyView } from '@/modules/chat/transcript/IntelligentReplyView';

type Data = Record<string, unknown>;
type Node = { type: string; data: Data; children: Node[]; sections: { label: string; children: Node[] }[] };

const MODEL_TYPES = new Set(['stack', 'row', 'text', 'metric', 'chart', 'compare', 'steps', 'callout', 'options', 'confirm']);
const INPUT_TYPES = new Set(['textField', 'number', 'stepper', 'toggle', 'slider', 'select', 'segmented', 'chips', 'date', 'time', 'rating']);
const DISPLAY_TYPES = new Set([
  ...MODEL_TYPES, ...INPUT_TYPES, 'form', 'card', 'grid', 'col', 'hero', 'stat', 'badge', 'tag', 'avatar', 'progress', 'list', 'table',
  'keyValue', 'keyvalue', 'timeline', 'code', 'codeBlock', 'diff', 'json', 'copy', 'link', 'breadcrumb',
  'divider', 'spacer', 'tabs', 'accordion', 'collapsible', 'carousel', 'image', 'image-group',
  'audio', 'video', 'echart', 'plot', 'mermaid', 'diagram', 'svg', 'blocks', 'scene3d', 'file-tree', 'map',
  'button', 'input', 'select', 'checkbox', 'radio', 'switch', 'slider', 'textarea', 'submit', 'quiz',
]);

function record(value: unknown): Data {
  return value && typeof value === 'object' && !Array.isArray(value) ? value as Data : {};
}

function list(value: unknown, limit = 16): unknown[] {
  return (Array.isArray(value) ? value : Array.isArray(record(value).item) ? record(value).item as unknown[] : []).slice(0, limit);
}

function text(value: unknown, limit = 200): string {
  return typeof value === 'string' || typeof value === 'boolean' || typeof value === 'number' && Number.isFinite(value)
    ? String(value).slice(0, limit) : '';
}

function number(value: unknown): number | undefined {
  const parsed = typeof value === 'string' && value.trim() ? Number(value) : value;
  return typeof parsed === 'number' && Number.isFinite(parsed) ? parsed : undefined;
}

function parse(source: string): Node | undefined {
  const size = new TextEncoder().encode(source).length;
  if (size > 65_536) return;
  let raw: unknown;
  try {
    try { raw = JSON.parse(source); }
    catch { raw = JSON5.parse(source); }
  } catch { return; }
  const pending: [unknown, number][] = [[raw, 0]];
  while (pending.length) {
    const [item, depth] = pending.pop()!;
    if (depth > 24) return;
    if (item && typeof item === 'object') {
      for (const value of Object.values(item)) pending.push([value, depth + 1]);
    }
  }
  const root = record(raw);
  const envelope = Array.isArray(raw) || (!root.type && Array.isArray(root.items));
  const isModel = !envelope && root.v !== 2 && MODEL_TYPES.has(text(root.type));
  if (isModel && size > 16_384) return;
  let remaining = isModel ? 40 : 120;
  function visit(value: unknown, depth: number): Node | undefined {
    if (depth > 6 || remaining-- <= 0) return;
    const data = typeof value === 'string' ? { type: 'text', text: value } : record(value);
    const type = text(data.type, 40);
    if (!type) return;
    const collect = (items: unknown) => list(items).flatMap(item => visit(item, depth + 1) ?? []);
    const grouped = ['tabs', 'accordion', 'carousel', 'timeline'].includes(type);
    const sections = grouped ? list(data.tabs ?? data.items, type === 'timeline' ? 24 : 8).map((item, index) => {
      const group = record(item);
      return {
        label: text(group.label ?? group.title) || String(index + 1),
        children: type === 'carousel' && group.type ? collect([item]) : collect(group.children ?? group.items ?? group.content),
      };
    }) : [];
    const children = collect(data.children ?? (['stack', 'row', 'col', 'grid', 'card'].includes(type) ? data.items : undefined));
    return { type, data, children, sections };
  }
  const tree = visit(envelope ? { type: 'stack', title: root.title, v: root.v, data: root.data, children: Array.isArray(raw) ? raw : root.items } : raw, 0);
  return tree && DISPLAY_TYPES.has(tree.type) ? tree : undefined;
}

type LocalCard = { data: Data; write: (path: string, value: unknown) => void };
const LocalCardContext = createContext<LocalCard | null>(null);
const FORBIDDEN_SEGMENTS = new Set(['constructor', 'prototype', '__proto__']);

function bindingParts(path: unknown, writable = false): string[] | undefined {
  if (typeof path !== 'string' || path.length > 256) return;
  const plain = writable ? path : path.replace(/\[(\d+)\]/g, '.$1');
  const segments = plain.split('.');
  if (segments.shift() !== 'data' || !segments.length || segments.length > 16 ||
    segments.some(part => FORBIDDEN_SEGMENTS.has(part) ||
      !(writable ? /^[a-zA-Z_][\w-]{0,63}$/ : /^(?:[a-zA-Z_][\w-]{0,63}|\d{1,8})$/).test(part))) return;
  return segments;
}

function readBinding(data: Data, path: unknown): unknown {
  return bindingParts(path)?.reduce<unknown>((current, key) =>
    current && typeof current === 'object' && Object.prototype.hasOwnProperty.call(current, key)
      ? (current as Data)[key] : undefined, data);
}

function writeBinding(data: Data, parts: string[], value: unknown): Data {
  const [key, ...rest] = parts;
  return { ...data, [key]: rest.length ? writeBinding(record(data[key]), rest, value) : value };
}

function resolveViewValue(value: unknown, data: Data): unknown {
  if (Array.isArray(value)) return value.map(item => resolveViewValue(item, data));
  if (!value || typeof value !== 'object') return value;
  const item = record(value);
  const keys = Object.keys(item);
  if (keys.length === 1 && typeof item.$ === 'string') return readBinding(data, item.$);
  if (keys.length === 1 && typeof item['='] === 'string') return evaluateFormula(item['='], data);
  return Object.fromEntries(Object.entries(item).map(([key, child]) => [key, resolveViewValue(child, data)]));
}

const BUTTON = 'min-h-11 max-w-full break-words rounded-full bg-muted px-3 text-left text-sm hover:bg-muted/70 aria-pressed:bg-primary aria-pressed:text-primary-foreground disabled:opacity-50';
const TONES: Record<string, string> = {
  good: 'border-emerald-500/60 bg-emerald-500/10',
  warn: 'border-amber-500/60 bg-amber-500/10',
  bad: 'border-destructive/60 bg-destructive/10',
  info: 'border-primary/40 bg-primary/10',
  muted: 'border-border bg-muted/40',
};

function tone(value: unknown): string {
  const aliases: Record<string, string> = { success: 'good', warning: 'warn', danger: 'bad', error: 'bad', accent: 'info' };
  const key = text(value);
  return Object.prototype.hasOwnProperty.call(TONES, key) ? TONES[key]
    : Object.prototype.hasOwnProperty.call(aliases, key) ? TONES[aliases[key]] : TONES.muted;
}

function CardInput({ type, data }: { type: string; data: Data }) {
  const card = useContext(LocalCardContext);
  const bind = text(data.bind, 256);
  const value = (card && readBinding(card.data, bind)) ?? data.value;
  const disabled = !card || !bindingParts(bind, true) || data.readOnly === true;
  const label = text(data.label);
  const set = (next: unknown) => { if (!disabled) card.write(bind, next); };
  const min = number(data.min) ?? (type === 'slider' ? 0 : -1e9);
  const max = number(data.max) ?? (type === 'slider' ? 100 : 1e9);
  const step = Math.max(number(data.step) ?? 1, 1e-9);
  const options = [...new Map(list(data.options, 24).map(option => {
    const item = record(option);
    const name = text(item.label ?? option);
    return [text(item.value ?? name), name] as const;
  }).filter(([key, name]) => key && name))];
  const control = 'min-h-11 min-w-0 rounded-lg border bg-background px-2 text-base';
  if (!label) return null;
  if (type === 'toggle') return <label className="flex min-h-11 items-center gap-2">
    <input type="checkbox" checked={value === true} disabled={disabled} onChange={event => set(event.target.checked)} />{label}
  </label>;
  if (type === 'segmented' || type === 'chips' || type === 'rating') {
    const choices = type === 'rating' ? Array.from({ length: Math.max(1, Math.min(10, Math.trunc(number(data.max) ?? 5))) },
      (_, i) => [String(i + 1), String(i + 1)]) : options;
    const multi = type === 'chips' && data.multi === true;
    const selected = multi ? list(value, 24).map(item => text(item)) : [text(value)];
    return <fieldset className="min-w-0"><legend className="break-words text-sm">{label}</legend>
      <div className="flex flex-wrap gap-1">{choices.map(([key, name]) => <button key={key} type="button" className={BUTTON}
        disabled={disabled} aria-pressed={selected.includes(key)} onClick={() => set(type === 'rating' ? Number(key)
          : multi ? selected.includes(key) ? selected.filter(item => item !== key) : [...selected, key] : key)}>{name}</button>)}</div>
    </fieldset>;
  }
  if (type === 'select') return <label className="grid gap-1 text-sm">{label}
    <select className={control} disabled={disabled} value={text(value)} onChange={event => set(event.target.value)}>
      <option value="">{text(data.placeholder) || '—'}</option>
      {options.map(([key, name]) => <option key={key} value={key}>{name}</option>)}
    </select>
  </label>;
  if (type === 'stepper') {
    const current = number(value) ?? Math.min(Math.max(0, min), max);
    return <fieldset className="min-w-0"><legend className="text-sm">{label}</legend>
      <div className="flex items-center gap-2">
        <button type="button" className={BUTTON} aria-label={`${label} −`} disabled={disabled || current <= min} onClick={() => set(Math.max(min, current - step))}>−</button>
        <output className="tabular-nums">{current}</output>
        <button type="button" className={BUTTON} aria-label={`${label} +`} disabled={disabled || current >= max} onClick={() => set(Math.min(max, current + step))}>+</button>
      </div>
    </fieldset>;
  }
  const isNumber = type === 'number' || type === 'slider';
  if (type === 'slider' && data.range === true) {
    const pair = list(value, 2);
    const low = number(pair[0]) ?? min;
    const high = number(pair[1]) ?? max;
    return <fieldset className="min-w-0"><legend className="text-sm">{label} · {low}–{high}</legend>
      {[low, high].map((current, index) => <input key={index} type="range" className="block min-h-11 w-full accent-primary"
        aria-label={`${label} ${index === 0 ? 'min' : 'max'}`} min={min} max={max} step={step} disabled={disabled}
        value={current} onChange={event => set(index === 0
          ? [Math.min(event.target.valueAsNumber, high), high] : [low, Math.max(event.target.valueAsNumber, low)])} />)}
    </fieldset>;
  }
  const maxLength = Math.max(1, Math.min(2000, Math.trunc(number(data.maxLength) ?? 256)));
  return <label className="grid gap-1 text-sm">{label}
    {type === 'textField' && data.multiline === true
      ? <textarea className={control} disabled={disabled} value={text(value, maxLength)} maxLength={maxLength}
        rows={Math.min(8, Math.max(1, number(data.maxLines) ?? 4))} placeholder={text(data.placeholder)}
        onChange={event => set(event.target.value)} />
      : <input className={type === 'slider' ? 'min-h-11 w-full accent-primary' : control}
        type={type === 'slider' ? 'range' : type === 'number' ? 'number' : type === 'date' || type === 'time' ? type : 'text'}
        disabled={disabled} required={data.required === true} value={type === 'slider' ? number(value) ?? min : text(value, maxLength)}
        min={isNumber ? min : text(data.minDate) || undefined} max={isNumber ? max : text(data.maxDate) || undefined}
        step={type === 'slider' ? step : type === 'number' ? 'any' : undefined} maxLength={maxLength} placeholder={text(data.placeholder)}
        onChange={event => set(isNumber ? number(event.target.value) ?? event.target.value : event.target.value)} />}
    {type === 'slider' && <output className="tabular-nums">{number(value) ?? min}</output>}
  </label>;
}

function CardForm({ node, title, children }: { node: Node; title: string; children: ReactNode }) {
  const { t } = useTranslation('chat');
  const card = useContext(LocalCardContext);
  const appendDraft = useContext(IntelligentReplyDraftContext);
  // Announce validation or the result of explicitly adding the form to the draft.
  const [result, setResult] = useState<string>();
  return <form className="grid gap-2" onSubmit={event => {
    event.preventDefault();
    if (!card || !appendDraft) return;
    const pending = [...node.children];
    const values: Data = Object.create(null);
    while (pending.length) {
      const field = pending.pop()!;
      const path = field.data.bind;
      if (INPUT_TYPES.has(field.type) && field.data.readOnly !== true && bindingParts(path, true)) {
        const value = readBinding(card.data, path) ?? field.data.value ?? null;
        const missing = value === null || typeof value === 'string' && !value.trim() || Array.isArray(value) && !value.length;
        const numeric = number(value);
        if ((field.data.required === true && missing) ||
          (numeric !== undefined && (numeric < (number(field.data.min) ?? -Infinity) || numeric > (number(field.data.max) ?? Infinity)))) {
          setResult(`${text(field.data.label)} · ${t('intelligentUi.calculationUnavailable', { defaultValue: 'Check input values.' })}`);
          return;
        }
        values[String(path)] = value;
      }
      pending.push(...field.children, ...field.sections.flatMap(section => section.children));
    }
    const message = ['[dsh-ui reply]', JSON.stringify({ title, values }, null, 2)].join('\n');
    const added = new TextEncoder().encode(message).length <= 4096 && appendDraft(message);
    setResult(added ? t('intelligentUi.added', { defaultValue: 'Added to draft. Review it before sending.' })
      : t('intelligentUi.unavailable', { defaultValue: 'The answers could not fit in the current draft.' }));
  }}>
    {children}
    <button className={`${BUTTON} justify-self-start`} type="submit" disabled={!card || !appendDraft}>
      {text(node.data.submitLabel) || t('intelligentUi.addToDraft', { defaultValue: 'Add to draft' })}
    </button>
    {result && <p role="status" className="m-0 text-sm text-muted-foreground">{result}</p>}
  </form>;
}

function InlineText({ value }: { value: unknown }) {
  return (
    <div className="min-w-0 break-words [&_p]:m-0">
      <ReactMarkdown skipHtml allowedElements={['p', 'strong', 'em', 'code', 'br', 'ul', 'ol', 'li', 'a', 'img', 'blockquote']}
        unwrapDisallowed components={{ a: ({ children }) => <>{children}</>, img: ({ alt }) => <>{alt}</> }}>
        {text(value, 2000)}
      </ReactMarkdown>
    </div>
  );
}

function Choice({ node, title }: { node: Node; title: string }) {
  const { t } = useTranslation('chat');
  const appendDraft = useContext(IntelligentReplyDraftContext);
  // Collect visible labels before writing the reply to the composer.
  const [selected, setSelected] = useState<string[]>([]);
  const [other, setOther] = useState('');
  const [added, setAdded] = useState<boolean>();
  const data = node.data;
  const multi = data.multi === true || data.multi === 'true';
  const free = data.freetext === true || typeof data.freetext === 'string' && Boolean(data.freetext.trim());
  const options = [...new Map(list(data.options, 8).map(option => {
    const label = text(record(option).label ?? option, 80);
    return [label, text(record(option).description)] as const;
  }).filter(([label]) => label))];
  const oneLine = (value: string) => value.replace(/\s+/g, ' ').trim();
  function send(lines: string[]) {
    setAdded(appendDraft?.([`[dsh-ui reply]${title ? ` ${oneLine(title)}` : ''}`, ...lines].join('\n')) ?? false);
  }
  const confirm = t('intelligentUi.confirm', { defaultValue: 'Confirm' });
  const cancel = t('intelligentUi.cancel', { defaultValue: 'Cancel' });
  return (
    <div className="grid gap-2">
      <div className="flex min-w-0 flex-wrap gap-2">
        {node.type === 'confirm' ? ([[text(data.confirmLabel, 12) || confirm, confirm], [text(data.cancelLabel, 12) || cancel, cancel]] as const)
          .map(([label, action], index) => <button key={index} type="button" disabled={!appendDraft} className={BUTTON}
            onClick={() => send([label === action ? action : `${action}：${oneLine(label)}`])}>{label}</button>)
          : options.map(([label, description]) => (
            <button key={label} type="button" className={BUTTON} disabled={!appendDraft}
              aria-pressed={multi || free ? selected.includes(label) : undefined}
              onClick={() => {
                if (!multi && !free) send([`${t('intelligentUi.choice', { defaultValue: 'Selected' })}：${oneLine(label)}`]);
                else setSelected(previous => previous.includes(label) ? previous.filter(item => item !== label) : multi ? [...previous, label] : [label]);
              }}>
              <span className="block">{label}</span>
              {description && <span className="block text-xs opacity-80">{description}</span>}
            </button>
          ))}
      </div>
      {node.type === 'options' && free && <input className="min-h-11 min-w-0 rounded-lg border bg-background px-3 text-base"
        aria-label={t('intelligentUi.other', { defaultValue: 'Other' })} placeholder={typeof data.freetext === 'string' && data.freetext !== 'true' ? text(data.freetext) : t('intelligentUi.other', { defaultValue: 'Other' })}
        value={other} maxLength={500} onChange={event => setOther(event.target.value)} />}
      {node.type === 'options' && (multi || free) && <button type="button" className={`${BUTTON} justify-self-start`}
        disabled={!appendDraft || !(selected.length || other.trim())}
        onClick={() => send([
          ...(selected.length ? [`${t('intelligentUi.choice', { defaultValue: 'Selected' })}：${selected.map(oneLine).join('、')}`] : []),
          ...(other.trim() ? [`${t('intelligentUi.other', { defaultValue: 'Other' })}：${oneLine(other)}`] : []),
        ])}>{t('intelligentUi.addToDraft', { defaultValue: 'Add to draft' })}</button>}
      {added !== undefined && <p role="status" className="m-0 text-sm text-muted-foreground">{added
        ? t('intelligentUi.added', { defaultValue: 'Added to draft. Review it before sending.' })
        : t('intelligentUi.unavailable', { defaultValue: 'The answers could not fit in the current draft.' })}</p>}
    </div>
  );
}

function ExistingPanel({ panel }: { panel: Data }) {
  return <IntelligentReplyView source={JSON.stringify({ version: 1, panels: [panel] })} fallback={null} />;
}

function ColumnChart({ points, unit }: { points: { label: string; value: number }[]; unit?: string }) {
  const scale = Math.max(...points.map(({ value }) => Math.abs(value))) || 1;
  const values = points.map(({ value }) => value / scale);
  const min = Math.min(0, ...values);
  const max = Math.max(0, ...values);
  const range = max - min || 1;
  const baseline = max / range * 100;
  return (
    <div className="min-w-0 overflow-x-auto">
      <ol className="m-0 flex min-w-full list-none gap-1 p-0">
        {points.map(({ label, value }, index) => (
          <li key={index} className="grid min-w-16 flex-1 grid-rows-[1fr_auto] gap-1 text-center text-xs">
            <div className="relative h-28" aria-hidden="true">
              <span className="absolute left-0 right-0 border-t border-border" style={{ top: `${baseline}%` }} />
              <span className="absolute inset-x-1/4 rounded-sm bg-primary/75" style={{
                top: `${(max - Math.max(values[index], 0)) / range * 100}%`,
                height: `${Math.abs(values[index]) / range * 100}%`,
              }} />
            </div>
            <div className="break-words"><span className="block font-medium tabular-nums">{value}{unit && ` ${unit}`}</span>{label}</div>
          </li>
        ))}
      </ol>
    </div>
  );
}

function Chart({ data }: { data: Data }) {
  const { t } = useTranslation('chat');
  const categories = list(data.categories, 60).map(value => text(value));
  const series = list(data.series, 6).map(record);
  if (!series.length) series.push({ data: data.data });
  const unit = text(data.unit) || undefined;
  const kind = text(data.kind || 'bar');
  return (
    <figure className="m-0 min-w-0">
      {(kind === 'donut' ? series.slice(0, 1) : series).map((item, index) => {
        const points = list(item.data ?? item.values, 60).flatMap((raw, x) => {
          const point = record(raw);
          const label = text(point.label) || categories[x] || String(x + 1);
          const value = number(point.value ?? raw);
          return value === undefined ? [] : [{ x, label, value }];
        });
        if (kind === 'bar' && data.horizontal !== true && points.length) {
          return <div key={index} className="my-2 grid min-w-0 gap-1 rounded-lg bg-muted/40 p-2">
            {Boolean(item.name ?? item.label) && <strong className="text-sm">{text(item.name ?? item.label)}</strong>}
            <ColumnChart points={points} unit={unit} />
          </div>;
        }
        const type = kind === 'line' && points.length > 1 ? 'trend' : kind === 'donut' ? 'pie' : 'bar';
        const usable = type === 'pie' ? points.filter(point => point.value >= 0) : points;
        return usable.length && (type !== 'pie' || usable.some(point => point.value > 0)) ? <ExistingPanel key={index} panel={{ type, unit, donut: type === 'pie', items: usable, title: text(item.name ?? item.label) || undefined }} />
          : <p key={index} className="text-sm text-muted-foreground">{t('intelligentUi.noData', { defaultValue: 'No data' })}</p>;
      })}
      {Boolean(data.caption) && <figcaption className="text-xs text-muted-foreground">{text(data.caption)}</figcaption>}
    </figure>
  );
}

function SectionSwitcher({ node, render }: { node: Node; render: (nodes: Node[]) => ReactNode }) {
  const { t } = useTranslation('chat');
  // Keep visual navigation local to this card.
  const [page, setPage] = useState(0);
  const index = Math.min(page, node.sections.length - 1);
  if (index < 0) return null;
  if (node.type === 'accordion') return node.sections.map(({ label, children }, i) => (
    <details key={i} open={node.data.expanded === true && i === 0}>
      <summary className="min-h-11 cursor-pointer py-2 font-medium">{label}</summary>{render(children)}
    </details>
  ));
  return <div className="grid gap-2">
    {node.type === 'tabs' ? <div className="flex flex-wrap gap-1">
      {node.sections.map(({ label }, i) => <button key={i} type="button" className={BUTTON} aria-pressed={i === index} onClick={() => setPage(i)}>{label}</button>)}
    </div> : <div className="flex flex-wrap items-center justify-between gap-2">
      <button type="button" className={BUTTON} disabled={!index} onClick={() => setPage(index - 1)}>{t('intelligentUi.previous', { defaultValue: 'Previous' })}</button>
      <span aria-live="polite">{node.sections[index].label} · {index + 1}/{node.sections.length}</span>
      <button type="button" className={BUTTON} disabled={index === node.sections.length - 1} onClick={() => setPage(index + 1)}>{t('intelligentUi.next', { defaultValue: 'Next' })}</button>
    </div>}
    {render(node.sections[index].children)}
  </div>;
}

function safeImage(value: unknown): string | undefined {
  return typeof value === 'string' && value.length <= 65_536 &&
    /^data:image\/(?:png|jpeg|webp|gif);base64,[A-Za-z0-9+/]+={0,2}$/.test(value) ? value : undefined;
}

function CardNode({ node, title }: { node: Node; title: string }) {
  const { t } = useTranslation('chat');
  const localCard = useContext(LocalCardContext);
  const { type } = node;
  // Layout is parsed as a bounded static tree; editable state only resolves node properties.
  const data = localCard ? Object.fromEntries(Object.entries(node.data).map(([key, value]) => [
    key, ['type', 'bind', 'children', 'tabs', 'data'].includes(key) ? value : resolveViewValue(value, localCard.data),
  ])) : node.data;
  const render = (nodes: Node[]) => nodes.map((child, index) => <CardNode key={index} node={child} title={title} />);
  const caption = text(data.caption ?? data.subtitle ?? data.delta);
  const captionNode = caption && <p className="m-0 break-words text-xs text-muted-foreground">{caption}</p>;
  const unavailable = <p className="m-0 text-sm text-muted-foreground">
    {t('intelligentUi.dshUnsupported', { defaultValue: 'This component requires its original host.' })} <code>{type}</code>
  </p>;
  if (INPUT_TYPES.has(type)) return localCard ? <CardInput type={type} data={data} /> : unavailable;
  switch (type) {
    case 'form': return localCard ? <CardForm node={node} title={title}>{render(node.children)}</CardForm> : unavailable;
    case 'stack': case 'col': return <div className="grid min-w-0 gap-2">{render(node.children)}</div>;
    case 'row': case 'grid': return <div className="grid min-w-0 grid-cols-[repeat(auto-fit,minmax(min(100%,9rem),1fr))] gap-2">{render(node.children)}</div>;
    case 'card': return <section className="grid min-w-0 gap-2 rounded-lg bg-muted/45 p-3">
      {Boolean(data.eyebrow) && <small className="break-words text-muted-foreground">{text(data.eyebrow)}</small>}
      {Boolean(data.title) && <strong className="break-words">{text(data.title)}</strong>}{render(node.children)}
    </section>;
    case 'text': return <InlineText value={data.text ?? data.content} />;
    case 'callout': return <div className={`grid gap-1 border-l-2 px-3 py-2 ${tone(data.tone || 'info')}`}>
      {Boolean(data.title) && <strong>{text(data.title)}</strong>}<InlineText value={data.text ?? data.content} />
    </div>;
    case 'hero': case 'stat': case 'metric': return <div className={`min-w-0 break-words rounded-lg border-l-2 px-3 py-2 ${tone(data.tone)}`}>
      <div className="text-sm text-muted-foreground">{text(data.label ?? data.title)}</div>
      <strong className="text-[1.0625em] tabular-nums">{text(data.value) || '—'}</strong>{captionNode}
    </div>;
    case 'chart': return <Chart data={data} />;
    case 'mermaid': {
      const code = text(data.code, 4000);
      return code ? <ExistingPanel panel={{ type: 'mermaid', code, title: text(data.title) || undefined }} /> : unavailable;
    }
    case 'progress': {
      const max = number(data.max) ?? 100;
      const value = Math.min(Math.max(0, number(data.value) ?? 0), max > 0 ? max : 100);
      const label = text(data.label) || t('intelligentUi.progress', { defaultValue: 'Progress' });
      return <label className="grid gap-1"><span>{label} · {text(data.caption ?? data.valueLabel) || `${Math.round(value / (max > 0 ? max : 100) * 100)}%`}</span>
        <progress className="w-full accent-primary" max={max > 0 ? max : 100} value={value} /></label>;
    }
    case 'compare': return <div className="grid grid-cols-[repeat(auto-fit,minmax(min(100%,9rem),1fr))] gap-2">{list(data.items, 4).map((item, i) => {
      const entry = record(item);
      return <section key={i} className="min-w-0 rounded-lg bg-muted/45 p-3">
        <strong className="break-words">{text(entry.title)}</strong> {text(entry.badge)}
        <dl className="my-1 grid gap-1">{list(Array.isArray(entry.rows) ? entry.rows : Object.entries(record(entry.rows)), 8).map((row, j) => {
          const [label, value] = list(row);
          return <div key={j} className="grid min-w-0 grid-cols-2 gap-2 text-sm"><dt className="break-words">{text(label)}</dt><dd className="m-0 break-words text-right tabular-nums">{text(value)}</dd></div>;
        })}</dl>
      </section>;
    })}</div>;
    case 'steps': case 'timeline': return <ol className="m-0 grid list-decimal gap-2 pl-5">
      {list(data.steps ?? data.items, type === 'steps' ? 12 : 24).map((item, index) => {
        const step = record(item);
        const status = text(step.status) || (number(data.current) === undefined ? '' : index < number(data.current)! ? 'done' : index === number(data.current) ? 'current' : 'todo');
        const statusText = status === 'done' ? t('toolStatus.completed', { defaultValue: 'Completed' })
          : status === 'current' ? t('toolStatus.running', { defaultValue: 'In progress' })
            : status === 'failed' ? t('toolStatus.error', { defaultValue: 'Failed' })
              : status === 'todo' ? t('intelligentUi.todo', { defaultValue: 'To do' }) : '';
        return <li key={index} aria-current={status === 'current' ? 'step' : undefined} className="min-w-0 break-words pl-1">
          <strong className="text-sm">{[text(step.time), text(step.label ?? step.title ?? item)].filter(Boolean).join(' · ')}</strong>
          {statusText && <small className="ml-2 text-muted-foreground">{statusText}</small>}
          {Boolean(step.detail ?? step.desc) && <p className="m-0 text-sm text-muted-foreground">{text(step.detail ?? step.desc, 2000)}</p>}
          {node.sections[index] && render(node.sections[index].children)}
        </li>;
      })}
    </ol>;
    case 'list': return <ul className="m-0 grid list-none gap-1 rounded-lg bg-muted/40 p-2">{list(data.items, 32).map((item, i) => {
      const entry = record(item);
      return <li key={i} className="flex min-w-0 items-start justify-between gap-2 px-1 py-1">
        <div className="min-w-0 break-words text-sm">
          <span>{text(entry.title ?? entry.label ?? entry.name ?? item)}</span>
          {Boolean(entry.subtitle ?? entry.desc ?? entry.description) && <small className="block text-muted-foreground">{text(entry.subtitle ?? entry.desc ?? entry.description)}</small>}
        </div>
        <span className="break-words text-right text-sm tabular-nums text-muted-foreground">{text(entry.trailing)}</span>
      </li>;
    })}</ul>;
    case 'keyvalue': case 'keyValue': {
      const items = data.pairs ?? data.items;
      return <dl className="m-0 grid gap-1">{list(Array.isArray(items) ? items : Object.entries(record(items)), 32).map((item, i) => {
        const [key, value] = Array.isArray(item) ? item : [record(item).key ?? record(item).label, record(item).value];
        return <div key={i} className="grid grid-cols-2 gap-2 text-sm"><dt className="break-words">{text(key)}</dt><dd className="m-0 break-words text-right tabular-nums">{text(value)}</dd></div>;
      })}</dl>;
    }
    case 'table': {
      const columns = list(data.columns, 12).map(cell => text(record(cell).label ?? cell) || '—');
      const types = list(data.types, 12);
      const rows = list(data.rows, 50).filter(Array.isArray)
        .map((row, index) => columns.map((_, column) => types[column] === 'index' ? index + 1 : typeof row[column] === 'number' ? row[column] : text(row[column], 4000)));
      return columns.length && rows.length ? <ExistingPanel panel={{ type: 'table', columns, rows }} /> : unavailable;
    }
    case 'options': case 'confirm': return <Choice node={node} title={title} />;
    case 'tabs': case 'accordion': case 'carousel': return <SectionSwitcher node={node} render={render} />;
    case 'collapsible': return <details open={data.expanded === true}><summary className="min-h-11 cursor-pointer py-2">{text(data.label) || t('intelligentUi.details', { defaultValue: 'Details' })}</summary>{render(node.children)}</details>;
    case 'badge': case 'tag': return <span className={`w-fit max-w-full break-words rounded-full px-2 py-1 text-xs ${tone(data.tone)}`}>{text(data.text ?? data.label)}</span>;
    case 'divider': return <hr className="my-1 border-border" />;
    case 'spacer': return <div aria-hidden className={data.size === 'S' ? 'h-2' : data.size === 'L' ? 'h-6' : 'h-4'} />;
    case 'code': case 'codeBlock': case 'json': case 'diff': case 'copy': {
      const code = type === 'json' ? JSON.stringify(data.value, null, 2) : text(data.code ?? data.text ?? data.diff, 8000);
      return <pre className="m-0 max-h-60 overflow-auto rounded-lg bg-muted/50 p-2 text-xs"><code>{code?.slice(0, 8000)}</code></pre>;
    }
    case 'link': return <span className="break-words text-sm text-muted-foreground">{text(data.label ?? data.href)}</span>;
    case 'breadcrumb': return <span className="break-words text-sm text-muted-foreground">{list(data.items).map(item => text(item)).filter(Boolean).join(' › ')}</span>;
    case 'image': case 'image-group': case 'avatar': {
      const entries = type === 'image-group' ? list(data.images ?? data.items, 8).map(record) : [data];
      return <div className="flex min-w-0 flex-wrap gap-2">{entries.map((item, i) => {
        const src = safeImage(item.src ?? item.url);
        return src ? <figure key={i} className="m-0 min-w-0">
          <img loading="lazy" src={src} alt={text(item.alt ?? item.name)} className={type === 'avatar' ? 'size-12 rounded-full object-cover' : 'max-h-64 max-w-full rounded-lg object-contain'} />
          {Boolean(item.caption) && <figcaption className="text-xs text-muted-foreground">{text(item.caption)}</figcaption>}
        </figure> : <span key={i} className="text-sm text-muted-foreground">{text(item.alt ?? item.name) || t('intelligentUi.imageUnavailable', { defaultValue: 'Image unavailable' })}</span>;
      })}</div>;
    }
    default: return unavailable;
  }
}

/** Used by the chat Markdown renderer for DSH Go model cards and GenUI display blocks. */
export function DshReplyView({ source, fallback, streaming }: { source: string; fallback: ReactNode; streaming: boolean }) {
  const tree = useMemo(() => streaming ? undefined : parse(source), [source, streaming]);
  if (streaming) return <div data-dsh-skeleton="1" role="status" aria-busy="true"
    className="not-prose my-3 grid gap-2 rounded-xl border bg-muted/35 p-3 motion-safe:animate-pulse">
    <span className="sr-only">Preparing interface</span>
    <span aria-hidden className="h-3 w-1/3 rounded bg-muted" />
    <span aria-hidden className="h-8 w-full rounded bg-muted" />
  </div>;
  if (!tree) return fallback;
  const title = text(tree.data.title, 80);
  const heading = ['stack', 'row', 'col', 'grid', 'options', 'confirm', 'compare', 'chart', 'table', 'steps'].includes(tree.type) ? title : '';
  return <div data-dsh-ui="1" className="not-prose my-3 grid min-w-0 gap-2 rounded-xl border border-border bg-card p-3 font-sans">
    {heading && <h3 className="m-0 break-words text-[1.0625em] font-semibold">{heading}</h3>}
    {tree.data.v === 2 ? <LocalCardView key={source} tree={tree} title={title} /> : <CardNode node={tree} title={title} />}
  </div>;
}

function LocalCardView({ tree, title }: { tree: Node; title: string }) {
  // Keep edits inside this card, with the supplied data as the initial snapshot.
  const [data, setData] = useState(() => record(tree.data.data));
  return <LocalCardContext.Provider value={{
    data,
    write: (path, value) => {
      const parts = bindingParts(path, true);
      if (parts) setData(previous => writeBinding(previous, parts, value));
    },
  }}>
    <CardNode node={tree} title={title} />
  </LocalCardContext.Provider>;
}
