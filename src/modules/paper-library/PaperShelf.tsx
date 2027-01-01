import { useMemo, useState } from 'react';
import type { ReactNode } from 'react';
import { BookOpen, Check, ChevronRight, Columns2, FileText, FolderOpen, Plus, RefreshCw, Star, X } from 'lucide-react';
import { useTranslation } from 'react-i18next';

import { findPapers, projectPapers, readingKey } from '@/modules/paper-library/utils/shelf';
import type { useReadingHistory } from '@/modules/paper-library/hooks/useReadingHistory';
import { useFileTreeData } from '@/shared/hooks/useFileTreeData';
import type { PaperLibraryEntry } from '@/shared/types';
import { ToolSearch } from '@/shared/ui/ToolSearch';

const BATCH = 40;

/** A compact sidebar on wide readers and the full landing screen on smaller devices. */
export function PaperShelf({ projectId, entries, busy, children, adding, setAdding, current, open, compare, onBrowseFiles, reading }: {
  projectId?: string; entries: PaperLibraryEntry[]; busy: boolean; adding: boolean; setAdding: (open: boolean) => void; children: ReactNode;
  current?: string; open: (entry: PaperLibraryEntry) => void; compare?: (pair: PaperLibraryEntry[]) => void;
  onBrowseFiles?: () => void; reading: ReturnType<typeof useReadingHistory>;
}) {
  const { t } = useTranslation();
  // Fetch the current project's tree only after the user asks to see its PDFs.
  const [project, setProject] = useState(false);
  const tree = useFileTreeData(project ? projectId : undefined);
  // Preserve the user's last query across reader visits.
  const [query, setQuery] = useState('');
  // The second filter applies to the user's saved shelf.
  const [filter, setFilter] = useState('all');
  // Keep large directories responsive by rendering the results in batches.
  const [limit, setLimit] = useState(BATCH);
  // An empty selection starts comparison mode. Users can pick across both sources.
  const [pair, setPair] = useState<PaperLibraryEntry[]>();
  const { history, star } = reading;
  const savedIds = useMemo(() => new Set(entries.map(entry => entry.id)), [entries]);
  const source = useMemo(() => project && projectId ? projectPapers(tree.files, projectId, entries) : entries,
    [entries, project, projectId, tree.files]);
  const results = useMemo(() => findPapers(source, query).filter(entry => {
    if (project || filter === 'all') return true;
    if (filter === 'starred') return history[readingKey(entry)]?.starred;
    return filter === 'read' ? entry.read : !entry.read;
  }).sort((a, b) => (history[readingKey(b)]?.position?.at ?? 0) - (history[readingKey(a)]?.position?.at ?? 0)),
  [source, query, project, filter, history]);
  const choose = (entry: PaperLibraryEntry) => {
    if (!pair) {
      open(entry);
      return;
    }
    const rest = pair.filter(item => readingKey(item) !== readingKey(entry));
    if (rest.length < pair.length) setPair(rest);
    else if (pair.length < 2) setPair([...pair, entry]);
  };
  const switchSource = (next: boolean) => {
    setProject(next);
    setQuery('');
    setFilter('all');
    setLimit(BATCH);
    setAdding(false);
  };
  const loading = project ? tree.loading : busy && !entries.length;
  return <aside className="paper-shelf min-h-0 min-w-0 flex-1 flex-col">
    <div className="min-h-0 flex-1 overflow-y-auto overscroll-contain">
      <div className="mx-auto max-w-4xl space-y-3 p-3 pb-8">
        <div className="flex items-center justify-between gap-2">
          <button className="work-control gap-1 border px-3 text-sm font-medium" aria-expanded={adding}
            onClick={() => setAdding(!adding)}>{adding ? <X size={16} /> : <Plus size={16} />}{t(adding ? 'shelf.close' : 'shelf.add')}</button>
          {compare && (source.length > 0 || pair) && <button className="work-control gap-1 px-2 text-sm font-medium" aria-pressed={!!pair}
            disabled={!source.length && !pair} onClick={() => setPair(pair ? undefined : [])}>
            {pair ? <X size={16} /> : <Columns2 size={16} />}{t(pair ? 'shelf.clearPair' : 'shelf.compare')}</button>}
        </div>
        <div hidden={!adding} className="space-y-3 rounded-2xl border p-3">{children}</div>
        {projectId && <div className="grid grid-cols-2 rounded-xl bg-muted/75 p-1">
          {[false, true].map(value => <button key={String(value)} aria-pressed={project === value}
            className="inline-flex min-h-10 items-center justify-center gap-1.5 rounded-lg px-1 text-sm font-medium text-muted-foreground aria-pressed:bg-background aria-pressed:text-foreground aria-pressed:shadow-sm"
            onClick={() => switchSource(value)}>{value ? <FolderOpen size={16} /> : <BookOpen size={16} />}
            {t(value ? 'shelf.project' : 'shelf.library')}</button>)}
        </div>}
        <ToolSearch label={t('shelf.find')} value={query} onChange={value => { setQuery(value); setLimit(BATCH); }}
          onEnter={() => { if (results.length === 1) choose(results[0]); }} />
        {(project || entries.length > 0 || pair) && <div className="flex flex-wrap items-center gap-1">
          {!project && entries.length > 0 && <div className="mr-auto flex flex-wrap gap-1">
            {['all', 'starred', 'unread', 'read'].map(key => <button key={key} aria-pressed={filter === key}
              onClick={() => { setFilter(key); setLimit(BATCH); }}
              className="min-h-10 rounded-xl px-2.5 text-sm text-muted-foreground hover:bg-muted aria-pressed:bg-violet-500/10 aria-pressed:text-violet-800 dark:aria-pressed:text-violet-200">
              {t('shelf.' + key)}</button>)}
          </div>}
          <span aria-live="polite" className="text-xs text-muted-foreground">{t('shelf.results', { count: results.length })}</span>
          {project && <button className="work-control ml-auto w-11" disabled={loading} aria-label={t('shelf.refresh')} onClick={tree.refreshFiles}>
            <RefreshCw size={16} /></button>}
        </div>}
        {project && (tree.partial || tree.error) && <p role="status" className="break-words text-sm text-muted-foreground">{tree.error || t('shelf.partial')}</p>}
        {loading ? <p role="status" className="py-6 text-center text-sm text-muted-foreground">{t('shelf.loading')}</p>
          : !results.length ? <div className="grid justify-items-center gap-2 rounded-2xl bg-muted/35 px-4 py-8 text-center text-sm">
            <FileText className="mb-1 text-muted-foreground" size={24} />
            <p className="font-medium">{t(source.length ? 'shelf.noResults' : project ? 'shelf.noProject' : 'shelf.empty')}</p>
            {source.length ? <button className="work-control px-3 underline" onClick={() => switchSource(project)}>{t('shelf.reset')}</button>
              : !project && <><p className="max-w-xs text-muted-foreground">{t('shelf.emptyHint')}</p>
                {!adding && projectId && <button className="shelf-primary mt-2" onClick={() => switchSource(true)}>
                  <FolderOpen size={16} />{t('shelf.browse')}</button>}</>}
          </div> : <ul className="paper-results grid gap-2">
            {results.slice(0, limit).map(entry => {
              const key = readingKey(entry);
              const picked = pair?.some(item => readingKey(item) === key);
              const { position, starred } = history[key] ?? {};
              return <li key={entry.id} className="work-tile" data-current={picked || (!pair && key === current) || undefined}>
                <button className="flex min-w-0 flex-1 items-center gap-2.5 rounded-2xl p-3 text-left disabled:opacity-50"
                  aria-pressed={picked} disabled={pair?.length === 2 && !picked} onClick={() => choose(entry)}>
                  <span className="work-glyph">{pair ? picked ? <Check size={18} /> : <Plus size={18} /> : <FileText size={17} />}</span>
                  <span className="min-w-0 flex-1">
                    <span className="line-clamp-2 text-sm font-medium [overflow-wrap:anywhere]" title={entry.title}>{entry.title}</span>
                    {entry.workspace?.path.includes('/') && <span className="mt-0.5 block truncate text-xs text-muted-foreground" title={entry.workspace.path}>
                      {entry.workspace.path.slice(0, entry.workspace.path.lastIndexOf('/') + 1)}</span>}
                    {entry.doi && <span className="mt-0.5 block truncate text-xs text-muted-foreground">{entry.doi}</span>}
                    <span className="mt-1 flex flex-wrap items-center gap-x-2 gap-y-1 text-xs text-muted-foreground">
                      {project ? savedIds.has(entry.id) && <span>{t('shelf.saved')}</span> : <span>
                        {t(entry.workspace ? 'shelf.sourceProject' : 'shelf.sourceLocal')} · {t(entry.read ? 'shelf.read' : 'shelf.unread')}</span>}
                      {position && <span className="tabular-nums">{t('shelf.progress', position)}</span>}
                    </span>
                    {position && <span className="mt-2 block h-1 overflow-hidden rounded-full bg-muted">
                      <span className="block h-full rounded-full bg-violet-500" style={{ width: (position.page / position.total * 100) + '%' }} /></span>}
                  </span>
                  {project && !pair && <ChevronRight size={15} className="text-muted-foreground" />}
                </button>
                {!project && !pair && <button className="work-control w-11 shrink-0 self-start text-muted-foreground aria-pressed:text-amber-600 dark:aria-pressed:text-amber-400"
                  aria-label={t(starred ? 'shelf.unstar' : 'shelf.star', { name: entry.title })}
                  aria-pressed={Boolean(starred)} onClick={() => star(key)}><Star size={17} fill={starred ? 'currentColor' : 'none'} /></button>}
              </li>;
            })}
          </ul>}
        {results.length > limit && <button className="work-control w-full border text-sm" onClick={() => setLimit(limit + BATCH)}>{t('shelf.more')}</button>}
        {project && onBrowseFiles && <button onClick={onBrowseFiles} className="work-control w-full gap-2 text-sm text-muted-foreground">
          <FolderOpen size={16} />{t('shelf.files')}</button>}
      </div>
    </div>
    {pair && <div className="border-t bg-background p-3">
      {pair.map(entry => <button key={entry.id} className="work-control w-full gap-2 px-2 text-sm" onClick={() => choose(entry)}>
        <span className="flex-1 truncate text-left">{entry.title}</span><X size={16} /></button>)}
      <div className="flex items-center justify-between gap-2">
        <span className="text-xs text-muted-foreground">{t('shelf.selected', { count: pair.length })}</span>
        <button className="shelf-primary" disabled={pair.length !== 2} onClick={() => compare?.(pair)}>{t('shelf.compare')}</button>
      </div>
    </div>}
  </aside>;
}
