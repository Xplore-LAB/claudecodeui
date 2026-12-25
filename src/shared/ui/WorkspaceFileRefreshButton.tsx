import { RefreshCw } from 'lucide-react';
import { useTranslation } from 'react-i18next';

/** Used by code-editor and paper-library to reload the open file independently of the folder listing. */
export function WorkspaceFileRefreshButton({ onRefresh, disabled }: {
  onRefresh: () => void;
  disabled?: boolean;
}) {
  const { t } = useTranslation();
  const label = t('fileTree.refreshContent', 'Refresh file');
  return (
    <button type="button" onClick={onRefresh} title={label} aria-label={label} disabled={disabled}
      className="inline-flex size-8 shrink-0 items-center justify-center rounded-md text-muted-foreground hover:bg-muted hover:text-foreground disabled:cursor-not-allowed disabled:opacity-40">
      <RefreshCw className="size-4" aria-hidden />
    </button>
  );
}
