import { useEffect, useRef, useState } from 'react';
import { useTranslation } from 'react-i18next';

import { ComposerPromptLibrary } from '@/modules/plugins/ComposerPromptLibrary';
import { authenticatedFetch } from '@/shared/api';
import type { LLMProvider } from '@/shared/types';

type ComposerAction = {
  id: string;
  label: string;
  ready: boolean;
  effect?: { type: string; text?: unknown }[];
};

type Contributions = {
  allowedComposerActions?: string[];
  plugins: { pkg: string; title: string; contributes?: { 'composer.actions'?: ComposerAction[] } }[];
};

type Capsule = { key: string; label: string; source: string; text?: string; pkg: string; id: string };
const REPLACED_ACTIONS = new Set(['dsh-go-example-quick/summarize', 'dsh-go-example-quick/translate']);

/** Displays prompt shortcuts and plugin-provided composer actions in ChatInterface. */
export function DshGoComposerActions({ hidden, insertText, sessionId, provider, workspacePath, draft }: {
  hidden: boolean;
  draft?: string;
  sessionId?: string;
  provider: LLMProvider;
  workspacePath?: string;
  insertText: (text: string, separator?: string) => boolean;
}) {
  const { i18n, t } = useTranslation('settings');
  const locale = i18n.resolvedLanguage ?? i18n.language ?? 'zh-CN';
  // Keep plugin labels tied to the language requested from the bridge.
  const [localizedCapsules, setLocalizedCapsules] = useState<{ locale: string; actions: Capsule[] } | null>(null);
  const capsules = localizedCapsules?.locale === locale ? localizedCapsules.actions : [];

  const [offer, setOffer] = useState<Capsule | null>(null);
  const [notice, setNotice] = useState('');
  const pending = useRef<AbortController | null>(null);
  useEffect(() => () => pending.current?.abort(), []);

  async function invoke(capsule: Capsule) {
    setOffer(null);
    setNotice('');
    const controller = new AbortController();
    pending.current = controller;
    try {
      const clipboard = await navigator.clipboard.readText();
      if (controller.signal.aborted) return;
      const response = await authenticatedFetch('/api/plugins/dsh-go/composer-action', {
        method: 'POST', signal: controller.signal,
        body: JSON.stringify({ pkg: capsule.pkg, id: capsule.id, clipboard, sessionId, locale }),
      });
      const result = await response.json();
      if (!response.ok || !result.accepted) throw new Error('Composer action rejected');
      if (controller.signal.aborted) return;
      if (typeof result.insertText === 'string') insertText(result.insertText);
      if (typeof result.toastText === 'string') setNotice(result.toastText);
    } catch {
      if (!controller.signal.aborted) setNotice(t('pluginSettings.dshGoActionFailed', { defaultValue: '插件操作未能完成。' }));
    } finally {
      if (pending.current === controller) pending.current = null;
    }
  }

  useEffect(() => {
    const controller = new AbortController();
    const query = new URLSearchParams({ locale, surfaces: 'composer.actions' });
    void authenticatedFetch(`/api/plugins/dsh-go/contributions?${query}`, { signal: controller.signal })
      .then(async response => {
        if (!response.ok) return;
        const { plugins, allowedComposerActions = [] } = await response.json() as Contributions;
        const actions = plugins.flatMap(plugin => (plugin.contributes?.['composer.actions'] ?? [])
          .flatMap<Capsule>(({ id, label, ready, effect }) => {
            const insertion = effect?.length === 1 && effect[0].type === 'insert' ? effect[0].text : undefined;
            const key = `${plugin.pkg}/${id}`;
            if (!ready || !label || REPLACED_ACTIONS.has(key)) return [];
            const capsule = { key, pkg: plugin.pkg, id, label, source: plugin.title };
            if (typeof insertion === 'string' && insertion.trim() && new TextEncoder().encode(insertion).length <= 4096) {
              return [{ ...capsule, text: insertion }];
            }
            return !effect && allowedComposerActions.includes(key) ? [{ ...capsule, text: undefined }] : [];
          }).slice(0, 2)).slice(0, 8);
        if (!controller.signal.aborted) setLocalizedCapsules({ locale, actions });
      }).catch(() => undefined);
    return () => controller.abort();
  }, [locale]);

  if (hidden) return null;
  return (
    <>
    <ComposerPromptLibrary locale={locale} provider={provider} workspacePath={workspacePath} draft={draft} insertText={insertText}>
      {capsules.map(capsule => (
        <button key={capsule.key} type="button" title={capsule.source}
          onClick={() => {
            if (capsule.text !== undefined) insertText(capsule.text);
            else if (pending.current) {
              pending.current.abort();
              pending.current = null;
            } else setOffer(capsule);
          }}
          className="h-[34px] shrink-0 rounded-full border border-border bg-muted/50 px-3.5 text-sm font-medium hover:bg-accent focus-visible:outline focus-visible:outline-2">
          {capsule.label}
        </button>
      ))}
    </ComposerPromptLibrary>
    {offer && <div className="mx-auto flex max-w-4xl flex-wrap items-center gap-3 px-3 pb-2 text-sm">
      <span>{t('pluginSettings.dshGoClipboardOffer', {
        defaultValue: '允许「{{plugin}}」读取剪贴板文字并处理这次操作？', plugin: offer.source,
      })}</span>
      <button type="button" className="underline" onClick={() => void invoke(offer)}>
        {t('pluginSettings.dshGoClipboardAllow', { defaultValue: '读取剪贴板' })}
      </button>
      <button type="button" className="underline" onClick={() => setOffer(null)}>
        {t('pluginSettings.dshGoCopyCancel', { defaultValue: '取消' })}
      </button>
    </div>}
    {notice && <p role="status" className="mx-auto max-w-4xl px-3 pb-2 text-sm">{notice}</p>}
    </>
  );
}
