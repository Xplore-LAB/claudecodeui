import { ArrowLeft, LayoutGrid, Pin, Puzzle, Settings2, X } from 'lucide-react';
import { useId, useState } from 'react';
import { useTranslation } from 'react-i18next';

import { useAuth } from '@/modules/auth';
import { DshGoPluginPanels, PluginIcon } from '@/modules/plugins';
import { useWorkspaceTabs } from '@/modules/project-workspace/hooks/useWorkspaceTabs';
import type { AppTab } from '@/shared/types';
import { Dialog, DialogContent, DialogTitle, DialogTrigger } from '@/shared/ui';
import { ToolSearch } from '@/shared/ui/ToolSearch';

type ToolProps = {
  activeTab: AppTab;
  onSelect: (tab: AppTab) => void;
  sessionId?: string;
  shouldShowTasksTab: boolean;
  shouldShowBrowserTab: boolean;
  hideLiveTerminal?: boolean;
  onManagePlugins: () => void;
};

const PLUGIN_HINTS = new Map([['agent-monitor', 'toolbox.monitor'], ['web-terminal', 'toolbox.terminal']]);

function readPins(key: string): string[] {
  try {
    const ids: unknown = JSON.parse(localStorage.getItem(key) || '[]');
    return Array.isArray(ids) ? ids.filter(id => typeof id === 'string') : [];
  } catch { return []; }
}

/** Used by WorkspaceHeader on phones and desktops to find and pin available views. */
export default function WorkspaceTools(props: ToolProps) {
  const { t } = useTranslation();
  const title = useId();
  // Mount the picker only when needed so plugin previews and searches end on dismissal.
  const [open, setOpen] = useState(false);
  // A quick reopen can interrupt the previous exit transition. Start with a fresh search.
  const [visit, setVisit] = useState(0);
  return <Dialog open={open} onOpenChange={next => {
    if (next) setVisit(value => value + 1);
    setOpen(next);
  }}>
    <DialogTrigger aria-label={t('toolbox.title')} title={t('toolbox.title')} aria-expanded={open}
      className="work-control shrink-0 gap-1.5 rounded-xl bg-muted/70 px-2.5 text-sm font-medium hover:bg-muted">
      <LayoutGrid size={17} /><span className="hidden min-[375px]:inline">{t('toolbox.short')}</span>
    </DialogTrigger>
    <DialogContent aria-labelledby={title} className="flex h-[min(86dvh,660px,var(--workspace-viewport-height,100dvh))] max-w-[620px] flex-col overflow-hidden rounded-3xl max-sm:bottom-0 max-sm:top-auto max-sm:translate-y-0 max-sm:rounded-b-none max-sm:pb-[max(4px,env(safe-area-inset-bottom))]">
      <ToolPicker key={visit} {...props} title={title} close={() => setOpen(false)} />
    </DialogContent>
  </Dialog>;
}

function ToolPicker(props: ToolProps & { title: string; close: () => void }) {
  const { t } = useTranslation();
  const { user } = useAuth();
  const storage = 'cloudcli:tool-pins:' + JSON.stringify([import.meta.env.BASE_URL, user?.id ?? user?.username]);
  // Save only tool IDs on this device, scoped to the current installation and account.
  const [pins, setPins] = useState(() => readPins(storage));
  // The text stays available when returning from a DSH panel.
  const [query, setQuery] = useState('');
  // Only request the bridge's panel list after an explicit visit.
  const [bridge, setBridge] = useState(false);
  const tabs = useWorkspaceTabs(props);
  const words = query.toLowerCase().trim().split(/\s+/);
  const items = tabs.map(tab => {
    const label = tab.kind === 'builtin' ? t(tab.labelKey) : tab.label;
    const hint = tab.kind === 'plugin' ? (PLUGIN_HINTS.has(tab.pluginName) ? t(PLUGIN_HINTS.get(tab.pluginName)!) : tab.description) : '';
    return { tab, label, hint, pinned: pins.includes(tab.id) };
  }).filter(({ tab, label, hint }) => words.every(word =>
    [tab.id, label, hint, tab.kind === 'plugin' ? tab.description : t('toolbox.alias.' + tab.id)].join(' ').toLowerCase().includes(word)));
  const groups = [
    { key: 'pinned', rows: items.filter(item => item.pinned) },
    { key: 'workspace', rows: items.filter(item => !item.pinned && item.tab.kind === 'builtin') },
    { key: 'plugins', rows: items.filter(item => !item.pinned && item.tab.kind === 'plugin') },
  ];
  const pin = (id: string) => {
    const next = pins.includes(id) ? pins.filter(item => item !== id) : [...pins, id];
    setPins(next);
    try { localStorage.setItem(storage, JSON.stringify(next)); } catch { /* In-memory pins remain usable. */ }
  };
  const select = (id: AppTab) => {
    props.close();
    props.onSelect(id);
  };
  return <>
    <div className="flex shrink-0 items-center gap-2 px-4 pt-2 sm:px-5">
      {bridge && <button className="work-control -ml-2 w-11" aria-label={t('toolbox.title')} onClick={() => setBridge(false)}><ArrowLeft size={18} /></button>}
      <DialogTitle id={props.title} className="not-sr-only flex-1 text-base font-semibold">{bridge ? t('toolbox.bridge') : t('toolbox.title')}</DialogTitle>
      <button className="work-control -mr-2 w-11" aria-label={t('buttons.close')} onClick={props.close}><X size={18} /></button>
    </div>
    {bridge ? <div className="min-h-0 overflow-y-auto overscroll-contain p-4">
      <DshGoPluginPanels autoLoad sessionId={props.sessionId} onRunCommand={() => select('chat')} />
    </div> : <>
      <div className="shrink-0 px-4 py-2 sm:px-5">
        <ToolSearch value={query} onChange={setQuery} label={t('toolbox.search')}
          onEnter={() => { if (items.length === 1) select(items[0].tab.id); }} />
      </div>
      <div className="min-h-0 flex-1 space-y-4 overflow-y-auto overscroll-contain px-4 pb-4 pt-1 sm:px-5">
        {groups.map(({ key, rows }) => rows.length > 0 && <section key={key}>
          <h3 className="mb-1.5 px-0.5 text-xs font-medium text-muted-foreground">{t('toolbox.' + key)}</h3>
          <div className="grid gap-2 min-[365px]:grid-cols-2">
            {rows.map(({ tab, label, hint, pinned }) => <div key={tab.id} className="work-tile" data-current={tab.id === props.activeTab || undefined}>
              <button type="button" onClick={() => select(tab.id)} aria-label={label} aria-current={tab.id === props.activeTab ? 'page' : undefined}
                className="flex min-h-14 min-w-0 flex-1 items-center gap-2 rounded-xl py-2 pl-2.5 text-left text-sm font-medium">
                <span className="work-glyph">
                  {tab.kind === 'builtin' ? <tab.icon size={17} /> : tab.iconFile ?
                    <PluginIcon pluginName={tab.pluginName} iconFile={tab.iconFile} className="size-4 [&>svg]:size-full" /> : <Puzzle size={16} />}
                </span>
                <span className="min-w-0 leading-5 [overflow-wrap:anywhere]">{label}
                  {hint && <span className="mt-0.5 line-clamp-2 text-xs font-normal leading-4 text-muted-foreground">{hint}</span>}
                </span>
              </button>
              <button type="button" className="work-control w-10 shrink-0 self-center text-muted-foreground aria-pressed:text-violet-600 dark:aria-pressed:text-violet-300"
                aria-label={t(pinned ? 'toolbox.unpin' : 'toolbox.pin', { name: label })} aria-pressed={pinned} onClick={() => pin(tab.id)}>
                <Pin size={15} fill={pinned ? 'currentColor' : 'none'} />
              </button>
            </div>)}
          </div>
        </section>)}
        {!items.length && <p role="status" className="py-4 text-center text-sm text-muted-foreground">{t('toolbox.empty')}</p>}
      </div>
      <div className="flex shrink-0 flex-wrap justify-between border-t px-3 py-1 text-sm">
        <button className="work-control gap-2 px-2" onClick={() => setBridge(true)}><Puzzle size={16} />{t('toolbox.bridge')}</button>
        <button className="work-control gap-2 px-2" onClick={() => { props.close(); props.onManagePlugins(); }}><Settings2 size={16} />{t('toolbox.manage')}</button>
      </div>
    </>}
  </>;
}
