import { useEffect, useRef, useState } from 'react';
import { useTranslation } from 'react-i18next';

import { DshGoActionEffects, readDshGoActionEffects } from '@/modules/plugins/DshGoActionEffects';
import type { DshGoEffectOffer } from '@/modules/plugins/DshGoActionEffects';
import { DshGoPluginPanelEntry } from '@/modules/plugins/DshGoPluginPanelEntry';
import type { DshGoPanel } from '@/modules/plugins/DshGoPluginPanels';
import { authenticatedFetch } from '@/shared/api';

type Surface = 'session.actions' | 'composer.tools';
type Action = { pkg: string; id: string; label: string; source: string; panel?: DshGoPanel };
type Contribution = { id: string; label: string; ready: boolean; effect?: { type: string; page?: string }[] };

/** Used by chat surfaces to expose tools granted by enabled DSH Go plugins. */
export function DshGoPlacementActions({ surface, sessionId, draft, hidden }: {
  surface: Surface; sessionId?: string; draft?: string; hidden?: boolean;
}) {
  const { t, i18n } = useTranslation('settings');
  const locale = i18n.resolvedLanguage ?? i18n.language;
  const inComposer = surface === 'composer.tools';
  const [actions, setActions] = useState<Action[]>([]);
  const [offer, setOffer] = useState<Action | null>(null);
  const [effects, setEffects] = useState<DshGoEffectOffer | null>(null);
  const [notice, setNotice] = useState('');
  const [busy, setBusy] = useState(false);
  const invocation = useRef<AbortController | null>(null);

  useEffect(() => {
    if (surface === 'session.actions' && !sessionId) return;
    const controller = new AbortController();
    const query = new URLSearchParams({ locale, surfaces: surface });
    void authenticatedFetch(`/api/plugins/dsh-go/contributions?${query}`, { signal: controller.signal })
      .then(async response => {
        if (!response.ok) return;
        const { plugins, allowedComposerActions = [] } = await response.json() as {
          plugins: { pkg: string; title: string; contributes?: Partial<Record<Surface, Contribution[]>> &
            { panels?: { id: string; title: string; ready: boolean }[] } }[];
          allowedComposerActions?: string[];
        };
        const available = plugins.flatMap(plugin => (plugin.contributes?.[surface] ?? []).flatMap(item => {
          if (!item.ready || !item.label) return [];
          // CloudCLI's composer now contains the searchable library, including the toolbox examples.
          if (surface === 'composer.tools' && plugin.pkg === 'dsh-go-example-toolbox' && item.id === 'pick') return [];
          const effect = item.effect?.length === 1 ? item.effect[0] : undefined;
          const page = effect?.type === 'open' && effect.page?.startsWith('panel:') ? effect.page.slice(6) : undefined;
          const panel = plugin.contributes?.panels?.find(panel => panel.ready && panel.id === page);
          if (!panel && (item.effect || !allowedComposerActions.includes(`${plugin.pkg}/${item.id}`))) return [];
          return [{ pkg: plugin.pkg, id: item.id, label: item.label, source: plugin.title,
            panel: panel ? { pkg: plugin.pkg, id: panel.id, title: panel.title ?? panel.id } : undefined }];
        }));
        if (!controller.signal.aborted) setActions(available);
      }).catch(() => undefined);
    return () => {
      controller.abort();
      invocation.current?.abort();
    };
  }, [locale, sessionId, surface]);

  async function invoke(action: Action) {
    const path = window.location.pathname;
    setEffects(null);
    setOffer(null);
    setNotice('');
    setBusy(true);
    const controller = new AbortController();
    invocation.current = controller;
    const route = surface === 'composer.tools' ? 'composer-tool' : 'session-action';
    try {
      const response = await authenticatedFetch(`/api/plugins/dsh-go/${route}`, {
        method: 'POST', signal: controller.signal,
        body: JSON.stringify({ pkg: action.pkg, id: action.id, sessionId, locale,
          ...(surface === 'composer.tools' ? { draft: draft ?? '' } : {}) }),
      });
      const outcome = await response.json();
      if (!response.ok || !outcome.accepted) throw new Error('Plugin action rejected');
      if (controller.signal.aborted) return;
      const offered = readDshGoActionEffects(outcome);
      if (offered.length) setEffects({ pkg: action.pkg, path, effects: offered });
      if (typeof outcome.toastText === 'string') setNotice(outcome.toastText);
    } catch {
      if (!controller.signal.aborted) setNotice(t('pluginSettings.dshGoActionFailed', { defaultValue: '插件操作未能完成。' }));
    } finally {
      if (invocation.current === controller) {
        invocation.current = null;
        setBusy(false);
      }
    }
  }

  if (hidden || !actions.length) return null;
  const compactAction = 'h-6 shrink-0 whitespace-nowrap rounded-md px-1.5 py-0 text-xs text-muted-foreground hover:bg-muted hover:text-foreground';
  return <div className={inComposer ? 'contents' : 'flex flex-wrap items-center gap-2 text-xs'}>
    <div className={inComposer ? 'ml-auto flex max-w-[40%] shrink-0 items-center gap-1 overflow-x-auto' : 'contents'}>
      {actions.map(action => action.panel
        ? <DshGoPluginPanelEntry key={`${action.pkg}/${action.id}`} sessionId={sessionId}
            initialPanel={action.panel} label={action.label} triggerClassName={inComposer ? compactAction : undefined} />
        : <button key={`${action.pkg}/${action.id}`} type="button" disabled={busy} title={action.label}
            className={inComposer ? compactAction : 'rounded-md px-2 py-1.5 text-muted-foreground hover:bg-muted hover:text-foreground'}
            onClick={() => inComposer ? setOffer(action) : void invoke(action)}>
            {inComposer && action.pkg === 'dsh-go-example-toolbox' && action.id === 'count' && !locale?.startsWith('en') ? '字数' : action.label}
          </button>)}
    </div>
    {(offer || effects || notice) && <div className={inComposer ? 'flex min-w-0 basis-full flex-wrap items-center gap-2 py-1 text-xs' : 'contents'}>
      {offer && <>
        <span>{t('pluginSettings.dshGoDraftReadOffer', {
          defaultValue: '允许「{{plugin}}」读取当前草稿？', plugin: offer.source,
        })}</span>
        <button type="button" className="underline" onClick={() => void invoke(offer)}>
          {t('pluginSettings.dshGoDraftRead', { defaultValue: '允许读取草稿' })}
        </button>
        <button type="button" className="underline" onClick={() => setOffer(null)}>
          {t('pluginSettings.dshGoCopyCancel', { defaultValue: '取消' })}
        </button>
      </>}
      {effects && <DshGoActionEffects offer={effects} sessionId={sessionId} onNotice={setNotice} />}
      {notice && <span role="status">{notice}</span>}
    </div>}
  </div>;
}
