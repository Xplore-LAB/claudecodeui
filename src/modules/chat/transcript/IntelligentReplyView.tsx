import { useContext, useMemo, useState } from 'react';
import type { FormEvent } from 'react';
import { ArrowUpRight, Copy, Download, Search } from 'lucide-react';
import { useTranslation } from 'react-i18next';

import { IntelligentReplyDraftContext } from '@/modules/chat/context/IntelligentReplyDraftContext';
import { buildVisioDrawing } from '@/modules/chat/transcript/visioExport';
import { MermaidDiagram } from '@/modules/code-editor';
import { copyTextToClipboard, downloadGeneratedFile } from '@/shared/utils';

type FormField = { name: string; label: string; required?: boolean } & (
  | { type: 'text' | 'textarea' | 'number' }
  | { type: 'select'; options: string[] }
);

type NumericItem = { label: string; value: number };
type LabelValue = { label: string; value: string | number };
type CalculatorInput = {
  id: string; label: string; value: number; min: number; max: number; step?: number; unit?: string;
};
type CalculatorOutput = { label: string; formula: (number | string)[]; unit?: string };
type DraftAction = { label: string; prompt: string };

type Panel =
  | { type: 'metrics'; title?: string; items: LabelValue[] }
  | { type: 'trend'; title?: string; items: { x: number; label: string; value: number }[]; unit?: string }
  | { type: 'bar'; title?: string; items: NumericItem[]; unit?: string }
  | { type: 'pie'; title?: string; items: NumericItem[]; unit?: string; donut?: boolean }
  | { type: 'table'; title?: string; columns: string[]; rows: (string | number)[][] }
  | { type: 'details'; title: string; text: string }
  | { type: 'mermaid'; title?: string; code: string }
  | { type: 'visio'; title?: string; nodes: { id: string; label: string }[]; edges: { from: string; to: string }[] }
  | { type: 'form'; title: string; fields: FormField[] }
  | { type: 'calculator'; title: string; inputs: CalculatorInput[]; outputs: CalculatorOutput[] }
  | { type: 'actions'; title?: string; items: DraftAction[] };

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

function isText(value: unknown): value is string {
  return typeof value === 'string' && value.trim().length > 0 && value.length <= 4000;
}

function isNumber(value: unknown): value is number {
  return typeof value === 'number' && Number.isFinite(value);
}

function isCell(value: unknown): value is string | number {
  return (typeof value === 'string' && value.length <= 4000) || isNumber(value);
}

function isList<T>(value: unknown, max: number, check: (item: unknown) => item is T): value is T[] {
  return Array.isArray(value) && value.length > 0 && value.length <= max && value.every(check);
}

function isFormField(value: unknown): value is FormField {
  if (!isRecord(value) || typeof value.name !== 'string' || !/^[a-zA-Z][a-zA-Z0-9_-]{0,39}$/.test(value.name)
      || !isText(value.label) || (value.required !== undefined && typeof value.required !== 'boolean')) return false;
  if (value.type === 'select') {
    return isList(value.options, 20, isText) && new Set(value.options).size === value.options.length;
  }
  return value.type === 'text' || value.type === 'textarea' || value.type === 'number';
}

const CALCULATOR_OPERATORS = new Map<string, (a: number, b: number) => number>([
  ['+', (a, b) => a + b],
  ['-', (a, b) => a - b],
  ['*', (a, b) => a * b],
  ['/', (a, b) => a / b],
  ['^', (a, b) => a ** b],
]);

function isCalculatorInput(value: unknown): value is CalculatorInput {
  return isRecord(value) && typeof value.id === 'string' && /^[a-z][a-z0-9_]{0,31}$/.test(value.id)
    && isText(value.label) && (value.unit === undefined || isText(value.unit))
    && isNumber(value.min) && isNumber(value.max) && value.max > value.min
    && Number.isFinite(value.max - value.min)
    && isNumber(value.value) && value.value >= value.min && value.value <= value.max
    && (value.step === undefined || (isNumber(value.step) && value.step > 0 && value.step <= value.max - value.min));
}

// Reverse Polish notation keeps validation and evaluation bounded and avoids running model-supplied code.
function isFormula(value: unknown, inputs: Set<string>): value is CalculatorOutput['formula'] {
  if (!Array.isArray(value) || value.length > 32) return false;
  let depth = 0;
  for (const token of value) {
    if (isNumber(token) || (typeof token === 'string' && inputs.has(token))) {
      depth += 1;
    } else if (typeof token === 'string' && CALCULATOR_OPERATORS.has(token) && depth >= 2) {
      depth -= 1;
    } else {
      return false;
    }
  }
  return depth === 1;
}

function evaluateFormula(formula: CalculatorOutput['formula'], inputs: Map<string, number | undefined>): number | undefined {
  const stack: number[] = [];
  for (const token of formula) {
    const operator = typeof token === 'string' ? CALCULATOR_OPERATORS.get(token) : undefined;
    const value = operator
      ? (() => {
          const right = stack.pop()!;
          return operator(stack.pop()!, right);
        })()
      : typeof token === 'number' ? token : inputs.get(token);
    if (value === undefined || !Number.isFinite(value)) return undefined;
    stack.push(value);
  }
  return stack[0];
}

function isPanel(value: unknown): value is Panel {
  if (!isRecord(value) || (value.title !== undefined && !isText(value.title))) return false;
  switch (value.type) {
    case 'calculator': {
      if (!isText(value.title) || !isList(value.inputs, 8, isCalculatorInput)) return false;
      const ids = new Set(value.inputs.map(input => input.id));
      return ids.size === value.inputs.length && isList(value.outputs, 8, (item): item is CalculatorOutput =>
        isRecord(item) && isText(item.label) && (item.unit === undefined || isText(item.unit))
        && isFormula(item.formula, ids));
    }
    case 'actions':
      return isList(value.items, 6, (item): item is DraftAction =>
        isRecord(item) && isText(item.label) && isText(item.prompt) && item.prompt.length <= 1000);
    case 'metrics':
      return isList(value.items, 12, (item): item is LabelValue =>
        isRecord(item) && isText(item.label) && isCell(item.value));
    case 'trend': {
      const items = value.items;
      return (value.unit === undefined || isText(value.unit))
        && isList(items, 60, (item): item is { x: number; label: string; value: number } =>
          isRecord(item) && isNumber(item.x) && isText(item.label) && isNumber(item.value))
        && items.length >= 2 && items.every((item, index) => index === 0 || item.x > items[index - 1].x);
    }
    case 'bar':
      return (value.unit === undefined || isText(value.unit)) && isList(value.items, 60,
        (item): item is { label: string; value: number } =>
          isRecord(item) && isText(item.label) && isNumber(item.value));
    case 'pie':
      return (value.unit === undefined || isText(value.unit)) && (value.donut === undefined || typeof value.donut === 'boolean')
        && isList(value.items, 60, (item): item is NumericItem => isRecord(item) && isText(item.label) && isNumber(item.value) && item.value >= 0)
        && value.items.some(({ value: amount }) => amount > 0);
    case 'table': {
      const { columns, rows } = value;
      return isList(columns, 12, isText) && isList(rows, 50, (row): row is (string | number)[] =>
        isList(row, 12, isCell) && row.length === columns.length);
    }
    case 'form':
      return isText(value.title) && isList(value.fields, 8, isFormField)
        && new Set(value.fields.map(({ name }) => name)).size === value.fields.length;
    case 'mermaid':
      return isText(value.code);
    case 'visio': {
      if (!isList(value.nodes, 20, (node): node is { id: string; label: string } =>
        isRecord(node) && typeof node.id === 'string' && /^[a-zA-Z0-9_-]{1,40}$/.test(node.id)
        && isText(node.label) && node.label.length <= 120)) return false;
      const ids = new Set(value.nodes.map(({ id }) => id));
      return ids.size === value.nodes.length && Array.isArray(value.edges) && value.edges.length <= 40
        && value.edges.every(edge => isRecord(edge) && typeof edge.from === 'string' && typeof edge.to === 'string'
          && edge.from !== edge.to && ids.has(edge.from) && ids.has(edge.to));
    }
    case 'details':
      return isText(value.title) && isText(value.text);
    default:
      return false;
  }
}

function parsePanels(source: string): Panel[] | null {
  if (source.length > 50_000) return null;
  try {
    const value: unknown = JSON.parse(source);
    return isRecord(value) && value.version === 1 && isList(value.panels, 8, isPanel) ? value.panels : null;
  } catch {
    return null;
  }
}

/**
 * Reads a JSON prefix without inventing scalar values. Only the envelope, panel
 * and its data array may remain open. A half-written row or item is withheld.
 */
function parseStreamingPanels(source: string): Panel[] {
  if (source.length > 50_000) return [];
  const token = /\s*(?:"(?:[^"\\\u0000-\u001f]|\\(?:["\\/bfnrt]|u[0-9a-fA-F]{4}))*"|-?(?:0|[1-9]\d*)(?:\.\d+)?(?:[eE][+-]?\d+)?|true|false|null|[{}\[\],:])/y;
  let offset = 0;

  function peek(): string | undefined {
    token.lastIndex = offset;
    return token.exec(source)?.[0].trimStart();
  }

  function take(): string | undefined {
    const next = peek();
    if (next !== undefined) offset = token.lastIndex;
    return next;
  }

  function read(depth: number): { value: unknown; complete: boolean } {
    if (depth > 12) throw new Error('Panel nesting limit');
    const next = take();
    if (next === undefined) return { value: undefined, complete: false };
    if (next === '[' || next === '{') {
      const isArray = next === '[';
      const close = isArray ? ']' : '}';
      const entries: [string, unknown][] = [];
      const result = (complete: boolean) => ({
        value: isArray ? entries.map(([, value]) => value) : Object.fromEntries(entries),
        complete,
      });
      if (peek() === close) {
        take();
        return result(true);
      }
      while (true) {
        const key = isArray ? String(entries.length) : take();
        if (key === undefined || (!isArray && (!key.startsWith('"') || take() !== ':'))) return result(false);
        const child = read(depth + 1);
        if (child.complete || (depth < 3 && child.value !== undefined)) {
          entries.push([isArray ? key : JSON.parse(key), child.value]);
        }
        if (!child.complete) return result(false);
        const separator = take();
        if (separator === close) return result(true);
        if (separator !== ',') return result(false);
      }
    }
    // A number at the end of a chunk can still grow (e.g. 12 → 123).
    if (/^-?\d/.test(next) && !/^\s*[,}\]]/.test(source.slice(offset))) {
      return { value: undefined, complete: false };
    }
    return { value: JSON.parse(next), complete: true };
  }

  try {
    const { value } = read(0);
    if (!isRecord(value) || value.version !== 1 || !Array.isArray(value.panels)) return [];
    const panels: Panel[] = [];
    for (const candidate of value.panels.slice(0, 8)) {
      if (!isPanel(candidate)) break;
      // Inputs become interactive only once the protocol block is settled.
      if (candidate.type === 'form' || candidate.type === 'calculator' || candidate.type === 'actions' || candidate.type === 'mermaid' || candidate.type === 'visio') break;
      panels.push(candidate);
    }
    return panels;
  } catch {
    return [];
  }
}

function BarChart({ items, unit }: Extract<Panel, { type: 'bar' }>) {
  const { t } = useTranslation('chat');
  // Keep the chosen bar highlighted as additional values stream in.
  const [selectedIndex, setSelectedIndex] = useState<number | null>(null);
  const selected = selectedIndex === null ? undefined : items[selectedIndex];
  const values = items.map(({ value }) => value);
  const min = Math.min(0, ...values);
  const max = Math.max(0, ...values);
  // Normalize before subtracting so even extreme finite values have finite widths.
  const scale = Math.max(Math.abs(min), max) || 1;
  const range = max / scale - min / scale || 1;
  const toPercent = (value: number) => ((value / scale - min / scale) / range) * 100;
  const zero = toPercent(0);
  return (
    <div className="grid gap-2">
      {items.map(({ label, value }, index) => (
        <button key={index} type="button" aria-pressed={selectedIndex === index}
          onClick={() => setSelectedIndex(previous => previous === index ? null : index)}
          className="grid min-h-10 gap-1.5 rounded-md px-2 py-1 text-left hover:bg-muted/40 aria-pressed:bg-muted">
          <span className="flex flex-wrap justify-between gap-x-3 text-sm">
            <span className="min-w-0 break-words font-medium">{label}</span>
            <span className="tabular-nums">{value}{unit && ` ${unit}`}</span>
          </span>
          <span aria-hidden="true" className="relative h-2 rounded-full bg-muted">
            <span className="absolute inset-y-0 rounded-full bg-primary/80" style={{
              left: `${Math.min(zero, toPercent(value))}%`, width: `${Math.abs(toPercent(value) - zero)}%`,
            }} />
            {min < 0 && max > 0 && <span className="absolute inset-y-0 w-px bg-foreground/40" style={{ left: `${zero}%` }} />}
          </span>
        </button>
      ))}
      {selected && (
        <p role="status" className="rounded-md bg-muted/60 px-2 py-2 text-sm">
          {t('intelligentUi.barSelection', {
            defaultValue: '{{label}} · rank {{rank}} of {{total}}',
            label: selected.label, rank: values.filter(value => value > selected.value).length + 1, total: items.length,
          })}
        </p>
      )}
    </div>
  );
}

const PIE_COLORS = ['#2563eb', '#0f766e', '#b45309', '#9333ea', '#be185d', '#4d7c0f', '#c2410c', '#0369a1',
  '#a21caf', '#475569', '#9f1239', '#3f6212'];

function PieChart({ items, unit, donut }: Extract<Panel, { type: 'pie' }>) {
  const { i18n } = useTranslation('chat');
  // Index tracks the user-selected slice as streamed items are appended.
  const [selectedIndex, setSelectedIndex] = useState<number | null>(null);
  const scale = Math.max(...items.map(({ value }) => value));
  const total = items.reduce((sum, { value }) => sum + value / scale, 0);
  const percent = new Intl.NumberFormat(i18n?.language, { style: 'percent', maximumFractionDigits: 1 });
  const selected = selectedIndex === null ? undefined : items[selectedIndex];
  let start = 0;
  const slices = items.map(({ value, label }, index) => {
    const share = value / scale / total;
    const end = start + share;
    const point = (turn: number) => {
      const radians = (turn - 0.25) * Math.PI * 2;
      return `${100 + 92 * Math.cos(radians)} ${100 + 92 * Math.sin(radians)}`;
    };
    const path = `M 100 100 L ${point(start)} A 92 92 0 ${share > 0.5 ? 1 : 0} 1 ${point(end)} Z`;
    start = end;
    return { label, path, share, color: PIE_COLORS[index % PIE_COLORS.length] };
  });
  const toggle = (index: number) => setSelectedIndex(previous => previous === index ? null : index);

  return (
    <div className="grid min-w-0 items-center gap-4 sm:grid-cols-[minmax(0,12rem)_minmax(0,1fr)]">
      <svg viewBox="0 0 200 200" aria-hidden="true" className="mx-auto w-full max-w-48"
        style={donut ? { maskImage: 'radial-gradient(circle, transparent 30%, black 31%)' } : undefined}>
        {slices.map(({ share, path, color }, index) => {
          if (share === 0) return null;
          const props = {
            fill: color,
            opacity: selected && index !== selectedIndex ? 0.4 : 1,
            className: 'cursor-pointer transition-opacity',
            onClick: () => toggle(index),
          };
          return share === 1
            ? <circle key={index} cx="100" cy="100" r="92" {...props} />
            : <path key={index} d={path} {...props} />;
        })}
      </svg>
      <div className="grid min-w-0 gap-1">
        {slices.map(({ label, color, share }, index) => (
          <button key={index} type="button" aria-pressed={selectedIndex === index} onClick={() => toggle(index)}
            className="flex min-h-10 w-full items-center gap-2 rounded-md px-2 text-left text-sm hover:bg-muted aria-pressed:bg-muted">
            <span className="h-3 w-3 shrink-0 rounded-sm" style={{ backgroundColor: color }} />
            <span className="min-w-0 flex-1 break-words">{label}</span>
            <span className="shrink-0 tabular-nums">{percent.format(share)}</span>
          </button>
        ))}
        {selected && selectedIndex !== null && (
          <p role="status" className="break-words rounded-md bg-muted/60 px-2 py-2 text-sm font-medium">
            {selected.label} · {selected.value}{unit && ` ${unit}`} · {percent.format(slices[selectedIndex].share)}
          </p>
        )}
      </div>
    </div>
  );
}

const PANEL_CONTROL = 'min-h-11 min-w-0 rounded-lg border border-border bg-background px-3 text-base';
const PANEL_UTILITY = 'inline-flex min-h-11 min-w-11 items-center justify-center gap-1.5 rounded-lg px-2 text-sm text-muted-foreground transition-colors hover:bg-muted hover:text-foreground disabled:opacity-50';
const PANEL_LABEL = 'break-words text-sm font-medium text-muted-foreground';

function ReplyForm({ title, fields }: Extract<Panel, { type: 'form' }>) {
  const { t } = useTranslation('chat');
  const appendDraft = useContext(IntelligentReplyDraftContext);
  // A local result tells the user whether their input reached the composer.
  const [result, setResult] = useState<'added' | 'unavailable'>();
  const fieldClass = `${PANEL_CONTROL} w-full py-2`;

  function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    const data = new FormData(event.currentTarget);
    const answers = fields.flatMap(({ name, label }) => {
      const value = String(data.get(name) ?? '').trim();
      return value ? [{ field: name, label, value }] : [];
    });
    if (!answers.length) return;
    const response = JSON.stringify({ form: title, answers }, null, 2);
    setResult(appendDraft?.(response) ? 'added' : 'unavailable');
  }

  return (
    <form aria-label={title} className="grid gap-x-3 gap-y-2 sm:grid-cols-2" onSubmit={submit} onChange={() => setResult(undefined)}>
      {fields.map(({ name, label, type, required, ...field }) => (
        <label key={name} className={`grid min-w-0 gap-1 ${type === 'textarea' ? 'sm:col-span-2' : ''}`}>
          <span className={PANEL_LABEL}>{label}{required ? ' *' : ''}</span>
          {type === 'select' && 'options' in field ? (
            <select name={name} required={required} className={fieldClass} defaultValue="">
              <option value="">{t('intelligentUi.select', { defaultValue: 'Choose an option' })}</option>
              {field.options.map(option => <option key={option}>{option}</option>)}
            </select>
          ) : type === 'textarea' ? (
            <textarea name={name} required={required} className={fieldClass} maxLength={2000} rows={3} />
          ) : (
            <input name={name} required={required} className={fieldClass} type={type}
              maxLength={type === 'text' ? 1000 : undefined} step={type === 'number' ? 'any' : undefined} />
          )}
        </label>
      ))}
      <button type="submit" disabled={!appendDraft || result === 'added'}
        className="min-h-11 justify-self-start rounded-full bg-primary px-4 sm:col-span-2 text-sm font-medium text-primary-foreground disabled:opacity-50">
        {t('intelligentUi.addToDraft', { defaultValue: 'Add to draft' })}
      </button>
      {result && <p role="status" className="text-sm text-muted-foreground sm:col-span-2">
        {result === 'added'
          ? t('intelligentUi.added', { defaultValue: 'Added to draft. Review it before sending.' })
          : t('intelligentUi.unavailable', { defaultValue: 'The answers could not fit in the current draft.' })}
      </p>}
    </form>
  );
}

function MetricsCards({ items }: Extract<Panel, { type: 'metrics' }>) {
  const { t } = useTranslation('chat');
  // Announce whether the last explicit copy action succeeded.
  const [copyResult, setCopyResult] = useState<{ label: string; copied: boolean }>();

  return (
    <>
      <dl className="m-0 grid grid-cols-[repeat(auto-fit,minmax(min(100%,9rem),1fr))] gap-2">
        {items.map(({ label, value }, index) => (
          <div key={index} className="relative min-w-0 rounded-lg bg-background py-2 pl-3 pr-11">
            <dt className="break-words text-xs text-muted-foreground">{label}</dt>
            <dd className="m-0 mt-1 break-words text-[1.0625em] leading-snug font-semibold tabular-nums">{value}</dd>
            <dd className="m-0">
              <button type="button" className={`${PANEL_UTILITY} absolute right-0 top-0`}
                aria-label={t('intelligentUi.copyMetric', { defaultValue: 'Copy {{label}}', label })}
                onClick={async () => setCopyResult({ label, copied: await copyTextToClipboard(String(value)) })}>
                <Copy aria-hidden className="size-4" />
              </button>
            </dd>
          </div>
        ))}
      </dl>
      {copyResult && <p role="status" className="mt-2 text-sm text-muted-foreground">
        {copyResult.copied
          ? t('intelligentUi.copiedMetric', { defaultValue: 'Copied {{label}}', label: copyResult.label })
          : t('intelligentUi.copyFailed', { defaultValue: 'Could not copy the value' })}
      </p>}
    </>
  );
}

function exportCsv(rows: (string | number)[][], filename: string) {
  const csv = rows.map(row => row.map(value => {
    if (typeof value === 'number') return String(value);
    // Imported strings should remain text in spreadsheet applications.
    const text = /^[\s\uFEFF]*[=+@-]|^[\t\r\n]/.test(value) ? "'" + value : value;
    return '"' + text.replace(/"/g, '""') + '"';
  }).join(',')).join('\r\n');
  downloadGeneratedFile(new Blob(['\uFEFF', csv], { type: 'text/csv;charset=utf-8' }), filename);
}

function InteractiveTable({ title, columns, rows }: Extract<Panel, { type: 'table' }>) {
  const { t, i18n } = useTranslation('chat');
  // The filter and sort persist while the assistant appends rows.
  const [query, setQuery] = useState('');
  const [sort, setSort] = useState<{ column: number; direction: 'ascending' | 'descending' }>();
  const matches = useMemo(() => {
    const needle = query.trim().toLowerCase();
    const visible = rows.map((cells, index) => ({ cells, index }))
      .filter(({ cells }) => !needle || cells.some(cell => String(cell).toLowerCase().includes(needle)));
    if (!sort || sort.column >= columns.length) return visible;
    const collator = new Intl.Collator(i18n?.language, { numeric: true, sensitivity: 'base' });
    return visible.sort((left, right) => {
      const a = left.cells[sort.column];
      const b = right.cells[sort.column];
      const comparison = typeof a === 'number' && typeof b === 'number'
        ? Math.sign(a - b) : collator.compare(String(a), String(b));
      return sort.direction === 'ascending' ? comparison : -comparison;
    });
  }, [query, rows, sort, columns.length, i18n?.language]);

  return (
    <div className="grid min-w-0 gap-2">
      <div className="flex min-w-0 items-center gap-1">
      <div className="relative min-w-0 flex-1">
      <Search aria-hidden className="pointer-events-none absolute left-3 top-1/2 size-4 -translate-y-1/2 text-muted-foreground" />
      <input type="search" value={query} onChange={event => setQuery(event.target.value)}
        aria-label={t('intelligentUi.filterRows', { defaultValue: 'Filter rows' })}
        placeholder={t('intelligentUi.filterRows', { defaultValue: 'Filter rows' })}
        className={`${PANEL_CONTROL} w-full pl-9`} />
      </div>
        <button type="button" className={PANEL_UTILITY}
          aria-label={t('intelligentUi.exportCsv', { defaultValue: 'Export CSV' })} title={t('intelligentUi.exportCsv', { defaultValue: 'Export CSV' })}
          disabled={!matches.length} onClick={() => exportCsv([columns, ...matches.map(({ cells }) => cells)], 'table.csv')}>
          <Download aria-hidden className="size-4" />
        </button>
      </div>
      <div className="max-w-full overflow-x-auto rounded-lg bg-background">
        <table className="w-full border-collapse text-left text-sm" aria-label={title}>
          <thead className="bg-muted/60 text-muted-foreground"><tr>{columns.map((column, index) => {
            const direction = sort?.column === index ? sort.direction : undefined;
            return (
              <th key={index} scope="col" aria-sort={direction} className="min-w-24 font-medium">
                <button type="button" className="flex min-h-10 w-full items-center gap-2 break-words px-3 py-2 text-left hover:bg-muted"
                  onClick={() => setSort({ column: index, direction: direction === 'ascending' ? 'descending' : 'ascending' })}>
                  {column} <span aria-hidden="true">{direction === 'ascending' ? '↑' : direction === 'descending' ? '↓' : '↕'}</span>
                </button>
              </th>
            );
          })}</tr></thead>
          <tbody>{matches.map(({ cells, index: rowIndex }) => <tr key={rowIndex}>{cells.map((cell, index) => (
            <td key={index} className="max-w-72 break-words border-b border-border/60 px-3 py-2 align-top">{cell}</td>
          ))}</tr>)}</tbody>
        </table>
      </div>
      {matches.length === 0 && <p role="status" className="text-sm text-muted-foreground">
        {t('intelligentUi.noMatchingRows', { defaultValue: 'No matching rows' })}
      </p>}
    </div>
  );
}

function VisioDiagram({ nodes, edges }: Extract<Panel, { type: 'visio' }>) {
  const { t } = useTranslation('chat');
  // Prevent duplicate downloads and report failures during package generation.
  const [exportState, setExportState] = useState<'busy' | 'error'>();
  const code = useMemo(() => {
    const ids = new Map(nodes.map(({ id }, index) => [id, `n${index}`]));
    const nodeLines = nodes.map(({ id, label }) => {
      const safeLabel = label.replace(/[^\p{L}\p{N} ]/gu, char => `#${char.codePointAt(0)};`);
      return `${ids.get(id)}["${safeLabel}"]`;
    });
    return ['flowchart TD', ...nodeLines, ...edges.map(({ from, to }) => `${ids.get(from)} --> ${ids.get(to)}`)].join('\n');
  }, [nodes, edges]);

  async function saveVisio() {
    setExportState('busy');
    try {
      downloadGeneratedFile(await buildVisioDrawing(nodes, edges), 'diagram.vsdx');
      setExportState(undefined);
    } catch {
      setExportState('error');
    }
  }

  return (
    <>
      <MermaidDiagram code={code} exportable />
      <button type="button" className={PANEL_UTILITY}
        disabled={exportState === 'busy'} onClick={saveVisio}>
        <Download aria-hidden className="size-4 shrink-0" />
        {t('intelligentUi.exportVisio', { defaultValue: 'Export Visio (.vsdx)' })}
      </button>
      {exportState === 'error' && <p role="status" className="text-sm text-muted-foreground">
        {t('intelligentUi.exportFailed', { defaultValue: 'Export failed' })}
      </p>}
    </>
  );
}

function TrendChart({ title, items, unit }: Extract<Panel, { type: 'trend' }>) {
  const { t } = useTranslation('chat');
  // Keep the inspected point selected while the next points stream in.
  const [selectedIndex, setSelectedIndex] = useState<number>();
  const first = items[0];
  const last = items[items.length - 1];
  const values = items.map(point => point.value);
  const xScale = Math.max(Math.abs(first.x), Math.abs(last.x)) || 1;
  const yScale = Math.max(...values.map(Math.abs)) || 1;
  const min = Math.min(...values) / yScale;
  const max = Math.max(...values) / yScale;
  const points = items.map((point, index) => {
    const xRange = last.x / xScale - first.x / xScale;
    const x = xRange ? (point.x / xScale - first.x / xScale) / xRange : index / (items.length - 1);
    const y = (max - min) ? 1 - (point.value / yScale - min) / (max - min) : 0.5;
    return [4 + x * 292, 6 + y * 88];
  });
  const point = selectedIndex === undefined ? undefined : points[selectedIndex];
  return (
    <div className="grid min-w-0 gap-2">
      <div className="flex flex-wrap justify-between gap-2 text-xs text-muted-foreground">
        <span>{first.label}</span><span>{last.label}</span>
      </div>
      <svg viewBox="0 0 300 100" preserveAspectRatio="none" role="img" aria-label={title || t('intelligentUi.trend', { defaultValue: 'Trend' })}
        className="h-32 w-full overflow-visible text-primary">
        <path d="M4 94 H296" fill="none" stroke="currentColor" opacity=".25" vectorEffect="non-scaling-stroke" />
        <polyline points={points.map(pair => pair.join(',')).join(' ')} fill="none" stroke="currentColor"
          strokeWidth="2" vectorEffect="non-scaling-stroke" />
        {point && <line x1={point[0]} x2={point[0]} y1="6" y2="94" stroke="currentColor" strokeDasharray="3 3" />}
      </svg>
      <select aria-label={t('intelligentUi.inspectTrendPoint', { defaultValue: 'Inspect trend point' })}
        className={`${PANEL_CONTROL} w-full`}
        value={selectedIndex ?? ''} onChange={event => setSelectedIndex(event.target.value === '' ? undefined : Number(event.target.value))}>
        <option value="">{t('intelligentUi.inspectTrendPoint', { defaultValue: 'Inspect trend point' })}</option>
        {items.map(({ label, value }, index) => <option key={index} value={index}>{label} · {value}{unit && ` ${unit}`}</option>)}
      </select>
      <button type="button" className={`${PANEL_UTILITY} justify-self-start`}
        onClick={() => exportCsv([['x', 'label', 'value', 'unit'], ...items.map(({ x, label, value }) => [x, label, value, unit ?? ''])], 'trend.csv')}>
        <Download aria-hidden className="size-4 shrink-0" />
        {t('intelligentUi.exportCsv', { defaultValue: 'Export CSV' })}
      </button>
    </div>
  );
}

function DraftActions({ items, compact = false }: { items: DraftAction[]; compact?: boolean }) {
  const { t } = useTranslation('chat');
  const appendDraft = useContext(IntelligentReplyDraftContext);
  // Announce the outcome of the user's last explicit action.
  const [draftState, setDraftState] = useState<'added' | 'unavailable'>();
  return (
    <>
      <div className={compact ? "flex flex-wrap gap-x-2 gap-y-1" : "flex flex-wrap gap-2"}>
        {items.map(({ label, prompt }, index) => (
          <button key={index} type="button" disabled={!appendDraft}
            className={compact
              ? 'inline-flex min-h-11 max-w-full items-center gap-1.5 rounded-full bg-muted/55 px-3 text-left text-sm leading-snug transition-colors hover:bg-muted focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring disabled:opacity-50'
              : 'min-h-11 rounded-lg border px-3 text-sm hover:bg-muted disabled:opacity-50'}
            onClick={() => setDraftState(appendDraft?.(prompt) ? 'added' : 'unavailable')}>
            <span className="min-w-0 break-words">{label}</span>
            {compact && <ArrowUpRight aria-hidden className="h-3.5 w-3.5 shrink-0 text-muted-foreground" />}
          </button>
        ))}
      </div>
      {draftState && <p role="status" className="mt-2 text-sm text-muted-foreground">
        {draftState === 'added'
          ? t('intelligentUi.added', { defaultValue: 'Added to draft. Review it before sending.' })
          : t('intelligentUi.unavailable', { defaultValue: 'The answers could not fit in the current draft.' })}
      </p>}
    </>
  );
}

function Calculator({ title, inputs, outputs }: Extract<Panel, { type: 'calculator' }>) {
  const { t, i18n } = useTranslation('chat');
  // Keep the raw text while the user edits, including temporarily empty values.
  const [draftValues, setDraftValues] = useState<Record<string, string>>({});
  const format = new Intl.NumberFormat(i18n?.language, { maximumSignificantDigits: 8 });
  const parameters = inputs.map(input => {
    const raw = draftValues[input.id] ?? String(input.value);
    const numeric = raw.trim() === '' ? NaN : Number(raw);
    return { ...input, raw, numeric: numeric >= input.min && numeric <= input.max ? numeric : undefined };
  });
  const variables = new Map(parameters.map(input => [input.id, input.numeric]));
  const results = outputs.map(output => {
    const value = evaluateFormula(output.formula, variables);
    return { label: output.label, value, unit: output.unit };
  });
  const display = (value: number, unit?: string) => [format.format(value), unit].filter(Boolean).join(' ');
  const valid = parameters.every(({ numeric }) => numeric !== undefined)
    && results.every(({ value }) => value !== undefined);
  const draft = [title, ...parameters.map(({ label, numeric, unit }) => `${label}: ${numeric} ${unit ?? ''}`.trimEnd()),
    ...results.map(({ label, value, unit }) => `${label}: ${value} ${unit ?? ''}`.trimEnd())].join('\n');
  return (
    <div className="grid gap-4">
      <div className="grid gap-3 sm:grid-cols-2">
        {parameters.map(({ id, label, min, max, step, unit, value, raw, numeric }) => {
          const inputLabel = unit ? `${label} (${unit})` : label;
          const update = (next: string) => setDraftValues(previous => ({ ...previous, [id]: next }));
          return (
            <div key={id} className="grid min-w-0 gap-1 px-1">
              <label className="grid gap-1 text-sm font-medium">
                {inputLabel}
                <input type="number" min={min} max={max} step="any" value={raw} onChange={event => update(event.target.value)}
                  aria-invalid={raw !== '' && numeric === undefined}
                  className={PANEL_CONTROL} />
              </label>
              <input type="range" aria-label={t('intelligentUi.adjustValue', { defaultValue: `Adjust ${inputLabel}`, label: inputLabel })}
                min={min} max={max} step={step ?? 'any'} value={numeric ?? value} onChange={event => update(event.target.value)}
                className="min-h-10 w-full accent-primary" />
            </div>
          );
        })}
      </div>
      <dl className="grid gap-2 sm:grid-cols-2" aria-live="polite">
        {results.map(({ label, value, unit }, index) => (
          <div key={index} className="min-w-0 border-l-2 border-primary/35 bg-background py-2 pl-3 pr-2">
            <dt className="break-words text-sm text-muted-foreground">{label}</dt>
            <dd className="m-0 break-words text-[1.0625em] leading-snug font-semibold tabular-nums">
              {value === undefined ? '—' : display(value, unit)}
            </dd>
          </div>
        ))}
      </dl>
      {!valid && <p role="status" className="text-sm text-muted-foreground">
        {t('intelligentUi.calculationUnavailable', { defaultValue: 'Check input ranges and values to calculate a result.' })}
      </p>}
      <div className="flex flex-wrap items-start gap-2">
        {valid && <DraftActions items={[{ label: t('intelligentUi.addCalculation', { defaultValue: 'Add calculation to draft' }), prompt: draft }]} />}
        <button type="button" className="min-h-11 rounded-lg border px-3 text-sm hover:bg-muted"
          onClick={() => setDraftValues({})}>
          {t('intelligentUi.resetInputs', { defaultValue: 'Reset inputs' })}
        </button>
      </div>
    </div>
  );
}

function PanelView({ panel }: { panel: Panel }) {
  const { t } = useTranslation('chat');
  if (panel.type === 'actions') {
    return (
      <div role="group" aria-label={panel.title} className="grid min-w-0 gap-1 border-l-2 border-primary/25 pl-3">
        {panel.title && <div className="break-words text-sm font-medium text-muted-foreground">{panel.title}</div>}
        <DraftActions items={panel.items} compact />
      </div>
    );
  }
  if (panel.type === 'details') {
    return (
      <details className="rounded-lg bg-muted/40 px-3 py-2">
        <summary className="cursor-pointer break-words py-1 text-sm font-medium">{panel.title}</summary>
        <p className="mt-3 whitespace-pre-wrap break-words text-sm text-muted-foreground">{panel.text}</p>
      </details>
    );
  }
  const hasCsv = panel.type === 'metrics' || panel.type === 'bar' || panel.type === 'pie';
  const exportLabel = t('intelligentUi.exportCsv', { defaultValue: 'Export CSV' });
  return (
    <section className="grid min-w-0 gap-2 rounded-xl bg-muted/40 p-3" aria-label={panel.title}>
      {(panel.title || hasCsv) && (
        <div className="flex min-w-0 items-center justify-between gap-2">
          {panel.title && <h3 className="min-w-0 break-words text-[1.0625em] leading-snug font-semibold">{panel.title}</h3>}
          {hasCsv && (
            <button type="button" className={`${PANEL_UTILITY} ml-auto shrink-0`} aria-label={exportLabel} title={exportLabel}
              onClick={() => exportCsv([['label', 'value'], ...panel.items.map(({ label, value }) => [label, value])], `${panel.type}.csv`)}>
              <Download aria-hidden className="size-4" />
            </button>
          )}
        </div>
      )}
      {panel.type === 'metrics' && <MetricsCards {...panel} />}
      {panel.type === 'form' && <ReplyForm {...panel} />}
      {panel.type === 'calculator' && <Calculator {...panel} />}
      {panel.type === 'bar' && <BarChart {...panel} />}
      {panel.type === 'trend' && <TrendChart {...panel} />}
      {panel.type === 'pie' && <PieChart {...panel} />}
      {panel.type === 'mermaid' && <MermaidDiagram code={panel.code} exportable />}
      {panel.type === 'visio' && <VisioDiagram {...panel} />}
      {panel.type === 'table' && <InteractiveTable {...panel} />}
    </section>
  );
}

/** Used by chat Markdown to render a validated CloudCLI UI block in an assistant reply. */
export function IntelligentReplyView({ source, fallback, streaming = false }: { source: string; fallback: React.ReactNode; streaming?: boolean }) {
  const panels = useMemo(
    () => streaming ? parseStreamingPanels(source) : parsePanels(source),
    [source, streaming],
  );
  if (!panels?.length) return streaming ? null : fallback;
  return (
    <div className="not-prose my-3 grid min-w-0 gap-2 font-sans text-foreground" data-cloudcli-ui="1">
      {panels.map((panel, index) => <PanelView key={index} panel={panel} />)}
    </div>
  );
}
