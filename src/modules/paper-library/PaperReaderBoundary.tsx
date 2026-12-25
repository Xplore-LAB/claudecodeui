import type { ReactNode } from 'react';
import { ErrorBoundary } from 'react-error-boundary';
import { useTranslation } from 'react-i18next';

/** Keeps a failed reader chunk or render contained inside the citation preview. */
export function PaperReaderBoundary({ children }: { children: ReactNode }) {
  const { t } = useTranslation();
  return <ErrorBoundary fallbackRender={() => (
    <div role="alert" className="space-y-2 p-3 text-sm">
      <p>{t('papers.readerUnavailable')}</p>
      <button type="button" className="rounded border border-border px-2 py-1"
        onClick={() => window.location.reload()}>{t('papers.refreshWorkspace')}</button>
    </div>
  )}>
    {children}
  </ErrorBoundary>;
}
