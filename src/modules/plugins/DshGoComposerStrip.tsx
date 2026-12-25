import { useEffect, useMemo, useState } from 'react';
import { useTranslation } from 'react-i18next';

import { DshGoPluginPanelEntry } from '@/modules/plugins/DshGoPluginPanelEntry';
import { readDshGoEvents } from '@/modules/plugins/dshGoEvents';
import { authenticatedFetch } from '@/shared/api';

type Strip = {
  id: string;
  text: string | null;
  panel?: string;
  live: boolean;
  ready: boolean;
};
type Plugin = {
  pkg: string;
  title: string;
  contributes?: { 'composer.strip'?: Strip[]; panels?: { id: string; title: string; ready: boolean }[] };
};

function ComposerStripItem({ plugin, strip, sessionId, locale }: {
  plugin: Plugin; strip: Strip; sessionId?: string; locale: string;
}) {
  const [liveText, setLiveText] = useState<string | null>(null);
  useEffect(() => {
    setLiveText(null);
    if (!strip.live) return;
    const controller = new AbortController();
    const query = { pkg: plugin.pkg, id: strip.id, sessionId: sessionId ?? '', locale };
    let reconnect: ReturnType<typeof setTimeout> | undefined;
    let delay = 1000;
    async function connect() {
      try {
        await readDshGoEvents(query, controller.signal, event => {
          if (event.t !== 'data') return;
          delay = 1000;
          const data = event.data as { text?: unknown } | null;
          setLiveText(typeof data?.text === 'string' ? data.text : null);
        });
      } catch {
        // The next subscription receives the current state.
      }
      if (!controller.signal.aborted) {
        reconnect = setTimeout(() => void connect(), delay);
        delay = Math.min(delay * 2, 30_000);
      }
    }
    void connect();
    return () => {
      controller.abort();
      clearTimeout(reconnect);
    };
  }, [locale, plugin.pkg, sessionId, strip.id, strip.live]);

  const target = plugin.contributes?.panels?.find(panel => panel.ready && panel.id === strip.panel);
  const panel = useMemo(() => target ? { pkg: plugin.pkg, id: target.id, title: target.title ?? target.id } : undefined,
    [plugin.pkg, target]);
  const text = liveText ?? strip.text ?? panel?.title;
  if (!text) return null;
  const isUsage = plugin.pkg === 'dsh-go-example-usage' && strip.id === 'today';
  const compactUsage = isUsage ? text.split(' · ', 1)[0] : text;
  return panel ? <DshGoPluginPanelEntry sessionId={sessionId} initialPanel={panel} label={text}
    triggerClassName="h-6 max-w-full shrink-0 truncate px-1 py-0 text-left"
    triggerContent={compactUsage !== text ? <>
      <span className="min-[360px]:hidden">{compactUsage}</span>
      <span className="hidden min-[360px]:inline">{text}</span>
    </> : undefined} />
    : <span className="max-w-full shrink-0 truncate text-xs leading-6 text-muted-foreground" title={text}>{text}</span>;
}

/** Used by ChatInterface to display live composer indicators supplied by DSH Go plugins. */
export function DshGoComposerStrip({ sessionId }: { sessionId?: string }) {
  const { i18n } = useTranslation('settings');
  const locale = i18n.resolvedLanguage ?? i18n.language;
  const [plugins, setPlugins] = useState<Plugin[]>([]);
  useEffect(() => {
    const controller = new AbortController();
    const query = new URLSearchParams({ locale });
    void authenticatedFetch(`/api/plugins/dsh-go/contributions?${query}`, { signal: controller.signal })
      .then(async response => {
        if (!response.ok) return;
        const result = await response.json() as { plugins: Plugin[] };
        if (!controller.signal.aborted) setPlugins(result.plugins);
      }).catch(() => undefined);
    return () => controller.abort();
  }, [locale]);
  const strips = plugins.flatMap(plugin => (plugin.contributes?.['composer.strip'] ?? [])
    .filter(strip => strip.ready).map(strip => ({ plugin, strip })));
  if (!strips.length) return null;
  return <div className="flex min-w-0 flex-1 items-center gap-1 overflow-x-auto">
    {strips.map(({ plugin, strip }) => <ComposerStripItem key={`${plugin.pkg}/${strip.id}`}
      plugin={plugin} strip={strip} locale={locale} sessionId={sessionId} />)}
  </div>;
}
