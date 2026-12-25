import { useEffect, useState, type MouseEvent } from 'react';
import { FileText, Pin } from 'lucide-react';
import { useTranslation } from 'react-i18next';

import { api, readApiJson } from '@/shared/api';
import type { ProjectPlan } from '@/shared/types';

type PinnedReferencesMenuProps = {
  projectId: string;
  onOpenFile: (path: string) => void;
};

/** Keeps project-pinned files one click away while the user is in a conversation. */
export default function PinnedReferencesMenu({ projectId, onOpenFile }: PinnedReferencesMenuProps) {
  const { t } = useTranslation();
  const [references, setReferences] = useState<NonNullable<ProjectPlan['pinnedReferences']>>([]);

  useEffect(() => {
    let cancelled = false;
    void api.projectPlan(projectId)
      .then((response) => readApiJson<{ data: { plan: ProjectPlan } }>(response))
      .then(({ data }) => { if (!cancelled) setReferences(data.plan.pinnedReferences ?? []); })
      .catch(() => { if (!cancelled) setReferences([]); });
    return () => { cancelled = true; };
  }, [projectId]);

  if (!references.length) return null;

  const openReference = (event: MouseEvent<HTMLButtonElement>, path: string) => {
    event.currentTarget.closest('details')?.removeAttribute('open');
    onOpenFile(path);
  };

  return (
    <details className="group relative shrink-0">
      <summary aria-label={t('projectOverview.openPinnedReferences')} title={t('projectOverview.openPinnedReferences')}
        className="flex h-9 cursor-pointer list-none items-center gap-1.5 rounded-md border border-border/70 px-2 text-sm text-muted-foreground hover:bg-accent hover:text-foreground [&::-webkit-details-marker]:hidden">
        <Pin className="h-4 w-4" aria-hidden />
        <span className="hidden md:inline">{t('projectOverview.pinnedReferences')}</span>
      </summary>
      <div className="absolute right-0 top-full z-50 mt-1 min-w-56 max-w-80 overflow-hidden rounded-lg border border-border bg-background p-1 shadow-xl">
        <div className="px-2 py-1.5 text-xs font-medium text-muted-foreground">{t('projectOverview.pinnedReferences')}</div>
        {references.map((reference) => (
          <button key={reference.id} type="button" onClick={(event) => openReference(event, reference.path)}
            className="flex w-full min-w-0 items-center gap-2 rounded-md px-2 py-2 text-left text-sm hover:bg-accent">
            <FileText className="h-4 w-4 shrink-0 text-muted-foreground" aria-hidden />
            <span className="min-w-0 flex-1 truncate">{reference.title}</span>
          </button>
        ))}
      </div>
    </details>
  );
}
