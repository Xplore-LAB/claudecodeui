import { useEffect, useState } from 'react';
import { ArrowRight, Check } from 'lucide-react';
import type { TFunction } from 'i18next';

import { readWebServerDirectory } from '@/shared/api';

type ServerEntry = { name: string; url: URL };
type Directory =
  | { status: 'loading' | 'error' }
  | { status: 'ready'; entries: ServerEntry[] };

function parseDirectory(input: unknown): ServerEntry[] {
  if (!Array.isArray(input)) throw new Error('Invalid server directory');
  return input.flatMap((entry) => {
    if (typeof entry?.name !== 'string' || !entry.name.trim() || typeof entry.url !== 'string') return [];
    try {
      const url = new URL(entry.url);
      if (!['https:', 'http:'].includes(url.protocol) || url.username || url.password || url.search || url.hash) return [];
      return [{ name: entry.name.trim(), url }];
    } catch {
      return [];
    }
  });
}

/** Used by the sidebar dialog to navigate between deployment-configured CloudCLI web origins. */
export default function SidebarWebServerList({ t }: { t: TFunction }) {
  // Reload the directory each time the dialog is opened so tunnel changes appear without a new build.
  const [directory, setDirectory] = useState<Directory>({ status: 'loading' });

  useEffect(() => {
    const controller = new AbortController();
    const load = async () => {
      try {
        const response = await readWebServerDirectory(controller.signal);
        if (!response.ok && response.status !== 404) throw new Error('Unable to load server directory');
        const entries = response.status === 404 ? [] : parseDirectory(await response.json());
        if (!controller.signal.aborted) setDirectory({ status: 'ready', entries });
      } catch {
        if (!controller.signal.aborted) setDirectory({ status: 'error' });
      }
    };
    void load();
    return () => controller.abort();
  }, []);

  const home = new URL(import.meta.env.BASE_URL, window.location.origin);
  const entries = directory.status === 'ready' ? directory.entries : [];
  const current = entries.find(({ url }) => url.origin === home.origin);
  const others = [...new Map(entries.filter(({ url }) => url.origin !== home.origin)
    .map((entry) => [entry.url.origin, entry])).values()];
  const status = directory.status === 'loading' ? t('actions.loadingWebServers', 'Loading servers…')
    : directory.status === 'error' ? t('actions.webServersError', 'Unable to load the server list.')
    : others.length === 0 ? t('actions.noWebServers', 'No other server has been configured.') : null;

  return (
    <ul className="max-h-[60vh] space-y-2 overflow-y-auto text-sm">
      <li className="flex items-center gap-3 rounded-md border border-border p-3" aria-current="true">
        <span className="min-w-0 flex-1">
          <span className="block font-medium">{current?.name ?? t('actions.currentWebServer', 'Current server')}</span>
          <span className="block break-all text-xs text-muted-foreground">{home.host}{home.pathname}</span>
        </span>
        <Check className="h-4 w-4 shrink-0 text-primary" aria-hidden="true" />
      </li>
      {others.map(({ name, url }) => (
        <li key={url.href}>
          <a href={url.href} rel="noreferrer"
            className="flex items-center gap-3 rounded-md border border-border p-3 hover:bg-accent">
            <span className="min-w-0 flex-1">
              <span className="block font-medium">{name}</span>
              <span className="block break-all text-xs text-muted-foreground">{url.host}{url.pathname}</span>
            </span>
            <ArrowRight className="h-4 w-4 shrink-0" aria-hidden="true" />
          </a>
        </li>
      ))}
      {status && <li role="status" className="px-1 py-2 text-muted-foreground">{status}</li>}
    </ul>
  );
}
