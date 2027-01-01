import { useRef } from 'react';
import type { ReactNode } from 'react';
import { FolderPlus, SquarePen, RefreshCw, Search, X, PanelLeftClose } from 'lucide-react';
import type { TFunction } from 'i18next';

import { Button, Input } from '@/shared/ui';
import { LabStudioButton } from '@/modules/cpolar-sites';
import { LingerNavLink } from '@/modules/linger';
import type { SidebarSearchMode } from '@/shared/types';
import SidebarModeTabs from '@/modules/sidebar/SidebarModeTabs';

type SidebarHeaderProps = {
  isPWA: boolean;
  isMobile: boolean;
  compactTools: boolean;
  generalTools?: ReactNode;
  isLoading: boolean;
  projectsCount: number;
  runningSessionsCount: number;
  archivedSessionsCount: number;
  isArchivedSessionsLoading: boolean;
  searchFilter: string;
  onSearchFilterChange: (value: string) => void;
  onClearSearchFilter: () => void;
  onOpenFirstMatch?: () => void;
  searchMode: SidebarSearchMode;
  onSearchModeChange: (mode: SidebarSearchMode) => void;
  onRefresh: () => void;
  isRefreshing: boolean;
  onCreateProject: () => void;
  onNewChat: () => void;
  onCollapseSidebar: () => void;
  t: TFunction;
};

/** Used by SidebarContent for the folder workspace's primary navigation and search. */
export default function SidebarHeader({ isPWA, isMobile, compactTools, generalTools, isLoading, projectsCount, runningSessionsCount,
  archivedSessionsCount, isArchivedSessionsLoading, searchFilter, onSearchFilterChange, onClearSearchFilter, onOpenFirstMatch,
  searchMode, onSearchModeChange, onRefresh, isRefreshing, onCreateProject, onNewChat, onCollapseSidebar, t,
}: SidebarHeaderProps) {
  // Safari may end composition immediately before the confirming Enter.
  const compositionEnded = useRef(-Infinity);
  const showSearchTools = (projectsCount > 0 || runningSessionsCount > 0 || archivedSessionsCount > 0 || isArchivedSessionsLoading) && !isLoading;
  const searchPlaceholder = searchMode === 'conversations' ? t('search.conversationsPlaceholder')
    : searchMode === 'archived' ? t('search.archivedPlaceholder', 'Search archived sessions...')
      : searchMode === 'running' ? t('search.runningPlaceholder', 'Search running sessions...') : t('projects.searchPlaceholder');
  const createChat = (
    <button type="button" onClick={onNewChat} aria-label={t('sessions.newSession')} title={t('sessions.newSession')}
      className={compactTools ? 'flex h-10 min-w-0 items-center gap-1 rounded-lg px-1 text-sm font-medium text-primary hover:bg-accent'
        : 'mb-1 flex h-10 w-full items-center gap-3 rounded-lg px-2 text-sm hover:bg-accent'}>
      <SquarePen className="h-[18px] w-[18px] shrink-0" strokeWidth={1.7} />
      <span className="truncate">{compactTools ? t('actions.shortNewSession', { defaultValue: t('sessions.newSession') }) : t('sessions.newSession')}</span>
    </button>
  );
  return (
    <div className="desktop-sidebar-header shrink-0 px-2 pb-1.5 pt-2" style={isPWA && isMobile ? { paddingTop: 16 } : undefined}>
      <div className="mb-1.5 flex items-center justify-between gap-2 px-2">
        <h1 className="text-xl font-semibold tracking-tight">CloudCLI</h1>
        <div className="flex min-w-0 items-center gap-1">
          <LabStudioButton label={t('actions.labStudio')} />
          {compactTools && createChat}
          <Button variant="ghost" size="icon" className="h-8 w-8 text-muted-foreground" onClick={onRefresh}
            disabled={isRefreshing} title={t('tooltips.refresh')} aria-label={t('tooltips.refresh')}>
            <RefreshCw className={`h-4 w-4 ${isRefreshing ? 'animate-spin' : ''}`} />
          </Button>
          <Button variant="ghost" size="icon" className="h-8 w-8 text-muted-foreground" onClick={onCollapseSidebar}
            title={t('tooltips.hideSidebar')} aria-label={t('tooltips.hideSidebar')}><PanelLeftClose className="h-4 w-4" /></Button>
        </div>
      </div>
      {!compactTools && <>{createChat}{generalTools}<LingerNavLink /></>}
      {showSearchTools && <div className="relative mb-1.5">
        <Search className="pointer-events-none absolute left-3 top-1/2 h-4 w-4 -translate-y-1/2 text-muted-foreground" />
        <Input aria-label={searchPlaceholder} placeholder={searchPlaceholder} value={searchFilter}
          enterKeyHint={searchMode === 'conversations' ? 'search' : undefined}
          onCompositionEnd={() => { compositionEnded.current = performance.now(); }}
          onKeyDown={event => {
            if (event.nativeEvent.isComposing || event.keyCode === 229 || performance.now() - compositionEnded.current < 30
              || event.ctrlKey || event.metaKey || event.altKey || event.shiftKey) return;
            if (event.key === 'Escape' && searchFilter) {
              event.preventDefault();
              event.stopPropagation();
              onClearSearchFilter();
            } else if (event.key === 'Enter' && !event.repeat && onOpenFirstMatch) {
              event.preventDefault();
              event.currentTarget.blur();
              onOpenFirstMatch();
            }
          }}
          onChange={(event) => onSearchFilterChange(event.target.value)} className="h-9 rounded-lg border-border/50 bg-transparent pl-9 pr-8 text-sm shadow-none" />
        {searchFilter && <button type="button" onClick={onClearSearchFilter} aria-label={t('tooltips.clearSearch')}
          className="absolute right-2 top-1/2 -translate-y-1/2 p-1"><X className="h-3 w-3" /></button>}
      </div>}
      <div className="flex items-center gap-1">
        <div className="desktop-sidebar-modes min-w-0 flex-1"><SidebarModeTabs isMobile={isMobile} searchMode={searchMode}
          onSearchModeChange={onSearchModeChange} runningSessionsCount={runningSessionsCount} t={t} /></div>
        <Button variant="ghost" size="icon" className="h-8 w-8 shrink-0 text-muted-foreground" onClick={onCreateProject}
          title={t('tooltips.createProject')} aria-label={t('tooltips.createProject')}><FolderPlus className="h-4 w-4" /></Button>
      </div>
    </div>
  );
}
