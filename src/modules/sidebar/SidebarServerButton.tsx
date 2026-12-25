import { useId, useState } from 'react';
import { Server } from 'lucide-react';

import { Dialog, DialogContent, DialogTitle, DialogTrigger } from '@/shared/ui';
import type { TFunction } from 'i18next';

import SidebarWebServerList from '@/modules/sidebar/SidebarWebServerList';
import { openAndroidServerPicker, supportsAndroidServerPicker } from '@/shared/api';

/** Used by both sidebar layouts to open the native or web server list. */
export default function SidebarServerButton({ compact = false, t }: { compact?: boolean; t: TFunction }) {
  // An unavailable bridge leaves the sidebar active and lets the user use Android Back instead.
  const [unavailable, setUnavailable] = useState(false);

  const titleId = useId();
  const label = t('actions.switchServer');
  const appearance = compact
    ? 'flex h-8 w-8 items-center justify-center rounded-md text-muted-foreground hover:bg-muted'
    : 'mb-1 flex h-9 w-full items-center gap-3 rounded-md px-2 text-sm text-muted-foreground hover:bg-muted';
  const trigger = (
    <button type="button" aria-label={label} title={label} className={appearance}>
      <Server aria-hidden="true" className="h-[18px] w-[18px]" />
      {!compact && label}
    </button>
  );

  if (!supportsAndroidServerPicker()) {
    return (
      <Dialog>
        <DialogTrigger asChild>{trigger}</DialogTrigger>
        <DialogContent aria-labelledby={titleId} className="max-w-md">
          <DialogTitle id={titleId}>{label}</DialogTitle>
          <SidebarWebServerList t={t} />
        </DialogContent>
      </Dialog>
    );
  }

  return (
    <>
      <button
        type="button"
        aria-label={label}
        title={label}
        onClick={() => setUnavailable(!openAndroidServerPicker())}
        className={appearance}
      >
        <Server aria-hidden="true" className="h-[18px] w-[18px]" />
        {!compact && label}
      </button>
      {unavailable && <p role="status" className={compact ? 'sr-only' : 'mt-1 text-xs text-muted-foreground'}>
        {t('actions.serverPickerUnavailable')}
      </p>}
    </>
  );
}
