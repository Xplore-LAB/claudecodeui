import { useId, useRef, useState } from 'react';
import { createPortal } from 'react-dom';
import { ExternalLink, FolderOpen, Loader2, Plus, RefreshCw } from 'lucide-react';
import { useTranslation } from 'react-i18next';

import { ProjectCreationWizard } from '@/modules/project-creation-wizard';
import type { Project, WorkspaceConversationAgent, WorkspaceTerminalAgent } from '@/shared/types';
import { Button, Dialog, DialogContent, DialogTitle } from '@/shared/ui';

// Links are fixed here so a private agent label or configuration cannot supply a navigation target.
const AGENT_GUIDES: Record<string, string> = {
  agy: 'https://antigravity.google/docs/ide/extensions/acp/',
  gemini: 'https://geminicli.com/docs/cli/acp-mode/',
  copilot: 'https://docs.github.com/en/copilot/reference/copilot-cli-reference/acp-server',
  kimi: 'https://moonshotai.github.io/kimi-code/en/reference/kimi-acp.html',
  qwen: 'https://qwenlm.github.io/qwen-code-docs/en/users/qwen-serve-sessions/',
  kiro: 'https://kiro.dev/docs/cli/acp/',
  hermes: 'https://github.com/NousResearch/hermes-agent/blob/main/apps/docs/content/en/user-guide/features/acp.md',
  openclaw: 'https://docs.openclaw.ai/cli/acp',
};

type WorkspaceSwitcherProps = {
  missingAgents: WorkspaceTerminalAgent[];
  agentCheck: 'loading' | 'ready' | 'failed';
  refreshAgents: () => void;
  projects: Project[];
  agents: WorkspaceConversationAgent[];
  selectedProject: Project | null;
  preferredAgentId: string;
  compact?: boolean;
  onOpenWorkspace: (project: Project, agent: WorkspaceConversationAgent, startNew: boolean) => Promise<boolean>;
  onProjectsRefresh: () => void;
};

/** Lets WorkspaceMain switch the project directory and the conversation agent together. */
export default function WorkspaceSwitcher(props: WorkspaceSwitcherProps) {
  const { t } = useTranslation();
  // Fresh form selections follow the active project whenever the picker reopens.
  const [open, setOpen] = useState(false);
  const triggerRef = useRef<HTMLButtonElement>(null);
  const close = () => {
    setOpen(false);
    requestAnimationFrame(() => triggerRef.current?.focus());
  };

  return (
    <>
      <Button ref={triggerRef} type="button" variant="ghost" size="sm" onClick={() => setOpen(true)}
        aria-label={t('workspaceSwitch.title')} title={t('workspaceSwitch.title')} aria-haspopup="dialog" aria-expanded={open}
        className={props.compact ? 'size-9 shrink-0 px-0' : 'shrink-0'}>
        <FolderOpen className="size-4" aria-hidden />
        {!props.compact && t('workspaceSwitch.workspace')}
      </Button>
      {open && <WorkspaceSwitchForm {...props} onClose={close} />}
    </>
  );
}

function WorkspaceSwitchForm({ projects, agents, missingAgents, agentCheck, refreshAgents, selectedProject, preferredAgentId, onOpenWorkspace,
  onProjectsRefresh, onClose }: WorkspaceSwitcherProps & { onClose: () => void }) {
  const { t } = useTranslation();
  const directoryFieldId = useId();
  const agentFieldId = useId();
  // The picker keeps a draft directory and agent until the user opens them.
  const [projectId, setProjectId] = useState(selectedProject?.projectId ?? projects[0]?.projectId ?? '');
  // Preserves the chosen agent if the user adds a project directory first.
  const [agentId, setAgentId] = useState(() => agents.some((item) => item.id === preferredAgentId) ? preferredAgentId : agents[0]?.id);
  // Opening the existing project wizard releases this dialog's focus trap.
  const [addingProject, setAddingProject] = useState(false);
  // Holds the new project while the server refresh has yet to reach the project list.
  const [createdProject, setCreatedProject] = useState<Project | null>(null);
  // Prevents duplicate switches while the target session is resolved or allocated.
  const [pending, setPending] = useState(false);
  // Keeps a failed selection visible for retry.
  const [error, setError] = useState('');
  const pendingRef = useRef(false);
  const choices = [...projects];
  for (const candidate of [selectedProject, createdProject]) {
    if (candidate && !choices.some((project) => project.projectId === candidate.projectId)) choices.push(candidate);
  }
  const projectOptions = choices.filter((project) => !project.isArchived && (project.fullPath || project.path));
  const project = projectOptions.find((candidate) => candidate.projectId === projectId) ?? projectOptions[0];
  // Never replace an explicit choice with another provider if it disappears during refresh.
  const agent = agentId ? agents.find((candidate) => candidate.id === agentId) : agents[0];
  const checking = agentCheck === 'loading';

  const selectWorkspace = async (startNew: boolean) => {
    if (!project || !agent || checking || pendingRef.current) return;
    pendingRef.current = true;
    setPending(true);
    setError('');
    try {
      if (await onOpenWorkspace(project, agent, startNew)) onClose();
    } catch {
      setError(t('workspaceSwitch.openFailed', { agent: agent.label, project: project.displayName }));
    } finally {
      pendingRef.current = false;
      setPending(false);
    }
  };

  if (addingProject) {
    return createPortal(
      <ProjectCreationWizard onClose={() => setAddingProject(false)} onProjectCreated={(data) => {
        onProjectsRefresh();
        const fullPath = data?.fullPath ?? data?.path;
        if (typeof data?.projectId !== 'string' || typeof fullPath !== 'string' || !fullPath || data.isArchived === true) return;
        setCreatedProject({ projectId: data.projectId, fullPath, path: fullPath,
          displayName: typeof data.displayName === 'string' ? data.displayName : fullPath });
        setProjectId(data.projectId);
      }} />,
      document.body,
    );
  }

  const fieldClass = 'h-10 w-full rounded-md border border-input bg-background px-3 text-sm text-foreground focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring';
  return (
    <Dialog open onOpenChange={(next) => { if (!next && !pendingRef.current) onClose(); }}>
      <DialogContent aria-label={t('workspaceSwitch.title')} className="max-h-[calc(100dvh-2rem)] w-[calc(100%-2rem)] max-w-md overflow-y-auto p-5 sm:p-6">
        <DialogTitle className="not-sr-only text-lg font-semibold">{t('workspaceSwitch.title')}</DialogTitle>
        <div className="mt-4 space-y-4">
          <div className="space-y-2">
            <label htmlFor={directoryFieldId} className="block text-sm font-medium">{t('workspaceSwitch.directory')}</label>
            <select id={directoryFieldId} className={fieldClass} value={project?.projectId ?? ''} disabled={pending || projectOptions.length === 0}
              onChange={(event) => setProjectId(event.target.value)}>
              {projectOptions.length === 0 && <option value="">{t('workspaceSwitch.noDirectories')}</option>}
              {projectOptions.map((option) => <option key={option.projectId} value={option.projectId}>{option.displayName}</option>)}
            </select>
            {project && <p className="break-all font-mono text-xs text-muted-foreground">{project.fullPath || project.path}</p>}
            <Button type="button" variant="ghost" size="sm" disabled={pending} onClick={() => setAddingProject(true)} className="px-0 text-muted-foreground">
              <Plus className="size-4" aria-hidden />{t('workspaceSwitch.addDirectory')}
            </Button>
          </div>
          <div className="space-y-2">
            <div className="flex items-center justify-between gap-2">
              <label htmlFor={agentFieldId} className="text-sm font-medium">Agent</label>
              <button type="button" className="inline-flex min-h-9 items-center gap-1.5 rounded-md px-2 text-xs text-muted-foreground hover:bg-muted hover:text-foreground disabled:opacity-60"
                disabled={checking || pending} onClick={refreshAgents}>
                <RefreshCw aria-hidden className={checking ? 'size-3.5 motion-safe:animate-spin' : 'size-3.5'} />
                {t(checking ? 'workspaceSwitch.checking' : 'workspaceSwitch.refresh')}
              </button>
            </div>
            <select id={agentFieldId} className={fieldClass} value={agent?.id ?? ''} disabled={checking || pending || agents.length === 0}
              onChange={(event) => setAgentId(event.target.value)}>
              {!agent && <option value="" disabled>{t(checking ? 'workspaceSwitch.checking' : agents.length ? 'workspaceSwitch.chooseAgent' : 'workspaceSwitch.noAgents')}</option>}
              {agents.map((option) => <option key={option.id} value={option.id}>{option.label}</option>)}
            </select>
            {agentCheck === 'failed' && <p role="alert" className="text-sm text-destructive">{t('workspaceSwitch.checkFailed')}</p>}
            {agent?.id === 'openclaw' && <p className="text-xs text-muted-foreground">{t('workspaceSwitch.gateway')}</p>}
            {missingAgents.length > 0 && (
              <details className="text-sm">
                <summary className="cursor-pointer rounded-md py-2 text-muted-foreground hover:text-foreground">
                  {t('workspaceSwitch.missing', { count: missingAgents.length })}
                </summary>
                <p className="mb-2 text-xs leading-relaxed text-muted-foreground">{t('workspaceSwitch.installHelp')}</p>
                <div className="grid grid-cols-1 gap-1 min-[375px]:grid-cols-2">
                  {missingAgents.filter((item) => Object.prototype.hasOwnProperty.call(AGENT_GUIDES, item.id)).map((item) => (
                    <a key={item.id} href={AGENT_GUIDES[item.id]} target="_blank" rel="noopener noreferrer"
                      className="flex min-h-10 items-center justify-between gap-1 rounded-md border border-border px-2 text-xs hover:bg-muted">
                      {item.label}<ExternalLink className="size-3.5 shrink-0 text-muted-foreground" aria-hidden />
                    </a>
                  ))}
                </div>
              </details>
            )}
          </div>
        </div>
        {error && <p role="alert" className="mt-3 text-sm text-destructive">{error}</p>}
        <div className="mt-5 flex flex-wrap justify-end gap-2">
          <Button type="button" variant="outline" disabled={!project || !agent || pending || checking} onClick={() => void selectWorkspace(true)}>
            {t('workspaceSwitch.newConversation')}
          </Button>
          <Button type="button" disabled={!project || !agent || pending || checking} onClick={() => void selectWorkspace(false)}>
            {pending && <Loader2 className="size-4 animate-spin motion-reduce:animate-none" aria-hidden />}
            {t('workspaceSwitch.open')}
          </Button>
        </div>
      </DialogContent>
    </Dialog>
  );
}
