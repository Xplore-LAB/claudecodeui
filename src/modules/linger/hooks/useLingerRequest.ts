import { useEffect, useState } from 'react';
import { useTranslation } from 'react-i18next';

import { readApiJson } from '@/shared/api';

/** Used by the Linger module to read one scoped resource and ignore obsolete responses. */
export function useLingerRequest<T>(load: (signal: AbortSignal) => Promise<Response>, pollMs = 0, enabled = true) {
  const { t } = useTranslation('common');
  // Keep the latest successful read visible during polling and retain the current error for retry.
  const [state, setState] = useState<{ data?: T; error?: string | true }>({});
  // A manual refresh gets a new request lifetime even when the selected resource stays the same.
  const [revision, setRevision] = useState(0);

  useEffect(() => {
    if (!enabled) return;
    const lifecycle = new AbortController();
    let timer: ReturnType<typeof setTimeout> | undefined;
    async function request() {
      try {
        const data = await readApiJson<T>(await load(lifecycle.signal));
        if (!lifecycle.signal.aborted) setState({ data });
      } catch (error) {
        if (!lifecycle.signal.aborted) {
          setState(previous => ({ ...previous, error: error instanceof Error ? error.message : true }));
        }
      }
      if (!lifecycle.signal.aborted && pollMs) timer = setTimeout(request, pollMs);
    }

    void request();
    return () => {
      lifecycle.abort();
      clearTimeout(timer);
    };
  }, [enabled, load, pollMs, revision]);

  return {
    data: enabled ? state.data : undefined,
    error: enabled ? state.error === true ? t('linger.loadFailed') : state.error : undefined,
    refresh: () => setRevision(current => current + 1),
  };
}
