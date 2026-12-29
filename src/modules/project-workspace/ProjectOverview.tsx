import { useEffect, useState } from 'react';
import { useTranslation } from 'react-i18next';
import { ArrowUpRight, BookOpen, ChartNoAxesCombined, ChevronDown, FlaskConical, PenLine, FileText, FolderOpen, GitBranch, MessageSquare, Pin, Plus, Save, Trash2 } from 'lucide-react';

import { api, ApiRequestError, readApiJson } from '@/shared/api';
import type { Project, ProjectPlan } from '@/shared/types';
import { useServerHealth } from '@/shared/hooks/useServerHealth';
import { HostPanelButton } from '@/modules/host-panel';
import { useProjectActivity } from '@/shared/context/SessionProtectionContext';
import { createUuid } from '@/shared/utils';

type ProjectOverviewProps = {
  project: Project;
  onNewSession: () => void;
  onOpenSession: (id: string) => void;
  onOpenFiles: () => void;
  onOpenGit: () => void;
  onOpenFile: (path: string) => void;
  onOpenPapers?: () => void;
  onStartResearch?: (draft: string) => void;
};

/** Used by WorkspaceMain as the folder-backed project landing page and persistent planning workspace. */
export default function ProjectOverview({ project, onNewSession, onOpenSession, onOpenFiles, onOpenGit, onOpenFile, onOpenPapers, onStartResearch }: ProjectOverviewProps) {
  const { hostPanel } = useServerHealth();
  const { t } = useTranslation();
  // The editable server-backed plan stays mounted across workspace tabs.
  const [plan, setPlan] = useState<ProjectPlan | null>(null);
  // Distinguishes local edits from the last successful server save.
  const [dirty, setDirty] = useState(false);
  // Holds a new task until the user adds it to the editable plan.
  const [taskTitle, setTaskTitle] = useState('');
  // Keeps the next project-relative reference path ready for the add-reference form.
  const [referencePath, setReferencePath] = useState('');
  // Keeps a human-readable label for the next pinned project reference.
  const [referenceTitle, setReferenceTitle] = useState('');
  // Prevents concurrent saves and edits while a revision is being committed.
  const [saving, setSaving] = useState(false);
  // Surfaces load failures and conflicts while preserving unsaved text.
  const [error, setError] = useState('');
  // Lets a failed initial load be retried without changing projects.
  const [loadAttempt, setLoadAttempt] = useState(0);
  // A conflict needs an explicit reload, so another device's plan is never silently overwritten.
  const [conflict, setConflict] = useState(false);

  useEffect(() => {
    let cancelled = false;
    setError('');
    void api.projectPlan(project.projectId).then((response) => readApiJson<{ data: { plan: ProjectPlan } }>(response))
      .then((body) => { if (!cancelled) { setPlan(body.data.plan); setDirty(false); } })
      .catch((failure: unknown) => { if (!cancelled) setError(failure instanceof Error ? failure.message : String(failure)); });
    return () => { cancelled = true; };
  }, [project.projectId, loadAttempt]);

  const edit = (update: Partial<ProjectPlan>) => {
    setPlan((current) => current ? { ...current, ...update } : current);
    setDirty(true);
  };
  const save = async () => {
    if (!plan || saving) return;
    setSaving(true); setError('');
    try {
      const response = await api.saveProjectPlan(project.projectId, plan);
      const body = await readApiJson<{ data: { plan: ProjectPlan } }>(response);
      setPlan(body.data.plan); setDirty(false); setConflict(false);
    } catch (failure) {
      const isConflict = failure instanceof ApiRequestError && failure.status === 409;
      setConflict(isConflict);
      setError(isConflict ? t('projectOverview.conflict') : failure instanceof Error ? failure.message : String(failure));
    } finally { setSaving(false); }
  };
  const addTask = () => {
    if (!plan || !taskTitle.trim() || plan.tasks.length >= 200) return;
    edit({ tasks: [...plan.tasks, { id: createUuid(), title: taskTitle.trim(), status: 'todo' }] });
    setTaskTitle('');
  };
  const addReference = () => {
    const path = referencePath.trim().replace(/^\.\//, '');
    const title = referenceTitle.trim() || path.split('/').at(-1) || '';
    if (!plan || !path || path.startsWith('/') || path.split('/').some((part) => !part || part === '..')
      || (plan.pinnedReferences?.length ?? 0) >= 50) return;
    edit({ pinnedReferences: [...(plan.pinnedReferences ?? []), { id: createUuid(), title, path }] });
    setReferencePath('');
    setReferenceTitle('');
  };
  const completed = plan?.tasks.filter((task) => task.status === 'done').length ?? 0;
  const doing = plan?.tasks.filter((task) => task.status === 'doing').length ?? 0;
  const sessions = project.sessions ?? [];
  const { focus, busy, states } = useProjectActivity();
  const local = focus.filter(item => item.projectPath === (project.fullPath || project.path));
  const counts = new Map(local.map(item => [item.id, item.queued]));
  const loaded = new Set(sessions.map(session => session.id));
  const rows = [...sessions, ...local.filter(item => !loaded.has(item.id)).map(item => ({
    id: item.id, summary: item.summary, title: '', name: '', __provider: item.provider, provider: item.provider, recentTopic: '',
  }))];
  const rank = (id: string) => states.get(id) === 'action_required' ? 0 : busy?.has(id) ? 1 : counts.get(id) ? 2 : 3;
  const active = rows.filter(row => rank(row.id) < 3).sort((a, b) => rank(a.id) - rank(b.id));
  const recent = sessions.filter(row => rank(row.id) === 3);
  const card = 'rounded-xl border border-border bg-card p-4 sm:p-5';
  const button = 'inline-flex items-center justify-center gap-2 rounded-lg border border-border px-3 py-2 text-sm hover:bg-accent disabled:opacity-50';
  const field = 'w-full rounded-lg border border-input bg-background px-3 py-2 text-sm focus:outline-none focus:ring-2 focus:ring-ring';

  return (
    <div className="h-full overflow-y-auto bg-background">
      <div className="mx-auto max-w-4xl space-y-4 p-3 sm:p-7">
        <header className="flex flex-wrap items-start justify-between gap-4">
          <div className="min-w-0 flex-1">
            <h1 className="break-words text-lg font-semibold tracking-tight sm:text-2xl">{project.displayName}</h1>
            <p className="mt-1 truncate font-mono text-xs text-muted-foreground">{project.fullPath || project.path}</p>
          </div>
          <button className="inline-flex items-center gap-2 rounded-lg bg-primary px-4 py-2.5 text-sm font-medium text-primary-foreground hover:opacity-90"
            onClick={onNewSession}><Plus className="h-4 w-4" />{t('projectOverview.newSession')}</button>
        </header>

        <div className="flex flex-wrap gap-2">
          {hostPanel && <HostPanelButton resourcesOnly />}
          <button className={button} onClick={onOpenFiles}><FolderOpen className="h-4 w-4" />{t('projectOverview.files')}</button>
          <button className={button} onClick={onOpenGit}><GitBranch className="h-4 w-4" />{t('projectOverview.git')}</button>
          <span className="inline-flex items-center gap-2 px-2 text-xs text-muted-foreground"><MessageSquare className="h-4 w-4" />
            {t('projectOverview.sessionCount', { count: project.sessionMeta?.total ?? sessions.length })}</span>
        </div>

        {[active, recent.slice(0, 8)].map((group, index) => {
          if (!group.length && (!index || active.length)) return null;
          return <section key={index} className="space-y-2">
            <h2 className="flex items-center gap-2 px-1 text-sm font-semibold">
              {t(index ? 'projectOverview.recent' : 'projectOverview.focus')}
              {!index && <span className="text-xs text-muted-foreground">{active.length}</span>}
            </h2>
            <ul className="divide-y divide-border/70 overflow-hidden rounded-2xl border border-border bg-card">
              {group.map(session => {
                const queued = counts.get(session.id) ?? 0;
                const status = rank(session.id);
                return <li key={session.id}>
                  <button type="button" className="flex min-h-14 w-full items-center gap-3 px-3 py-2 text-left transition-colors hover:bg-accent active:bg-accent sm:px-4 sm:py-3"
                    onClick={() => onOpenSession(session.id)}>
                    {status === 3 ? <MessageSquare aria-hidden className="size-4 shrink-0 text-muted-foreground" />
                      : <span aria-hidden className={`size-2 shrink-0 rounded-full ${status === 0 ? 'bg-amber-500' : status === 1 ? 'bg-emerald-500' : 'bg-muted-foreground'}`} />}
                    <span className="min-w-0 flex-1">
                      <span className="block truncate text-sm font-medium">{session.summary || session.title || session.name || t('projectOverview.unnamed')}</span>
                      <span className="mt-0.5 block truncate text-xs text-muted-foreground">{session.recentTopic || session.__provider || session.provider || ''}</span>
                    </span>
                    {status < 3 && <span className="flex shrink-0 flex-col items-end gap-1 text-xs">
                      <span className={status === 0 ? 'font-medium text-amber-700 dark:text-amber-400' : 'text-muted-foreground'}>
                        {t(status === 0 ? 'projectOverview.attention' : status === 1 ? 'projectOverview.running' : 'projectOverview.standby')}
                      </span>
                      {queued > 0 && <span className="font-medium text-primary">{t('projectOverview.queued', { count: queued })}</span>}
                    </span>}
                    <ArrowUpRight aria-hidden className="size-4 shrink-0 text-muted-foreground" />
                  </button>
                </li>;
              })}
            </ul>
            {!group.length && <p className="text-sm text-muted-foreground">{t('projectOverview.emptySessions')}</p>}
            {index > 0 && (project.sessionMeta?.hasMore || recent.length > 8) && <p className="text-xs text-muted-foreground">{t('projectOverview.moreSessions')}</p>}
          </section>;
        })}

        <details className="group space-y-4">
          <summary className="flex min-h-12 cursor-pointer list-none items-center gap-2 rounded-xl px-2 text-sm font-medium hover:bg-accent [&::-webkit-details-marker]:hidden">
            <ChevronDown className="size-4 -rotate-90 transition-transform group-open:rotate-0 motion-reduce:transition-none" />
            {t('projectOverview.tools')}
            {dirty && <span className="text-xs text-muted-foreground">{t('projectOverview.unsaved')}</span>}
          </summary>
        {onOpenPapers && onStartResearch && (
          <section aria-labelledby="research-workflow" className="space-y-3">
            <h2 id="research-workflow" className="text-lg font-semibold">{t('projectOverview.research.title', { defaultValue: 'Research workspace' })}</h2>
            <div className="grid gap-2 sm:grid-cols-2 xl:grid-cols-4">
              {[
                { id: 'literature', icon: BookOpen, title: 'Read literature', hint: 'PDFs, evidence notes and review matrices' },
                { id: 'experiment', icon: FlaskConical, title: 'Run experiments', hint: 'Design, run and record reproducible experiments', draft: 'Help me design or run an experiment in this project. Identify the hypothesis, controls, metrics and available data. Record the code, configuration and outputs needed to reproduce the result.\n\nMy task: ' },
                { id: 'writing', icon: PenLine, title: 'Write a paper', hint: 'Outline, draft and check citations', draft: 'Help me work on the manuscript in this project. Locate the current draft and relevant evidence. Tie claims to verified results and sources, and flag evidence gaps.\n\nSection or task: ' },
                { id: 'figures', icon: ChartNoAxesCombined, title: 'Make figures', hint: 'Generate figures from data and keep the plotting script', draft: 'Help me make a publication figure from this project’s results. Locate the source data, use labeled axes and units, and keep the plotting script with the exported figure.\n\nFigure or data: ' },
              ].map(({ id, icon: Icon, title, hint, draft }) => (
                <button key={id} type="button" className="flex items-start gap-3 rounded-xl border border-border bg-card p-3 text-left hover:border-primary/40 hover:bg-accent focus-visible:outline focus-visible:outline-2 focus-visible:outline-primary"
                  onClick={() => draft ? onStartResearch(t(`projectOverview.research.${id}.draft`, { defaultValue: draft })) : onOpenPapers()}>
                  <Icon aria-hidden className="mt-0.5 size-5 shrink-0 text-foreground" />
                  <span>
                    <span className="block text-sm font-semibold">{t(`projectOverview.research.${id}.title`, { defaultValue: title })}</span>
                    <span className="mt-1 block text-xs text-muted-foreground">{t(`projectOverview.research.${id}.hint`, { defaultValue: hint })}</span>
                  </span>
                </button>
              ))}
            </div>
          </section>
        )}

          <section className={card} aria-label={t('projectOverview.plan')}>
            <div className="mb-4 flex items-center justify-between gap-3">
              <div><h2 className="font-semibold">{t('projectOverview.plan')}</h2>
                <p role="status" className="mt-1 text-xs text-muted-foreground">{dirty ? t('projectOverview.unsaved') : plan?.updatedAt ? t('projectOverview.saved') : t('projectOverview.planHint')}</p></div>
              <button className={button} onClick={() => void save()} disabled={!plan || !dirty || saving}><Save className="h-4 w-4" />
                {saving ? t('projectOverview.saving') : t('projectOverview.save')}</button>
            </div>
            {error && <div role="alert" className="mb-4 rounded-lg border border-destructive/30 bg-destructive/5 p-3 text-sm text-destructive">
              {error}{!plan && <button className={`${button} ml-2`} onClick={() => setLoadAttempt((value) => value + 1)}>{t('projectOverview.retry')}</button>}
              {conflict && <button className={`${button} mt-2`} onClick={() => { setPlan(null); setConflict(false); setLoadAttempt((value) => value + 1); }}>{t('projectOverview.reload')}</button>}
            </div>}
            {!plan ? <p className="text-sm text-muted-foreground">{error ? t('projectOverview.loadFailed') : t('projectOverview.loading')}</p> : (
              <fieldset disabled={saving} className="space-y-5">
                <label className="block space-y-2 text-sm font-medium">{t('projectOverview.goal')}
                  <textarea className={`${field} mt-2 min-h-24 resize-y font-normal`} value={plan.goal} maxLength={10000}
                    placeholder={t('projectOverview.goalPlaceholder')} onChange={(event) => edit({ goal: event.target.value })} /></label>
                <div>
                  <div className="mb-3 flex items-center justify-between text-sm"><h3 className="font-medium">{t('projectOverview.tasks')}</h3>
                    <span className="text-xs text-muted-foreground">{t('projectOverview.progress', { done: completed, count: plan.tasks.length, doing })}</span></div>
                  {plan.tasks.length > 0 && <div className="mb-3 h-1.5 overflow-hidden rounded-full bg-muted"><div className="h-full bg-emerald-500 transition-all" style={{ width: `${completed / plan.tasks.length * 100}%` }} /></div>}
                  <ul className="space-y-2">
                    {plan.tasks.map((task) => <li key={task.id} className="flex items-center gap-2 rounded-lg border border-border p-2">
                      <select aria-label={`${t('projectOverview.status')}: ${task.title}`} value={task.status} className="max-w-28 rounded-md border border-input bg-background px-1 py-1 text-xs"
                        onChange={(event) => edit({ tasks: plan.tasks.map((item) => item.id === task.id ? { ...item, status: event.target.value as 'todo' | 'doing' | 'done' } : item) })}>
                        {(['todo', 'doing', 'done'] as const).map((status) => <option key={status} value={status}>{t(`projectOverview.${status}`)}</option>)}
                      </select>
                      <input aria-label={t('projectOverview.taskTitle')} className={`min-w-0 flex-1 bg-transparent text-sm outline-none ${task.status === 'done' ? 'text-muted-foreground line-through' : ''}`}
                        value={task.title} maxLength={1000} onChange={(event) => edit({ tasks: plan.tasks.map((item) => item.id === task.id ? { ...item, title: event.target.value } : item) })} />
                      <button aria-label={`${t('projectOverview.remove')}: ${task.title}`} className="rounded p-1.5 text-muted-foreground hover:text-destructive"
                        onClick={() => edit({ tasks: plan.tasks.filter((item) => item.id !== task.id) })}><Trash2 className="h-3.5 w-3.5" /></button>
                    </li>)}
                  </ul>
                  {plan.tasks.length === 0 && <p className="mb-3 rounded-lg bg-muted/40 p-3 text-sm text-muted-foreground">{t('projectOverview.emptyTasks')}</p>}
                  <form className="mt-3 flex gap-2" onSubmit={(event) => { event.preventDefault(); addTask(); }}>
                    <input aria-label={t('projectOverview.newTask')} className={field} value={taskTitle} maxLength={1000}
                      placeholder={t('projectOverview.taskPlaceholder')} onChange={(event) => setTaskTitle(event.target.value)} />
                    <button type="submit" className={button} disabled={!taskTitle.trim() || plan.tasks.length >= 200}><Plus className="h-4 w-4" /><span className="sr-only">{t('projectOverview.add')}</span></button>
                  </form>
                </div>
                <label className="block text-sm font-medium">{t('projectOverview.notes')}
                  <textarea className={`${field} mt-2 min-h-24 resize-y font-normal`} value={plan.notes} maxLength={20000}
                    placeholder={t('projectOverview.notesPlaceholder')} onChange={(event) => edit({ notes: event.target.value })} /></label>
                <section className="space-y-3" aria-label={t('projectOverview.pinnedReferences')}>
                  <div><h3 className="flex items-center gap-2 text-sm font-medium"><Pin className="h-4 w-4" />{t('projectOverview.pinnedReferences')}</h3>
                    <p className="mt-1 text-xs text-muted-foreground">{t('projectOverview.pinnedReferencesHint')}</p></div>
                  {(plan.pinnedReferences ?? []).length > 0 && <ul className="space-y-2">
                    {(plan.pinnedReferences ?? []).map((reference) => <li key={reference.id} className="flex items-center gap-2 rounded-lg border border-border p-2">
                      <FileText className="h-4 w-4 shrink-0 text-muted-foreground" />
                      <button className="min-w-0 flex-1 text-left" onClick={() => onOpenFile(reference.path)}>
                        <span className="block truncate text-sm font-medium text-primary hover:underline">{reference.title}</span>
                        <span className="block truncate font-mono text-xs text-muted-foreground">{reference.path}</span>
                      </button>
                      <button aria-label={`${t('projectOverview.remove')}: ${reference.title}`} className="rounded p-1.5 text-muted-foreground hover:text-destructive"
                        onClick={() => edit({ pinnedReferences: (plan.pinnedReferences ?? []).filter((item) => item.id !== reference.id) })}>
                        <Trash2 className="h-3.5 w-3.5" /></button>
                    </li>)}
                  </ul>}
                  <form className="grid gap-2 sm:grid-cols-[minmax(0,1fr)_minmax(0,1.5fr)_auto]" onSubmit={(event) => { event.preventDefault(); addReference(); }}>
                    <input aria-label={t('projectOverview.referenceTitle')} className={field} value={referenceTitle} maxLength={200}
                      placeholder={t('projectOverview.referenceTitlePlaceholder')} onChange={(event) => setReferenceTitle(event.target.value)} />
                    <input aria-label={t('projectOverview.referencePath')} className={field} value={referencePath} maxLength={1000}
                      placeholder={t('projectOverview.referencePathPlaceholder')} onChange={(event) => setReferencePath(event.target.value)} />
                    <button type="submit" className={button} disabled={!plan || !referencePath.trim() || saving || (plan.pinnedReferences?.length ?? 0) >= 50}>
                      <Pin className="h-4 w-4" /><span>{t('projectOverview.pinReference')}</span></button>
                  </form>
                </section>
              </fieldset>
            )}
          </section>

        </details>
      </div>
    </div>
  );
}
