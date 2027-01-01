import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import type { TFunction } from 'i18next';

import { api } from '@/shared/api';
import { subscribeToUserPreferences } from '@/shared/userSettings';
import { usePaletteOps } from '@/modules/command-palette';
import type { ArchivedProjectListItem, ArchivedSessionListItem, ConversationProjectResult, ConversationSearchResults, LLMProvider, Project, ProjectSession, ProjectSortOrder, RecentConversationListItem, RecentConversationsApiPayload, SearchProgress, ActiveSidebarRename, PendingSidebarDeletion, SessionTitleSearchResult, SessionWithProvider, SidebarSearchMode, SidebarSessionSelection } from '@/shared/types';
import {
  filterProjects,
  getAllSessions,
  sortProjects,
} from '@/modules/sidebar/utils/sidebarProjectFormatting';
import {
  clearLegacyStarredProjectIds,
  readLegacyStarredProjectIds,
  readProjectSortOrder,
} from '@/modules/sidebar/utils/sidebarStoredPreferences';


// Keep broad queries bounded to the same page size as the streaming search.
const TITLE_PAGE_SIZE = 50;
const normalizeQuery = (value: string) => value.toLocaleLowerCase().replace(/\s+/g, ' ');

type ArchivedSessionsApiPayload = {
  success?: boolean;
  data?: {
    sessions?: ArchivedSessionListItem[];
  };
};

type ArchivedProjectsApiPayload = {
  success?: boolean;
  data?: {
    projects?: ArchivedProjectListItem[];
  };
};

type UseSidebarControllerArgs = {
  projects: Project[];
  workbenchOpen?: boolean;
  selectedProject: Project | null;
  selectedSession: ProjectSession | null;
  activeSessions: ReadonlySet<string>;
  /** The busy sessions only running background work; unlike the rest of `activeSessions` they can be deleted. */
  backgroundSessionIds: ReadonlySet<string>;
  isLoading: boolean;
  isMobile: boolean;
  t: TFunction;
  onRefresh: () => Promise<void> | void;
  onProjectSelect: (project: Project) => void;
  onSessionSelect: (session: ProjectSession, project?: Project) => void;
  onSessionDelete?: (sessionId: string) => void;
  onLoadMoreSessions?: (projectId: string) => Promise<void> | void;
  // `projectId` is the DB-assigned identifier; callbacks use that post-migration.
  onProjectDelete?: (projectId: string) => void;
  setCurrentProject: (project: Project) => void;
  setSidebarVisible: (visible: boolean) => void;
  sidebarVisible: boolean;
};

export function useSidebarController({
  projects,
  workbenchOpen = false,
  selectedProject,
  selectedSession: _selectedSession,
  activeSessions,
  backgroundSessionIds,
  isLoading,
  isMobile,
  t,
  onRefresh,
  onProjectSelect,
  onSessionSelect,
  onSessionDelete,
  onLoadMoreSessions,
  onProjectDelete,
  setCurrentProject,
  setSidebarVisible,
  sidebarVisible,
}: UseSidebarControllerArgs) {
  const paletteOps = usePaletteOps();
  const [expandedProjects, setExpandedProjects] = useState<Set<string>>(new Set());
  // Running groups start expanded and remember manual collapses independently of Projects.
  const [collapsedRunningProjects, setCollapsedRunningProjects] = useState<Set<string>>(new Set());
  // The one rename the sidebar has open, as a single value so a project and a
  // session cannot both be mid-rename. See ActiveSidebarRename.
  const [activeRename, setActiveRename] = useState<ActiveSidebarRename | null>(null);
  const [showNewProject, setShowNewProject] = useState(false);
  const initialSessionsLoaded = useMemo(() => {
    const loaded = new Set<string>();
    if (!isLoading) {
      for (const project of projects) {
        if (project.sessions) loaded.add(project.projectId);
      }
    }
    return loaded;
  }, [isLoading, projects]);
  const [currentTime, setCurrentTime] = useState(new Date());
  const [projectSortOrder, setProjectSortOrder] = useState<ProjectSortOrder>('name');
  const [isRefreshing, setIsRefreshing] = useState(false);
  const [searchFilter, setSearchFilter] = useState('');
  const [deletingProjects, setDeletingProjects] = useState<Set<string>>(new Set());
  // The one delete confirmation the sidebar has open. One value because the
  // project and session dialogs are portalled at the same z-index and would
  // otherwise stack. See PendingSidebarDeletion.
  const [pendingDeletion, setPendingDeletion] = useState<PendingSidebarDeletion | null>(null);
  // The one session list currently in bulk-selection mode, with the rows ticked
  // in it. It lives here rather than in the list component because the delete it
  // feeds runs from this hook, and because holding a single selection is what
  // keeps a bulk delete from spanning two projects. See SidebarSessionSelection.
  const [sessionSelection, setSessionSelection] = useState<SidebarSessionSelection | null>(null);
  // The ids a bulk delete has sent and not yet heard back about. A ref, not
  // state: nothing renders from it, it only stops a second confirmation of the
  // same rows (still on screen until the first settles) from sending them again.
  const sessionIdsBeingDeletedRef = useRef<Set<string>>(new Set());
  const [showVersionModal, setShowVersionModal] = useState(false);
  const [searchMode, setSearchMode] = useState<SidebarSearchMode>('projects');
  // Keep server matches separate so switching queries cannot show stale rows.
  const [serverResults, setConversationResults] = useState<ConversationSearchResults | null>(null);
  const [isScanning, setIsSearching] = useState(false);
  const [searchProgress, setSearchProgress] = useState<SearchProgress | null>(null);
  const [archivedProjects, setArchivedProjects] = useState<ArchivedProjectListItem[]>([]);
  const [archivedSessions, setArchivedSessions] = useState<ArchivedSessionListItem[]>([]);
  const [isArchivedSessionsLoading, setIsArchivedSessionsLoading] = useState(false);
  const [recentConversations, setRecentConversations] = useState<RecentConversationListItem[]>([]);
  const [recentConversationsTotal, setRecentConversationsTotal] = useState(0);
  const [recentConversationsHasMore, setRecentConversationsHasMore] = useState(false);
  const [isRecentConversationsLoading, setIsRecentConversationsLoading] = useState(false);
  const [isLoadingMoreRecentConversations, setIsLoadingMoreRecentConversations] = useState(false);
  const [recentConversationsError, setRecentConversationsError] = useState(false);
  const query = searchFilter.trim();
  const conversationQuery = searchMode === 'conversations' && query.length >= 2 ? query : '';
  const projectQuery = searchMode === 'projects' || searchMode === 'running' ? query : '';
  const archiveQuery = searchMode === 'archived' ? query : '';
  const [optimisticStarByProjectId, setOptimisticStarByProjectId] = useState<Map<string, boolean>>(new Map());
  const [loadingMoreProjects, setLoadingMoreProjects] = useState<Set<string>>(new Set());
  const searchSeqRef = useRef(0);
  const recentConversationsSeqRef = useRef(0);
  // Undefined while closed. Once opened, request each missing activity only once.
  const lastMissingActivityRef = useRef<string | null | undefined>(undefined);
  const eventSourceRef = useRef<EventSource | null>(null);
  const starToggleSequenceByProjectRef = useRef<Map<string, number>>(new Map());
  const migrationStartedRef = useRef(false);
  const onRefreshRef = useRef(onRefresh);

  const isSidebarCollapsed = !isMobile && !sidebarVisible;
  const activeSessionIds = activeSessions;
  const runningSessionsCount = activeSessionIds.size;

  useEffect(() => {
    const timer = setInterval(() => {
      setCurrentTime(new Date());
    }, 60000);

    return () => clearInterval(timer);
  }, []);

  // Session rows share a stable click handler across live project updates.
  const projectsRef = useRef(projects);
  useEffect(() => { projectsRef.current = projects; }, [projects]);

  useEffect(() => {
    // Auto-expand only when the selected project identity changes.
    // Depending on the full `selectedProject` object (or `selectedSession`) causes
    // websocket-driven list refreshes to re-open projects users manually collapsed.
    const selectedProjectId = selectedProject?.projectId;
    if (!selectedProjectId) {
      return;
    }

    setExpandedProjects((prev) => {
      if (prev.has(selectedProjectId)) {
        return prev;
      }
      const next = new Set(prev);
      next.add(selectedProjectId);
      return next;
    });
  }, [selectedProject?.projectId]);

  // The sort order used to be polled once a second (plus a `storage` listener
  // for other tabs) because nothing announced a change. The preference store
  // notifies on every write and on every hydrate, so both are unnecessary.
  useEffect(() => {
    const loadSortOrder = () => {
      setProjectSortOrder(readProjectSortOrder());
    };

    loadSortOrder();
    return subscribeToUserPreferences(loadSortOrder);
  }, []);

  useEffect(() => {
    onRefreshRef.current = onRefresh;
  }, [onRefresh]);

  const fetchArchivedSessions = useCallback(async () => {
    setIsArchivedSessionsLoading(true);

    try {
      const [archivedProjectsResponse, archivedSessionsResponse] = await Promise.all([
        api.archivedProjects(),
        api.getArchivedSessions(),
      ]);

      if (!archivedProjectsResponse.ok) {
        throw new Error(`Failed to load archived projects: ${archivedProjectsResponse.status}`);
      }

      if (!archivedSessionsResponse.ok) {
        throw new Error(`Failed to load archived sessions: ${archivedSessionsResponse.status}`);
      }

      const archivedProjectsPayload = (await archivedProjectsResponse.json()) as ArchivedProjectsApiPayload;
      const archivedSessionsPayload = (await archivedSessionsResponse.json()) as ArchivedSessionsApiPayload;
      const nextProjects = Array.isArray(archivedProjectsPayload.data?.projects) ? archivedProjectsPayload.data.projects : [];
      const archivedProjectIds = new Set(nextProjects.map((project) => project.projectId));
      const nextStandaloneSessions = Array.isArray(archivedSessionsPayload.data?.sessions)
        ? archivedSessionsPayload.data.sessions.filter((session) => !session.projectId || !archivedProjectIds.has(session.projectId))
        : [];

      setArchivedProjects(nextProjects);
      setArchivedSessions(nextStandaloneSessions);
    } catch (error) {
      console.error('[Sidebar] Failed to load archived sessions:', error);
    } finally {
      setIsArchivedSessionsLoading(false);
    }
  }, []);

  const fetchRecentConversationsPage = useCallback(async (offset: number, append: boolean, count = 40) => {
    const requestSequence = ++recentConversationsSeqRef.current;
    if (append) {
      setIsLoadingMoreRecentConversations(true);
    } else {
      setIsRecentConversationsLoading(true);
    }
    setRecentConversationsError(false);

    try {
      // An incoming session may have moved from a later page. Re-read the
      // loaded range with the server's 100-row limit to keep offsets accurate.
      const conversations: RecentConversationListItem[] = [];
      let total = 0;
      let hasMore = true;
      while (hasMore && conversations.length < count) {
        const response = await api.recentConversations({
          limit: Math.min(100, count - conversations.length),
          offset: offset + conversations.length,
        });
        if (!response.ok) {
          throw new Error(`Failed to load recent conversations: ${response.status}`);
        }
        const payload = (await response.json()) as RecentConversationsApiPayload;
        if (requestSequence !== recentConversationsSeqRef.current) return;
        const page = payload.data?.conversations;
        hasMore = Boolean(payload.data?.hasMore);
        total = Number(payload.data?.total ?? 0);
        if (!Array.isArray(page) || !page.length) break;
        conversations.push(...page);
      }

      setRecentConversations((previous) => {
        const rows = new Map((append ? previous : []).map((row) => [row.sessionId, row]));
        for (const row of conversations) rows.set(row.sessionId, row);
        return [...rows.values()];
      });
      setRecentConversationsTotal(total || conversations.length);
      setRecentConversationsHasMore(hasMore);
    } catch (error) {
      if (requestSequence !== recentConversationsSeqRef.current) {
        return;
      }
      console.error('[Sidebar] Failed to load recent conversations:', error);
      setRecentConversationsError(true);
    } finally {
      if (requestSequence === recentConversationsSeqRef.current) {
        setIsRecentConversationsLoading(false);
        setIsLoadingMoreRecentConversations(false);
      }
    }
  }, []);

  const reloadRecentConversations = useCallback(() => {
    // Refresh the loaded range so returning to the tab doesn't discard older pages.
    return fetchRecentConversationsPage(0, false, Math.max(40, recentConversations.length));
  }, [fetchRecentConversationsPage, recentConversations.length]);

  const loadMoreRecentConversations = useCallback(() => {
    if (isRecentConversationsLoading || isLoadingMoreRecentConversations || !recentConversationsHasMore) {
      return;
    }
    void fetchRecentConversationsPage(recentConversations.length, true);
  }, [
    fetchRecentConversationsPage,
    isRecentConversationsLoading,
    isLoadingMoreRecentConversations,
    recentConversations.length,
    recentConversationsHasMore,
  ]);

  useEffect(() => {
    if (migrationStartedRef.current) {
      return;
    }

    const legacyStarredProjectIds = readLegacyStarredProjectIds();
    if (legacyStarredProjectIds.length === 0) {
      return;
    }

    migrationStartedRef.current = true;

    const migrateLegacyStars = async () => {
      try {
        await api.migrateLegacyProjectStars(legacyStarredProjectIds);
        await onRefreshRef.current();
      } catch (error) {
        console.error('[Sidebar] Failed to migrate legacy starred projects:', error);
      } finally {
        clearLegacyStarredProjectIds();
      }
    };

    void migrateLegacyStars();
  }, [onRefresh]);

  useEffect(() => {
    void fetchArchivedSessions();
  }, [fetchArchivedSessions]);

  const recentFeedOpen = workbenchOpen || searchMode === 'conversations';
  // Projects receive live transcript updates. Keep the global page from the
  // server, applying activity and header renames to its matching rows locally.
  const { rows: recentConversationsWithCurrentMetadata, missingActivity } = useMemo(() => {
    if (!recentFeedOpen) return { rows: recentConversations, missingActivity: null };

    const sessionsById = new Map<string, ProjectSession>();
    for (const project of projects) {
      for (const session of project.sessions ?? []) {
        sessionsById.set(session.id, session);
      }
    }

    let changed = false;
    let activityChanged = false;
    const next: RecentConversationListItem[] = [];
    for (const conversation of recentConversations) {
      const session = sessionsById.get(conversation.sessionId);
      sessionsById.delete(conversation.sessionId);
      const sessionTitle = session?.summary?.trim() || conversation.sessionTitle;
      // A stale project snapshot must not clear a newer feed preview. An explicit
      // null from a current snapshot still clears the old topic after a reset.
      const olderProject = session?.lastActivity && conversation.lastActivity && session.lastActivity < conversation.lastActivity;
      const recentTopic = olderProject || session?.recentTopic === undefined ? conversation.recentTopic : session.recentTopic;
      const lastActivity = session?.lastActivity && session.lastActivity > (conversation.lastActivity ?? '')
        ? session.lastActivity : conversation.lastActivity;
      if (lastActivity !== conversation.lastActivity) activityChanged = true;
      if (sessionTitle === conversation.sessionTitle && recentTopic === conversation.recentTopic
        && lastActivity === conversation.lastActivity) {
        next.push(conversation);
        continue;
      }
      changed = true;
      next.push({ ...conversation, sessionTitle, recentTopic, lastActivity });
    }
    // Both endpoints emit normalized UTC ISO strings. Stable ties retain the server order.
    if (activityChanged) next.sort((a, b) => (b.lastActivity ?? '').localeCompare(a.lastActivity ?? ''));

    // A new or resumed session outside this page needs server visibility,
    // project mapping and pagination metadata before it can be displayed.
    let newestMissing = next.at(-1)?.lastActivity ?? '';
    let missingActivity: string | null = null;
    for (const session of sessionsById.values()) {
      if (session.lastActivity && session.lastActivity > newestMissing) {
        newestMissing = session.lastActivity;
        missingActivity = session.id + ':' + newestMissing;
      }
    }
    return { rows: changed ? next : recentConversations, missingActivity };
  }, [projects, recentConversations, recentFeedOpen]);

  useEffect(() => {
    if (!recentFeedOpen) {
      lastMissingActivityRef.current = undefined;
      return;
    }
    if (lastMissingActivityRef.current === undefined) {
      lastMissingActivityRef.current = missingActivity;
      reloadRecentConversations();
      return;
    }
    if (isRecentConversationsLoading || isLoadingMoreRecentConversations || recentConversationsError
      || lastMissingActivityRef.current === missingActivity) return;
    lastMissingActivityRef.current = missingActivity;
    if (missingActivity) void fetchRecentConversationsPage(0, false, Math.max(40, recentConversations.length + 1));
  }, [recentFeedOpen, missingActivity, isRecentConversationsLoading, isLoadingMoreRecentConversations,
    recentConversationsError, fetchRecentConversationsPage, reloadRecentConversations, recentConversations.length]);

  useEffect(() => {
    if (searchMode !== 'archived') {
      return;
    }

    // Refresh archive contents when the archived tab opens so restore actions
    // and background synchronizer updates are reflected without a full reload.
    void fetchArchivedSessions();
  }, [fetchArchivedSessions, searchMode]);

  useEffect(() => {
    setOptimisticStarByProjectId((previous) => {
      if (previous.size === 0) {
        return previous;
      }

      const next = new Map(previous);
      let changed = false;

      for (const [projectId, optimisticValue] of previous.entries()) {
        const project = projects.find((candidate) => candidate.projectId === projectId);
        if (!project) {
          next.delete(projectId);
          changed = true;
          continue;
        }

        if (Boolean(project.isStarred) === optimisticValue) {
          next.delete(projectId);
          changed = true;
        }
      }

      return changed ? next : previous;
    });
  }, [projects]);

  // Search already loaded titles during the network debounce, even when offline.
  // Project snapshots take precedence over the feed after a local rename.
  const titleIndex = useMemo(() => {
    if (searchMode !== 'conversations') return [];
    const rows = new Map<string, SessionTitleSearchResult>();
    for (const recent of recentConversationsWithCurrentMetadata) {
      if (typeof recent.sessionTitle === 'string' && recent.sessionTitle.trim()) {
        rows.set(recent.sessionId, recent);
      }
    }
    for (const project of projects) {
      for (const session of project.sessions ?? []) {
        if (rows.has(session.id) || session.isArchived) continue;
        const provider = session.__provider ?? session.provider;
        const sessionTitle = session.summary?.trim() || session.name?.trim() || session.title?.trim();
        if (!provider || !sessionTitle) continue;
        rows.set(session.id, {
          projectId: project.projectId, projectDisplayName: project.displayName,
          sessionId: session.id, provider, sessionTitle, lastActivity: session.lastActivity ?? null,
        });
      }
    }
    return Array.from(rows.values(), row => ({
      row,
      title: normalizeQuery(row.sessionTitle),
      activity: Date.parse(row.lastActivity ?? '') || 0,
    }));
  }, [projects, recentConversationsWithCurrentMetadata, searchMode]);

  const matches = useMemo(() => {
    if (!conversationQuery) return [];
    const needle = normalizeQuery(conversationQuery);
    const hits = [];
    for (const item of titleIndex) {
      const position = item.title.indexOf(needle);
      if (position >= 0) hits.push({ position, item });
    }
    hits.sort((a, b) => a.position - b.position || b.item.activity - a.item.activity);
    return hits.slice(0, TITLE_PAGE_SIZE).map(hit => hit.item.row);
  }, [conversationQuery, titleIndex]);

  const currentResult = conversationQuery && serverResults?.query === conversationQuery ? serverResults : null;
  const isSearching = Boolean(conversationQuery) && (!currentResult || isScanning);
  const conversationResults = useMemo<ConversationSearchResults | null>(() => {
    if (!conversationQuery || matches.length === 0) return currentResult;
    if (!currentResult) return { results: [], titleResults: matches, totalMatches: 0, query: conversationQuery };
    // Keep visible targets stationary while the full-text scan streams in.
    const seen = new Set(matches.map(row => row.sessionId));
    const additional = currentResult.titleResults.filter(row => !seen.has(row.sessionId));
    return { ...currentResult, titleResults: [...matches, ...additional] };
  }, [conversationQuery, currentResult, matches]);

  // Invalidate the previous scan immediately. Only starting a new scan is delayed.
  useEffect(() => {
    const seq = ++searchSeqRef.current;
    setConversationResults(null);
    setSearchProgress(null);
    setIsSearching(Boolean(conversationQuery));
    if (!conversationQuery) return;
    const timeout = window.setTimeout(() => {
      const url = api.searchConversationsUrl(conversationQuery, TITLE_PAGE_SIZE);
      const es = new EventSource(url);
      eventSourceRef.current = es;

      const accumulated: ConversationProjectResult[] = [];
      let titleResults: SessionTitleSearchResult[] = [];
      let totalMatches = 0;

      es.addEventListener('title-results', (evt) => {
        if (seq !== searchSeqRef.current) { es.close(); return; }
        try {
          const data = JSON.parse(evt.data) as { titleResults: SessionTitleSearchResult[] };
          titleResults = Array.isArray(data.titleResults) ? data.titleResults : [];
          setConversationResults({
            results: [...accumulated],
            titleResults: [...titleResults],
            totalMatches,
            query: conversationQuery,
          });
        } catch {
          // Ignore malformed SSE data
        }
      });

      es.addEventListener('result', (evt) => {
        if (seq !== searchSeqRef.current) { es.close(); return; }
        try {
          const data = JSON.parse(evt.data) as {
            projectResult: ConversationProjectResult;
            totalMatches: number;
            scannedProjects: number;
            totalProjects: number;
          };
          accumulated.push(data.projectResult);
          totalMatches = data.totalMatches;
          setConversationResults({
            results: [...accumulated],
            titleResults: [...titleResults],
            totalMatches,
            query: conversationQuery,
          });
          setSearchProgress({ scannedProjects: data.scannedProjects, totalProjects: data.totalProjects });
        } catch {
          // Ignore malformed SSE data
        }
      });

      es.addEventListener('progress', (evt) => {
        if (seq !== searchSeqRef.current) { es.close(); return; }
        try {
          const data = JSON.parse(evt.data) as { totalMatches: number; scannedProjects: number; totalProjects: number };
          totalMatches = data.totalMatches;
          setSearchProgress({ scannedProjects: data.scannedProjects, totalProjects: data.totalProjects });
        } catch {
          // Ignore malformed SSE data
        }
      });

      es.addEventListener('done', () => {
        if (seq !== searchSeqRef.current) { es.close(); return; }
        es.close();
        eventSourceRef.current = null;
        setIsSearching(false);
        setSearchProgress(null);
        setConversationResults({
          results: [...accumulated],
          titleResults: [...titleResults],
          totalMatches,
          query: conversationQuery,
        });
      });

      es.addEventListener('error', () => {
        if (seq !== searchSeqRef.current) { es.close(); return; }
        es.close();
        eventSourceRef.current = null;
        setIsSearching(false);
        setSearchProgress(null);
        setConversationResults({
          results: [...accumulated],
          titleResults: [...titleResults],
          totalMatches,
          query: conversationQuery,
          failed: true,
        });
      });
    }, 180);
    return () => {
      window.clearTimeout(timeout);
      searchSeqRef.current += 1;
      eventSourceRef.current?.close();
      eventSourceRef.current = null;
    };
  }, [conversationQuery]);

  // All sidebar state keys (expanded, starred, loading, etc.) use the DB
  // `projectId` as their identifier after the migration.
  const toggleProject = useCallback(
    (projectId: string) => {
      // Collapsing or expanding takes the ticked rows off screen, so the
      // selection they belong to is dropped with them.
      setSessionSelection(null);

      if (searchMode === 'running') {
        setCollapsedRunningProjects((prev) => {
          const next = new Set(prev);
          if (!next.delete(projectId)) {
            next.add(projectId);
          }
          return next;
        });
        return;
      }

      setExpandedProjects((prev) => {
        const next = new Set<string>();
        if (!prev.has(projectId)) {
          next.add(projectId);
        }
        return next;
      });
    },
    [searchMode],
  );

  const isProjectExpanded = useCallback(
    (projectId: string) =>
      searchMode === 'running'
        ? !collapsedRunningProjects.has(projectId)
        : expandedProjects.has(projectId),
    [collapsedRunningProjects, expandedProjects, searchMode],
  );

  const handleSessionClick = useCallback(
    (session: SessionWithProvider, projectId: string) => {
      // One navigation updates the project and session together, including on mobile.
      // WorkspaceMain synchronizes TaskMaster only when the project changes.
      const project = projectsRef.current.find(candidate => candidate.projectId === projectId);
      onSessionSelect({ ...session, __projectId: projectId }, project);
    },
    [onSessionSelect],
  );

  const resolveProjectStarState = useCallback(
    (projectId: string): boolean => {
      if (optimisticStarByProjectId.has(projectId)) {
        return Boolean(optimisticStarByProjectId.get(projectId));
      }

      return projects.some((project) => project.projectId === projectId && Boolean(project.isStarred));
    },
    [optimisticStarByProjectId, projects],
  );

  const toggleStarProject = useCallback((projectId: string) => {
    const previousStarState = resolveProjectStarState(projectId);
    const optimisticStarState = !previousStarState;
    const latestSequence = (starToggleSequenceByProjectRef.current.get(projectId) ?? 0) + 1;
    starToggleSequenceByProjectRef.current.set(projectId, latestSequence);

    setOptimisticStarByProjectId((previous) => {
      const next = new Map(previous);
      next.set(projectId, optimisticStarState);
      return next;
    });

    const updateStar = async () => {
      try {
        const response = await api.toggleProjectStar(projectId);
        if (!response.ok) {
          const payload = (await response.json()) as { error?: string | { message?: string } };
          const errorPayload = payload.error;
          const message =
            typeof errorPayload === 'string'
              ? errorPayload
              : errorPayload && typeof errorPayload === 'object' && errorPayload.message
                ? errorPayload.message
                : t('messages.updateProjectError');
          throw new Error(message);
        }

        const payload = (await response.json()) as { isStarred?: boolean };
        const isLatestSequence = starToggleSequenceByProjectRef.current.get(projectId) === latestSequence;
        if (!isLatestSequence) {
          return;
        }

        setOptimisticStarByProjectId((previous) => {
          const next = new Map(previous);
          next.set(projectId, Boolean(payload.isStarred));
          return next;
        });
      } catch (error) {
        const isLatestSequence = starToggleSequenceByProjectRef.current.get(projectId) === latestSequence;
        if (!isLatestSequence) {
          return;
        }

        setOptimisticStarByProjectId((previous) => {
          const next = new Map(previous);
          next.set(projectId, previousStarState);
          return next;
        });
        console.error('[Sidebar] Failed to toggle project star:', error);
        alert(t('messages.updateProjectError'));
      }
    };

    void updateStar();
  }, [resolveProjectStarState, t]);

  const isProjectStarred = useCallback(
    (projectId: string) => resolveProjectStarState(projectId),
    [resolveProjectStarState],
  );

  const getProjectSessions = useCallback((project: Project) => getAllSessions(project), []);

  const loadMoreSessionsForProject = useCallback(async (projectId: string) => {
    if (!onLoadMoreSessions) {
      return;
    }

    let shouldLoad = false;
    setLoadingMoreProjects((previous) => {
      if (previous.has(projectId)) {
        return previous;
      }

      shouldLoad = true;
      const next = new Set(previous);
      next.add(projectId);
      return next;
    });

    if (!shouldLoad) {
      return;
    }

    try {
      await onLoadMoreSessions(projectId);
    } catch (error) {
      console.error('[Sidebar] Failed to load more sessions:', error);
      alert(t('messages.refreshError'));
    } finally {
      setLoadingMoreProjects((previous) => {
        const next = new Set(previous);
        next.delete(projectId);
        return next;
      });
    }
  }, [onLoadMoreSessions, t]);

  const projectsWithResolvedStarState = useMemo(() => {
    if (optimisticStarByProjectId.size === 0) {
      return projects;
    }

    return projects.map((project) => {
      const optimisticStarState = optimisticStarByProjectId.get(project.projectId);
      if (optimisticStarState === undefined) {
        return project;
      }

      const currentStarState = Boolean(project.isStarred);
      if (currentStarState === optimisticStarState) {
        return project;
      }

      return {
        ...project,
        isStarred: optimisticStarState,
      };
    });
  }, [optimisticStarByProjectId, projects]);

  const sortedProjects = useMemo(
    () => sortProjects(projectsWithResolvedStarState, projectSortOrder),
    [projectSortOrder, projectsWithResolvedStarState],
  );

  const runningProjects = useMemo(() => {
    if (activeSessionIds.size === 0) {
      return [];
    }

    return sortedProjects.reduce<Project[]>((acc, project) => {
      const sessions = (project.sessions ?? []).filter((session) => activeSessionIds.has(String(session.id)));
      const runningCount = sessions.length;

      if (runningCount === 0) {
        return acc;
      }

      acc.push({
        ...project,
        sessions,
        sessionMeta: {
          ...project.sessionMeta,
          total: runningCount,
          hasMore: false,
        },
      });
      return acc;
    }, []);
  }, [activeSessionIds, sortedProjects]);

  const filteredProjects = useMemo(
    () => filterProjects(searchMode === 'running' ? runningProjects : sortedProjects, projectQuery),
    [projectQuery, runningProjects, searchMode, sortedProjects],
  );

  const filteredArchivedSessions = useMemo(() => {
    const normalizedSearch = archiveQuery.trim().toLowerCase();
    if (!normalizedSearch) {
      return archivedSessions;
    }

    return archivedSessions.filter((session) => {
      const searchableFields = [
        session.sessionTitle,
        session.projectDisplayName,
        session.projectPath ?? '',
        session.provider,
      ];

      return searchableFields.some((value) => value.toLowerCase().includes(normalizedSearch));
    });
  }, [archivedSessions, archiveQuery]);

  const filteredArchivedProjects = useMemo(() => {
    const normalizedSearch = archiveQuery.trim().toLowerCase();
    if (!normalizedSearch) {
      return archivedProjects;
    }

    return archivedProjects.filter((project) => {
      const projectMatches = [
        project.displayName,
        project.fullPath || '',
      ].some((value) => value.toLowerCase().includes(normalizedSearch));

      if (projectMatches) {
        return true;
      }

      return getAllSessions(project).some((session) => {
        const sessionSummary =
          typeof session.summary === 'string' && session.summary.trim().length > 0
            ? session.summary
            : typeof session.name === 'string'
              ? session.name
              : '';

        return [
          sessionSummary,
          session.__provider,
        ].some((value) => value.toLowerCase().includes(normalizedSearch));
      });
    });
  }, [archivedProjects, archiveQuery]);

  // Keyed by projectId so the rename survives display-name mutations that arrive
  // while the input is open.
  const startEditingProject = useCallback((project: Project) => {
    setActiveRename({ target: 'project', id: project.projectId, draft: project.displayName });
  }, []);

  const startEditingSession = useCallback(
    (projectId: string, sessionId: string, initialName: string) => {
      setActiveRename({ target: 'session', id: sessionId, projectId, draft: initialName });
    },
    [],
  );

  const updateRenameDraft = useCallback((draft: string) => {
    setActiveRename((previous) => (previous ? { ...previous, draft } : previous));
  }, []);

  const cancelRename = useCallback(() => {
    setActiveRename(null);
  }, []);

  const saveProjectName = useCallback(
    // `projectId` is the DB primary key; the rename API resolves the path
    // through the `projects` table before writing the new display name.
    async (projectId: string, nextName: string) => {
      try {
        const response = await api.renameProject(projectId, nextName);
        if (response.ok) {
          await paletteOps.refreshProjects();
        } else {
          console.error('Failed to rename project');
        }
      } catch (error) {
        console.error('Error renaming project:', error);
      } finally {
        setActiveRename(null);
      }
    },
    [paletteOps],
  );

  const showDeleteSessionConfirmation = useCallback(
    (
      sessionId: string,
      sessionTitle: string,
      options: { isArchived?: boolean } = {},
    ) => {
      setPendingDeletion({
        kind: 'session',
        sessionId,
        sessionTitle,
        isArchived: Boolean(options.isArchived),
      });
    },
    [],
  );

  const confirmDeleteSession = useCallback(async (hardDelete = false) => {
    if (pendingDeletion?.kind !== 'session') {
      return;
    }

    const { sessionId } = pendingDeletion;
    setPendingDeletion(null);

    try {
      const response = await api.deleteSession(sessionId, hardDelete);

      if (response.ok) {
        onSessionDelete?.(sessionId);
        // Same gap as rename: nothing refetched the recents feed, so the row the
        // user just archived stayed in the list. Archiving keeps the session, so
        // only the non-archived total moves.
        setRecentConversations((previous) => {
          const remaining = previous.filter((conversation) => conversation.sessionId !== sessionId);
          if (remaining.length !== previous.length) {
            setRecentConversationsTotal((total) => Math.max(0, total - 1));
          }
          return remaining;
        });
        await fetchArchivedSessions();
      } else {
        const errorText = await response.text();
        console.error('[Sidebar] Failed to delete session:', {
          status: response.status,
          error: errorText,
        });
        alert(t('messages.deleteSessionFailed'));
      }
    } catch (error) {
      console.error('[Sidebar] Error deleting session:', error);
      alert(t('messages.deleteSessionError'));
    }
  }, [fetchArchivedSessions, onSessionDelete, pendingDeletion, t]);

  const setProjectSessionSelection = useCallback((selection: SidebarSessionSelection) => {
    setSessionSelection(selection);
    // Selecting replaces the row's controls, so an open rename would be left
    // hanging behind the checkboxes with no way to save it.
    setActiveRename(null);
  }, []);

  const toggleSessionSelected = useCallback((projectId: string, sessionId: string) => {
    setSessionSelection((previous) => {
      // A row of another project starts that project's selection from scratch;
      // one selection at a time is what keeps a bulk delete inside one list.
      const sessionIds = new Set(previous?.projectId === projectId ? previous.sessionIds : []);
      if (!sessionIds.delete(sessionId)) {
        sessionIds.add(sessionId);
      }
      return { projectId, sessionIds };
    });
  }, []);

  const cancelSessionSelection = useCallback(() => {
    setSessionSelection(null);
  }, []);

  // Takes the ids instead of reading `sessionSelection`, so it stays referentially
  // stable: it is handed to every memoized project row, and re-creating it on each
  // tick of the selection would re-render all of them.
  const showDeleteSelectedSessionsConfirmation = useCallback((sessionIds: string[]) => {
    if (sessionIds.length === 0) {
      return;
    }

    setPendingDeletion({ kind: 'sessions', sessionIds });
  }, []);

  const confirmDeleteSessions = useCallback(async (hardDelete = false) => {
    if (pendingDeletion?.kind !== 'sessions') {
      return;
    }

    const selectionProjectId = sessionSelection?.projectId ?? null;
    setPendingDeletion(null);
    // Leaving selection mode as soon as the dialog is accepted takes the
    // "Delete N sessions" button away while the requests are out, so the same
    // rows cannot be confirmed twice.
    setSessionSelection(null);

    // The ids were resolved when the dialog opened, so they are checked again
    // now: a session that started a response since then is left alone (the rule
    // the rows apply), and one an earlier confirmation is still deleting is not
    // sent twice. Neither is a failure — nothing was attempted for them.
    const deletingIds = sessionIdsBeingDeletedRef.current;
    const sessionIds = pendingDeletion.sessionIds.filter(
      (sessionId) =>
        !deletingIds.has(sessionId) &&
        !(activeSessions.has(sessionId) && !backgroundSessionIds.has(sessionId)),
    );
    if (sessionIds.length === 0) {
      return;
    }
    sessionIds.forEach((sessionId) => deletingIds.add(sessionId));

    // One request per id: the endpoint deletes a single session, and settling
    // them all means one failure does not hide the sessions that did go.
    const outcomes = await Promise.allSettled(
      sessionIds.map(async (sessionId) => {
        const response = await api.deleteSession(sessionId, hardDelete);
        if (!response.ok) {
          const errorText = await response.text();
          throw new Error(`status ${response.status}: ${errorText}`);
        }
        return sessionId;
      }),
    );
    sessionIds.forEach((sessionId) => deletingIds.delete(sessionId));

    const deletedSessionIds: string[] = [];
    const failedSessionIds: string[] = [];
    outcomes.forEach((outcome, index) => {
      if (outcome.status === 'fulfilled') {
        deletedSessionIds.push(outcome.value);
      } else {
        failedSessionIds.push(sessionIds[index]);
        console.error('[Sidebar] Failed to delete session:', {
          sessionId: sessionIds[index],
          error: outcome.reason,
        });
      }
    });

    if (deletedSessionIds.length > 0) {
      const deletedIdSet = new Set(deletedSessionIds);
      deletedSessionIds.forEach((sessionId) => onSessionDelete?.(sessionId));
      // Same bookkeeping as the single delete, batched: the recents feed is not
      // refetched here, so the rows that just went are pruned from it by hand.
      // Counted outside the updater so both updaters stay pure: React may run an
      // updater twice, which would take the rows off the total twice.
      const removed = recentConversations.filter((conversation) => deletedIdSet.has(conversation.sessionId)).length;
      setRecentConversations((previous) =>
        previous.filter((conversation) => !deletedIdSet.has(conversation.sessionId)),
      );
      if (removed > 0) {
        setRecentConversationsTotal((total) => Math.max(0, total - removed));
      }
      await fetchArchivedSessions();
    }

    if (failedSessionIds.length > 0) {
      // The rows that could not be deleted come back ticked, ready to retry —
      // unless another selection was started while the requests were out.
      if (selectionProjectId) {
        setSessionSelection(
          (current) => current ?? { projectId: selectionProjectId, sessionIds: new Set(failedSessionIds) },
        );
      }
      alert(
        t('messages.deleteSessionsPartialFailure', {
          count: failedSessionIds.length,
          total: sessionIds.length,
        }),
      );
    }
  }, [activeSessions, backgroundSessionIds, fetchArchivedSessions, onSessionDelete, pendingDeletion, recentConversations, sessionSelection, t]);

  const requestProjectDelete = useCallback(
    (project: Project) => {
      setPendingDeletion({
        kind: 'project',
        project,
        sessionCount: getProjectSessions(project).length,
      });
    },
    [getProjectSessions],
  );

  const confirmDeleteProject = useCallback(async (deleteData = false) => {
    if (pendingDeletion?.kind !== 'project') {
      return;
    }

    const { project } = pendingDeletion;

    setPendingDeletion(null);
    // Track in-flight deletes by projectId so the UI can disable actions
    // even if the project object is rebuilt while the request is flying.
    setDeletingProjects((prev) => new Set([...prev, project.projectId]));

    try {
      const response = await api.deleteProject(project.projectId, deleteData);

      if (response.ok) {
        onProjectDelete?.(project.projectId);
      } else {
        const data = (await response.json()) as { error?: string | { message?: string } };
        const err = data.error;
        const message =
          typeof err === 'string' ? err : err && typeof err === 'object' && err.message ? err.message : t('messages.deleteProjectFailed');
        alert(message);
      }
    } catch (error) {
      console.error('Error deleting project:', error);
      alert(t('messages.deleteProjectError'));
    } finally {
      setDeletingProjects((prev) => {
        const next = new Set(prev);
        next.delete(project.projectId);
        return next;
      });
    }
  }, [pendingDeletion, onProjectDelete, t]);

  const handleProjectSelect = useCallback(
    (project: Project) => {
      onProjectSelect(project);
      setCurrentProject(project);
    },
    [onProjectSelect, setCurrentProject],
  );

  const openArchivedSession = useCallback((session: ArchivedSessionListItem) => {
    const activeProject = session.projectId
      ? projects.find((candidate) => candidate.projectId === session.projectId)
      : null;
    const archivedProject = session.projectId
      ? archivedProjects.find((candidate) => candidate.projectId === session.projectId)
      : null;
    const matchingProject = activeProject ?? archivedProject ?? null;
    const sessionPayload: ProjectSession = {
      id: session.sessionId,
      summary: session.sessionTitle,
      ...(session.agentId ? { agentId: session.agentId } : {}),
      isArchived: true,
      __provider: session.provider,
      __projectId: matchingProject?.projectId ?? session.projectId ?? undefined,
    };

    // Archived sessions still need a selected project context. Active projects
    // come from the normal sidebar list, while archived-project sessions resolve
    // through the archive payload loaded by this controller.
    onSessionSelect(sessionPayload, matchingProject ?? undefined);
  }, [archivedProjects, onSessionSelect, projects]);

  const restoreArchivedProject = useCallback(async (projectId: string) => {
    try {
      const response = await api.restoreProject(projectId);
      if (!response.ok) {
        const errorText = await response.text();
        console.error('[Sidebar] Failed to restore project:', {
          status: response.status,
          error: errorText,
        });
        alert(t('messages.restoreProjectFailed', 'Failed to restore project. Please try again.'));
        return;
      }

      await Promise.all([
        Promise.resolve(onRefresh()),
        fetchArchivedSessions(),
      ]);
    } catch (error) {
      console.error('[Sidebar] Error restoring project:', error);
      alert(t('messages.restoreProjectError', 'Error restoring project. Please try again.'));
    }
  }, [fetchArchivedSessions, onRefresh, t]);

  const restoreArchivedSession = useCallback(async (sessionId: string) => {
    try {
      const response = await api.restoreSession(sessionId);
      if (!response.ok) {
        const errorText = await response.text();
        console.error('[Sidebar] Failed to restore session:', {
          status: response.status,
          error: errorText,
        });
        alert(t('messages.restoreSessionFailed', 'Failed to restore session. Please try again.'));
        return;
      }

      await Promise.all([
        Promise.resolve(onRefresh()),
        fetchArchivedSessions(),
      ]);
    } catch (error) {
      console.error('[Sidebar] Error restoring session:', error);
      alert(t('messages.restoreSessionError', 'Error restoring session. Please try again.'));
    }
  }, [fetchArchivedSessions, onRefresh, t]);

  const refreshProjects = useCallback(async () => {
    setIsRefreshing(true);
    try {
      await Promise.all([
        Promise.resolve(onRefresh()),
        fetchArchivedSessions(),
        searchMode === 'conversations' ? reloadRecentConversations() : Promise.resolve(),
      ]);
    } finally {
      setIsRefreshing(false);
    }
  }, [fetchArchivedSessions, reloadRecentConversations, onRefresh, searchMode]);

  const updateSessionSummary = useCallback(
    // `_projectId` and `_provider` are preserved for compatibility with
    // existing sidebar callback signatures; backend rename only needs sessionId.
    async (_projectId: string, sessionId: string, summary: string, _provider: LLMProvider) => {
      const trimmed = summary.trim();
      if (!trimmed) {
        setActiveRename(null);
        return;
      }
      try {
        const response = await api.renameSession(sessionId, trimmed);
        if (response.ok) {
          // onRefresh reloads projects, not the recents feed, so a row renamed
          // from the Conversations list kept its old title until the next fetch.
          // Patching in place also preserves the pages already loaded past the
          // first, which refetching page zero would discard.
          setRecentConversations((previous) => previous.map((conversation) => (
            conversation.sessionId === sessionId
              ? { ...conversation, sessionTitle: trimmed }
              : conversation
          )));
          await onRefresh();
        } else {
          console.error('[Sidebar] Failed to rename session:', response.status);
          alert(t('messages.renameSessionFailed'));
        }
      } catch (error) {
        console.error('[Sidebar] Error renaming session:', error);
        alert(t('messages.renameSessionError'));
      } finally {
        setActiveRename(null);
      }
    },
    [onRefresh, t],
  );

  /**
   * Branches a session and opens the copy.
   *
   * The new row arrives over the websocket as a `session_upserted`, so nothing
   * is refetched here — the sidebar already has it by the time this navigates.
   */
  const forkSession = useCallback(
    async (session: SessionWithProvider) => {
      try {
        const response = await api.forkSession(session.id);
        const payload = await response.json();
        const forkedSessionId = payload?.data?.sessionId;
        if (!response.ok || typeof forkedSessionId !== 'string') {
          throw new Error(payload?.message || `HTTP ${response.status}`);
        }

        onSessionSelect({
          id: forkedSessionId,
          summary: payload.data.sessionName,
          __provider: session.__provider,
          __projectId: session.__projectId,
        } as ProjectSession);
      } catch (error) {
        console.error('[Sidebar] Error forking session:', error);
        alert(t('messages.forkSessionError'));
      }
    },
    [onSessionSelect, t],
  );

  const collapseSidebar = useCallback(() => {
    setSidebarVisible(false);
  }, [setSidebarVisible]);

  const expandSidebar = useCallback(() => {
    setSidebarVisible(true);
  }, [setSidebarVisible]);

  // Wrapped rather than reset from an effect: leaving the Projects tab hides the
  // ticked rows, and a selection left behind would come back with the tab.
  const changeSearchMode = useCallback((mode: SidebarSearchMode) => {
    setSessionSelection(null);
    setSearchMode(mode);
  }, []);

  return {
    isSidebarCollapsed,
    isProjectExpanded,
    activeRename,
    showNewProject,
    initialSessionsLoaded,
    currentTime,
    isRefreshing,
    searchFilter,
    deletingProjects,
    loadingMoreProjects,
    pendingDeletion,
    showVersionModal,
    filteredProjects,
    runningSessionsCount,
    archivedProjects: filteredArchivedProjects,
    archivedSessions: filteredArchivedSessions,
    archivedSessionsCount: archivedProjects.length + archivedSessions.length,
    isArchivedSessionsLoading,
    recentConversations: recentConversationsWithCurrentMetadata,
    recentConversationsTotal,
    recentConversationsHasMore,
    isRecentConversationsLoading,
    isLoadingMoreRecentConversations,
    recentConversationsError,
    reloadRecentConversations,
    loadMoreRecentConversations,
    toggleProject,
    handleSessionClick,
    forkSession,
    toggleStarProject,
    isProjectStarred,
    getProjectSessions,
    loadMoreSessionsForProject,
    startEditingProject,
    startEditingSession,
    updateRenameDraft,
    cancelRename,
    saveProjectName,
    showDeleteSessionConfirmation,
    confirmDeleteSession,
    sessionSelection,
    setProjectSessionSelection,
    toggleSessionSelected,
    cancelSessionSelection,
    showDeleteSelectedSessionsConfirmation,
    confirmDeleteSessions,
    requestProjectDelete,
    confirmDeleteProject,
    handleProjectSelect,
    openArchivedSession,
    restoreArchivedProject,
    restoreArchivedSession,
    refreshProjects,
    updateSessionSummary,
    collapseSidebar,
    expandSidebar,
    setShowNewProject,
    searchMode,
    setSearchMode: changeSearchMode,
    conversationResults,
    isSearching,
    searchProgress,
    clearConversationResults: useCallback(() => {
      searchSeqRef.current += 1;
      if (eventSourceRef.current) {
        eventSourceRef.current.close();
        eventSourceRef.current = null;
      }
      setIsSearching(false);
      setSearchProgress(null);
      setConversationResults(null);
    }, []),
    setSearchFilter,
    setPendingDeletion,
    setShowVersionModal,
  };
}
