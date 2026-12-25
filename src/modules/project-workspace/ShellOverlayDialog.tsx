import { Suspense, lazy, useEffect } from 'react';
import { createPortal } from 'react-dom';
import { useTranslation } from 'react-i18next';
import { Terminal, X } from 'lucide-react';

import type { Project } from '@/shared/types';

const StandaloneShell = lazy(() =>
  import('@/modules/standalone-shell').then((module) => ({ default: module.StandaloneShell })),
);

type ShellOverlayDialogProps = {
  open: boolean;
  project: Project;
  onClose: () => void;
};

/** Used by WorkspaceMain to float the plain shell terminal above the active workspace like RemoteBrowserDialog. */
export default function ShellOverlayDialog({ open, project, onClose }: ShellOverlayDialogProps) {
  const { t } = useTranslation('common');

  useEffect(() => {
    if (!open) return;
    const prevOverflow = document.body.style.overflow;
    document.body.style.overflow = 'hidden';
    return () => {
      document.body.style.overflow = prevOverflow;
    };
  }, [open]);

  if (!open) return null;

  const label = t('tabs.shell');
  const projectLabel = [project.displayName, project.name, project.fullPath, project.path].find(
    (value): value is string => typeof value === 'string' && value.trim().length > 0,
  );

  return createPortal(
    <div className="fixed inset-0 z-[200]">
      <div
        className="motion-overlay-enter fixed inset-0 bg-black/50 backdrop-blur-sm"
        onClick={onClose}
        aria-hidden
      />
      <div
        role="dialog"
        aria-modal="true"
        aria-label={label}
        className="motion-dialog-enter fixed left-1/2 top-1/2 z-[200] flex h-dvh w-screen max-w-none -translate-x-1/2 -translate-y-1/2 flex-col overflow-hidden rounded-none border bg-popover text-popover-foreground shadow-lg lg:h-[92dvh] lg:w-[94vw] lg:rounded-xl"
      >
        <div
          className="flex shrink-0 items-center justify-between gap-2 border-b border-border/60 bg-background px-3 py-1.5"
          style={{ paddingTop: 'max(6px, env(safe-area-inset-top, 0px))' }}
        >
          <div className="flex min-w-0 items-center gap-2">
            <Terminal aria-hidden="true" className="h-4 w-4 shrink-0 text-muted-foreground" />
            <h2 className="shrink-0 text-sm font-medium text-foreground">{label}</h2>
            {projectLabel && (
              <span className="min-w-0 truncate text-xs text-muted-foreground">{projectLabel}</span>
            )}
          </div>
          <button
            type="button"
            aria-label={t('buttons.close')}
            onClick={onClose}
            className="flex h-9 w-9 shrink-0 items-center justify-center rounded-md text-muted-foreground hover:bg-muted hover:text-foreground"
          >
            <X aria-hidden="true" className="h-5 w-5" />
          </button>
        </div>
        <div className="min-h-0 flex-1 overflow-hidden">
          <Suspense fallback={null}>
            <StandaloneShell
              project={project}
              isPlainShell
              showHeader={false}
              isActive={open}
            />
          </Suspense>
        </div>
      </div>
    </div>,
    document.body,
  );
}
