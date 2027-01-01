import { useEffect, useRef, useState } from 'react';
import { useTranslation } from 'react-i18next';

import { usePaletteOps } from '@/modules/command-palette';
import { useTheme } from '@/shared/context/ThemeContext';
import { api } from '@/shared/api';
import { usePlugins } from '@/modules/plugins/context/PluginsContext';
import type { Project, ProjectSession } from '@/shared/types';

type PluginTabContentProps = {
  pluginName: string;
  selectedProject: Project | null;
  selectedSession: ProjectSession | null;
};

type PluginContext = {
  theme: 'dark' | 'light';
  // Plugin contract historically used `name` for the project identifier; we
  // keep that key and populate it from the DB `projectId` so external plugins
  // continue to receive a stable opaque id.
  project: { name: string; path: string } | null;
  session: { id: string; title: string } | null;
};

function buildContext(
  isDarkMode: boolean,
  selectedProject: Project | null,
  selectedSession: ProjectSession | null,
): PluginContext {
  return {
    theme: isDarkMode ? 'dark' : 'light',
    project: selectedProject
      ? {
        name: selectedProject.projectId,
        path: selectedProject.fullPath || selectedProject.path || '',
      }
      : null,
    session: selectedSession
      ? {
        id: selectedSession.id,
        title: selectedSession.title || selectedSession.name || selectedSession.id,
      }
      : null,
  };
}

/** Rendered by the project-workspace module to host a plugin's own UI inside its workspace tab. */
export default function PluginTabContent(props: PluginTabContentProps) {
  const { t } = useTranslation();
  const { plugins, loading, refreshPlugins } = usePlugins();
  const { openSettings } = usePaletteOps();
  // Each attempt gets a separate mount point, even if the previous plugin is still starting.
  const [attempt, setAttempt] = useState(0);
  const plugin = plugins.find(item => item.name === props.pluginName);
  if (loading) return <p role="status" className="p-4 text-sm text-muted-foreground">{t('toolbox.loading')}</p>;
  if (!plugin?.enabled) return <div className="grid h-full place-content-center justify-items-center gap-3 p-4 text-sm">
    <p role="status">{t('toolbox.unavailable')}</p>
    <button className="work-control border px-3" onClick={() => openSettings('plugins')}>{t('toolbox.manage')}</button>
    <button className="work-control px-3" onClick={() => void refreshPlugins()}>{t('toolbox.retry')}</button>
  </div>;
  return <PluginMount {...props} key={JSON.stringify([plugin.name, plugin.entry, plugin.version, attempt])}
    entryFile={plugin.entry || 'index.js'} retry={() => setAttempt(value => value + 1)} />;
}

function PluginMount({
  pluginName,
  selectedProject,
  selectedSession,
  entryFile,
  retry,
}: PluginTabContentProps & { entryFile: string; retry: () => void }) {
  const { t } = useTranslation();
  const containerRef = useRef<HTMLDivElement>(null);
  // Keep feedback visible until the external module has actually mounted.
  const [state, setState] = useState<'loading' | 'ready' | 'error'>('loading');
  const { isDarkMode } = useTheme();

  // Stable refs so effects don't need context values in their dep arrays
  const contextRef = useRef<PluginContext>(buildContext(isDarkMode, selectedProject, selectedSession));
  const contextCallbacksRef = useRef<Set<(ctx: PluginContext) => void>>(new Set());

  // Keep contextRef current and notify the mounted plugin on every context change
  useEffect(() => {
    const ctx = buildContext(isDarkMode, selectedProject, selectedSession);
    contextRef.current = ctx;

    for (const cb of contextCallbacksRef.current) {
      try { cb(ctx); } catch { /* plugin error — ignore */ }
    }
  }, [isDarkMode, selectedProject, selectedSession]);

  useEffect(() => {
    if (!containerRef.current) return;
    let unmount: ((container: HTMLDivElement) => void) | undefined;
    let active = true;
    const container = containerRef.current;
    const contextCallbacks = contextCallbacksRef.current;

    (async () => {
      try {
        // Fetch the plugin JS with auth headers (Cloudflare Worker requires auth on all routes).
        // Then import it via a Blob URL so the browser never makes an unauthenticated request.
        const res = await api.plugins.asset(pluginName, entryFile);
        if (!res.ok) throw new Error(`Failed to fetch plugin (HTTP ${res.status})`);
        const jsText = await res.text();
        if (!active) return;
        const blob = new Blob([jsText], { type: 'application/javascript' });
        const blobUrl = URL.createObjectURL(blob);
        // @vite-ignore
        const mod = await import(/* @vite-ignore */ blobUrl).finally(() => URL.revokeObjectURL(blobUrl));
        if (!active || !containerRef.current) return;

        if (typeof mod.mount !== 'function') throw new Error('Missing plugin mount function');

        // The host surface handed to the plugin module, distinct from the
        // app's own `api` client that backs `rpc` below.
        const pluginHostApi = {
          get context(): PluginContext { return contextRef.current; },

          onContextChange(cb: (ctx: PluginContext) => void): () => void {
            contextCallbacks.add(cb);
            return () => contextCallbacks.delete(cb);
          },

          async rpc(method: string, path: string, body?: unknown): Promise<unknown> {
            const res = await api.plugins.rpc(pluginName, method, path, body);
            if (!res.ok) throw new Error(`RPC error ${res.status}`);
            return res.json();
          },
        };

        unmount = mod.unmount;
        await mod.mount(container, pluginHostApi);
        if (active) setState('ready');
      } catch (err) {
        if (!active) return;
        console.error(`[Plugin:${pluginName}] Failed to load:`, err);
        setState('error');
      }
    })();

    return () => {
      active = false;
      try { unmount?.(container); } catch { /* ignore */ }
      contextCallbacks.clear();
    };
  }, [pluginName, entryFile]);

  return (
    <div className="relative h-full w-full overflow-auto">
      <div ref={containerRef} className="h-full w-full overflow-auto" />
      {state !== 'ready' && <div className="absolute inset-0 grid place-content-center justify-items-center gap-3 bg-background p-4 text-sm">
        {state === 'loading' ? <p role="status" className="text-muted-foreground">{t('toolbox.loading')}</p>
          : <><p role="alert">{t('toolbox.failed', { name: pluginName })}</p>
            <button type="button" onClick={retry} className="work-control border px-3">{t('toolbox.retry')}</button></>}
      </div>}
    </div>
  );
}
