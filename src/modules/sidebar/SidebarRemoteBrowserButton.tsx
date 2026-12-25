import type { TFunction } from 'i18next';
import { Monitor } from 'lucide-react';

import { RemoteBrowserDialog } from '@/modules/remote-browser';
import { supportsAndroidServerPicker } from '@/shared/api';

/** Used by the workspace sidebar to open the desktop while keeping the chat mounted. */
export function SidebarRemoteBrowserButton({ compact = false, t }: { compact?: boolean; t: TFunction }) {
  if (supportsAndroidServerPicker()) return null;
  const label = t('actions.remoteBrowser');
  return (
    <RemoteBrowserDialog trigger={
      <button type="button" title={label} aria-label={label}
        className={compact
          ? 'flex h-8 w-8 items-center justify-center rounded-md text-muted-foreground hover:bg-muted'
          : 'mb-1 flex h-9 w-full items-center gap-3 rounded-md px-2 text-sm text-muted-foreground hover:bg-muted'}>
        <Monitor aria-hidden="true" className="h-[18px] w-[18px]" />
        {!compact && label}
      </button>
    } />
  );
}
