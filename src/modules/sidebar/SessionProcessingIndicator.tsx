import { Loader2 } from 'lucide-react';

import { Tooltip } from '@/shared/ui';

/** Shows the activity status at the end of the sidebar's conversation and project session rows. */
export default function SessionProcessingIndicator({ label }: { label: string }) {
  return (
    <Tooltip content={label} position="top">
      <span role="status" aria-label={label} className="flex h-5 w-5 items-center justify-center text-primary">
        <Loader2 aria-hidden="true" className="h-3.5 w-3.5 motion-safe:animate-spin" />
      </span>
    </Tooltip>
  );
}
