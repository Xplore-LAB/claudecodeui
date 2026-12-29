import { ExternalLink } from 'lucide-react';
import { useId } from 'react';
import { useTranslation } from 'react-i18next';
import ReactMarkdown from 'react-markdown';

import type { ReleaseInfo } from '@/shared/types';
import { Button, Dialog, DialogContent } from '@/shared/ui';

type VersionUpgradeModalProps = {
  isOpen: boolean;
  onClose: () => void;
  releaseInfo: ReleaseInfo | null;
  currentVersion: string;
  latestVersion: string | null;
};

/** Xplore is distributed as versioned Web archives. Only open the verified release page. */
export function VersionUpgradeModal({
  isOpen, onClose, releaseInfo, currentVersion, latestVersion,
}: VersionUpgradeModalProps) {
  const { t } = useTranslation('common');
  const titleId = useId();
  if (!releaseInfo || !latestVersion) return null;

  return (
    <Dialog open={isOpen} onOpenChange={open => { if (!open) onClose(); }}>
      <DialogContent aria-labelledby={titleId} className="flex max-h-[85dvh] w-[calc(100%-2rem)] flex-col gap-4 p-5">
        <div>
          <h2 id={titleId} className="text-lg font-semibold">{t('versionUpdate.title')}</h2>
          <p className="mt-1 break-words text-sm text-muted-foreground">Xplore · v{currentVersion} → v{latestVersion}</p>
        </div>
        <div className="prose prose-sm min-h-0 overflow-y-auto break-words dark:prose-invert">
          <ReactMarkdown skipHtml allowedElements={['p', 'strong', 'em', 'h2', 'h3', 'h4', 'ul', 'ol', 'li', 'code', 'br']} unwrapDisallowed>
            {releaseInfo.body || releaseInfo.title}
          </ReactMarkdown>
        </div>
        <p className="text-sm text-muted-foreground">{t('versionUpdate.xploreInstall')}</p>
        <div className="flex flex-wrap items-center justify-end gap-2">
          <Button variant="ghost" type="button" onClick={onClose}>{t('versionUpdate.buttons.later')}</Button>
          <a href={releaseInfo.htmlUrl} target="_blank" rel="noopener noreferrer"
            className="inline-flex min-h-10 items-center gap-2 rounded-lg bg-primary px-4 py-2 text-sm font-medium text-primary-foreground">
            {t('versionUpdate.xploreDownload')}<ExternalLink className="size-4" aria-hidden />
          </a>
        </div>
      </DialogContent>
    </Dialog>
  );
}
