import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { useTranslation } from 'react-i18next';

import { NativeDshReply } from '@/modules/chat';
import { usePaletteOps } from '@/modules/command-palette';
import { readDshGoEvents } from '@/modules/plugins/dshGoEvents';
import { ToolSearch } from '@/shared/ui/ToolSearch';
import { authenticatedFetch } from '@/shared/api';

export type DshGoPanel = { pkg: string; id: string; title: string };
type Panel = DshGoPanel;
type Preview = { view: unknown; title?: string; data?: unknown; live?: boolean; micro?: string; rev?: string; allowedActions?: string[] };
type FilePicker = { id: string; type: 'pickFile' | 'pickImage'; maxFiles: number };
type Contribution = { pkg: string; contributes?: { panels?: { id: string; title?: string; ready?: boolean }[] } };

async function getDshGo<T>(path: string, query: Record<string, string>, signal?: AbortSignal): Promise<T> {
  const response = await authenticatedFetch(`/api/plugins/dsh-go/${path}?${new URLSearchParams(query)}`, { signal });
  if (!response.ok) throw new Error(String(response.status));
  return response.json() as Promise<T>;
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return Boolean(value && typeof value === 'object' && !Array.isArray(value));
}

function listPluginImages(view: unknown, data: unknown) {
  const paths = new Set<string>();
  const pending: unknown[] = [view, data];
  while (pending.length && paths.size < 24) {
    const current = pending.pop();
    if (typeof current === 'string' && /^asset:.{1,1024}\.(png|jpe?g|webp|gif)$/i.test(current)) {
      paths.add(current.slice(6));
    } else if (Array.isArray(current)) {
      pending.push(...current);
    } else if (isRecord(current)) {
      pending.push(...Object.values(current));
    }
  }
  return [...paths].sort();
}

function mergePanelData(previous: unknown, patch: unknown): unknown {
  if (!isRecord(patch)) return patch;
  const entries = new Map(Object.entries(isRecord(previous) ? previous : {}));
  for (const [key, value] of Object.entries(patch)) {
    if (value === null) entries.delete(key);
    else entries.set(key, mergePanelData(entries.get(key), value));
  }
  return Object.fromEntries(entries);
}

/** Lists bridge-provided panels in the workspace picker and plugin settings and previews them in the native renderer. */
export function DshGoPluginPanels({ onRunCommand, autoLoad = false, sessionId = '', initialPanel }: { onRunCommand?: () => void; autoLoad?: boolean; sessionId?: string; initialPanel?: DshGoPanel } = {}) {
  const { t, i18n } = useTranslation('settings');
  const locale = i18n.resolvedLanguage ?? i18n.language ?? 'zh-CN';
  // Filter available panels locally, without requesting their live contents.
  const [search, setSearch] = useState('');
  // The host only exposes panels that are ready for use.
  const [panels, setPanels] = useState<Panel[] | null>(null);
  const [preview, setPreview] = useState<{ panel: Panel; content: Preview } | null>(null);
  const [assets, setAssets] = useState<{ pkg: string; images: Record<string, string> } | null>(null);
  const assetPkg = preview?.panel.pkg;
  const assetKeys = useMemo(() => JSON.stringify(listPluginImages(preview?.content.view, preview?.content.data)),
    [preview?.content.view, preview?.content.data]);
  useEffect(() => {
    const paths = JSON.parse(assetKeys) as string[];
    if (!assetPkg || !paths.length) {
      setAssets(null);
      return;
    }
    const controller = new AbortController();
    const pkg = assetPkg;
    void Promise.all(paths.map(async path => {
      try {
        const result = await getDshGo<{ base64: string }>('asset', { pkg, path }, controller.signal);
        if (typeof result.base64 === 'string') return ['asset:' + path, result.base64] as const;
      } catch {
        // Flutter keeps the native placeholder when an asset cannot load.
      }
      return null;
    })).then(entries => {
      if (!controller.signal.aborted) setAssets({ pkg, images: Object.fromEntries(entries.filter(entry => entry !== null)) });
    });
    return () => controller.abort();
  }, [assetPkg, assetKeys]);
  const [busy, setBusy] = useState(false);
  const [failed, setFailed] = useState(false);
  const { insertComposerText, runReadOnlyChatCommand } = usePaletteOps();
  const [commandOffer, setCommandOffer] = useState<{ panel: Panel; path: string; name: string } | null>(null);
  const [draftOffer, setDraftOffer] = useState<{ panel: Panel; path: string; text: string } | null>(null);
  const [draftAdded, setDraftAdded] = useState(false);
  const [linkOffer, setLinkOffer] = useState<{ panel: Panel; url: string } | null>(null);
  const [copyOffer, setCopyOffer] = useState<{ panel: Panel; text: string } | null>(null);
  const [copied, setCopied] = useState(false);
  const [actionNotice, setActionNotice] = useState<{ panel: Panel; text: string } | null>(null);
  const [actionFailed, setActionFailed] = useState(false);

  const [fileOffer, setFileOffer] = useState<FilePicker | null>(null);
  const [fileBusy, setFileBusy] = useState(false);
  const activePicker = useRef<FilePicker | null>(null);
  const [backStack, setBackStack] = useState<Panel[]>([]);
  const loadingPanel = useRef<AbortController | null>(null);
  function finishFiles(picker: FilePicker, status: 'selected' | 'cancelled' | 'error') {
    return authenticatedFetch(`/api/plugins/dsh-go/files/${picker.id}/complete`, {
      method: 'POST', body: JSON.stringify({ status }),
    });
  }

  const cancelFilePicker = useCallback(() => {
    const picker = activePicker.current;
    activePicker.current = null;
    if (picker) void finishFiles(picker, 'cancelled').catch(() => undefined);
  }, []);

  async function selectFiles(files: FileList | null) {
    const picker = activePicker.current;
    if (!picker || !files?.length) return;
    setFileBusy(true);
    setActionFailed(false);
    try {
      const selected = Array.from(files);
      if (selected.length > picker.maxFiles || selected.some(file => file.size > 8 * 1024 * 1024) ||
          selected.reduce((sum, file) => sum + file.size, 0) > 16 * 1024 * 1024) {
        throw new Error('Selection exceeds the file budget');
      }
      for (const file of selected) {
        if (activePicker.current !== picker) return;
        const query = new URLSearchParams({ name: file.name, mediaType: file.type });
        const response = await authenticatedFetch(`/api/plugins/dsh-go/files/${picker.id}/upload?${query}`, {
          method: 'POST', body: file, headers: { 'Content-Type': 'application/octet-stream' },
        });
        if (!response.ok) throw new Error('File upload rejected');
      }
      if (activePicker.current !== picker) return;
      const response = await finishFiles(picker, 'selected');
      if (!response.ok) throw new Error('Selection rejected');
      const outcome = await response.json();
      if (!outcome.accepted) throw new Error('File callback rejected');
      if (activePicker.current === picker && preview && typeof outcome.toastText === 'string') {
        setActionNotice({ panel: preview.panel, text: outcome.toastText });
      }
    } catch {
      if (activePicker.current === picker) {
        setActionFailed(true);
        await finishFiles(picker, 'error').catch(() => undefined);
      }
    } finally {
      if (activePicker.current === picker) {
        activePicker.current = null;
        setFileOffer(null);
        setFileBusy(false);
      }
    }
  }

  const pendingActions = useRef(new Set<AbortController>());
  useEffect(() => {
    const actions = pendingActions.current;
    return () => {
      loadingPanel.current?.abort();
      cancelFilePicker();
      for (const action of actions) action.abort();
    };
  }, [cancelFilePicker]);
  const openPanel = preview?.panel;
  const micro = preview?.content.micro;
  const [panelCaption, setPanelCaption] = useState('');
  useEffect(() => {
    setPanelCaption('');
    if (!openPanel || !micro) return;
    const controller = new AbortController();
    const { signal } = controller;
    const query = { pkg: openPanel.pkg, id: openPanel.id, locale, sessionId };
    void readDshGoEvents(query, signal, frame => {
      if (!signal.aborted) setPanelCaption(typeof frame.text === 'string' ? frame.text : '');
    }, 'panel-caption').catch(() => undefined);
    return () => controller.abort();
  }, [openPanel, micro, locale, sessionId]);
  const live = preview?.content.live === true;
  useEffect(() => {
    if (!openPanel || !live) return;
    const controller = new AbortController();
    const query = { pkg: openPanel.pkg, id: openPanel.id, locale, sessionId };
    const refresh = async () => {
      const content = await getDshGo<Preview>('panel', query);
      if (!controller.signal.aborted) {
        setPreview(current => current?.panel === openPanel ? { panel: openPanel, content } : current);
      }
    };
    let retryDelay = 1000;
    let reconnect: ReturnType<typeof setTimeout> | undefined;
    function receive(event: Record<string, unknown>) {
      retryDelay = 1000;
      if (event.t === 'stale') {
        void refresh().catch(() => undefined);
      } else if (typeof event.rev === 'string' && (event.t === 'data' || event.t === 'patch')) {
        const rev = event.rev;
        setPreview(current => {
          if (!current || current.panel !== openPanel) return current;
          if (event.t === 'patch' && current.content.rev !== event.base) return current;
          const data = event.t === 'data' ? event.data : mergePanelData(current.content.data, event.merge);
          return { panel: openPanel, content: { ...current.content, rev, data } };
        });
      }
    }
    async function connect() {
      try {
        await readDshGoEvents(query, controller.signal, receive);
      } catch {
        // A reconnect receives a full snapshot before applying patches again.
      }
      if (!controller.signal.aborted) {
        reconnect = setTimeout(() => void connect(), retryDelay);
        retryDelay = Math.min(retryDelay * 2, 30_000);
      }
    }
    void connect();
    return () => {
      controller.abort();
      clearTimeout(reconnect);
    };
  }, [openPanel, live, locale, sessionId]);

  const load = useCallback(async (panel?: Panel) => {
    loadingPanel.current?.abort();
    cancelFilePicker();
    setFileOffer(null);
    setFileBusy(false);
    const controller = new AbortController();
    loadingPanel.current = controller;
    for (const action of pendingActions.current) action.abort();
    setBusy(true);
    setFailed(false);
    setActionFailed(false);
    setActionNotice(null);
    setPreview(null);
    setDraftOffer(null);
    setCommandOffer(null);
    setDraftAdded(false);
    setCopyOffer(null);
    setLinkOffer(null);
    setCopied(false);
    try {
      if (panel) {
        const content = await getDshGo<Preview>('panel', { pkg: panel.pkg, id: panel.id, locale, sessionId }, controller.signal);
        if (controller.signal.aborted) return false;
        setPreview({ panel: { ...panel, title: content.title || panel.title }, content });
      } else {
        const result = await getDshGo<{ plugins: Contribution[] }>('contributions', { locale }, controller.signal);
        if (controller.signal.aborted) return false;
        setPanels(result.plugins.flatMap(plugin => (plugin.contributes?.panels ?? [])
          .filter(view => view.ready)
          .map(view => ({ pkg: plugin.pkg, id: view.id, title: view.title ?? view.id }))));
      }
      return true;
    } catch {
      if (!controller.signal.aborted) setFailed(true);
      return false;
    } finally {
      if (loadingPanel.current === controller) {
        loadingPanel.current = null;
        setBusy(false);
      }
    }
  }, [locale, sessionId, cancelFilePicker]);

  useEffect(() => {
    if (autoLoad) {
      setBackStack([]);
      void load(initialPanel);
    }
  }, [autoLoad, initialPanel, load]);

  async function invoke(preview: { panel: Panel; content: Preview }, action: string, value: unknown, userGesture: boolean) {
    const { panel, content } = preview;
    const { pkg, id } = panel;
    const path = window.location.pathname;
    setActionFailed(false);
    setActionNotice(null);
    const controller = new AbortController();
    pendingActions.current.add(controller);
    try {
      if (!content.allowedActions?.includes(action)) throw new Error('Action is not granted');
      const response = await authenticatedFetch('/api/plugins/dsh-go/action', {
        method: 'POST',
        signal: controller.signal,
        body: JSON.stringify({ pkg, id, action, value, locale, sessionId, userGesture }),
      });
      if (!response.ok) throw new Error('Action was rejected');
      const outcome: { accepted?: boolean; filePicker?: FilePicker; copyText?: unknown; insertText?: unknown; commandName?: unknown; linkUrl?: unknown; toastText?: unknown; openPanelId?: unknown; panelUpdates?: unknown } = await response.json();
      if (!controller.signal.aborted && userGesture && outcome.filePicker && /^[A-Za-z0-9_-]{32}$/.test(outcome.filePicker.id)) {
        cancelFilePicker();
        activePicker.current = outcome.filePicker;
        setFileOffer(outcome.filePicker);
        setFileBusy(false);
        return true;
      }
      if (outcome.accepted !== true) throw new Error('Action did not complete');
      if (!controller.signal.aborted && typeof outcome.commandName === 'string' && userGesture) {
        setCommandOffer({ panel, path, name: outcome.commandName });
      }
      if (!controller.signal.aborted && typeof outcome.insertText === 'string' && userGesture) {
        setDraftAdded(false);
        setDraftOffer({ panel, path, text: outcome.insertText });
      }
      if (!controller.signal.aborted && typeof outcome.copyText === 'string') {
        setCopied(false);
        setCopyOffer({ panel, text: outcome.copyText });
      }
      if (!controller.signal.aborted && typeof outcome.linkUrl === 'string') {
        const url = new URL(outcome.linkUrl);
        if (url.protocol === 'https:' && !url.username && !url.password) {
          setLinkOffer({ panel, url: url.href });
        }
      }
      if (controller.signal.aborted) return false;
      if (typeof outcome.toastText === 'string') setActionNotice({ panel, text: outcome.toastText });
      const targetId = outcome.openPanelId;
      if (userGesture && typeof targetId === 'string' && targetId !== id &&
          /^[A-Za-z0-9][A-Za-z0-9_.-]{0,39}$/.test(targetId)) {
        // The bridge already validates this panel belongs to the invoking plugin.
        const target = panels?.find(candidate => candidate.pkg === pkg && candidate.id === targetId) ??
          { pkg, id: targetId, title: targetId };
        setBackStack(current => [...current, panel]);
        return load(target);
      }
      const updates: Record<string, unknown>[] = Array.isArray(outcome.panelUpdates)
        ? outcome.panelUpdates.filter(isRecord) : [];
      const patches = updates.flatMap(update => update.type === 'patch' && isRecord(update.data) ? [update.data] : []);
      if (!content.live && patches.length) {
        setPreview(current => current?.panel === panel
          ? { panel, content: { ...current.content, data: patches.reduce<unknown>(mergePanelData, current.content.data) } }
          : current);
      }
      if (updates.some(update => update.type === 'refresh') || (!content.live && !patches.length)) {
        void getDshGo<Preview>('panel', { pkg, id, locale, sessionId }).then(updated => {
          setPreview(current => current?.panel === panel ? { panel, content: updated } : current);
        }).catch(() => undefined);
      }
      return true;
    } catch {
      if (!controller.signal.aborted) setActionFailed(true);
      return false;
    } finally {
      pendingActions.current.delete(controller);
    }
  }

  const matching = panels?.filter(panel => [panel.title, panel.id, panel.pkg].join(' ').toLowerCase().includes(search.trim().toLowerCase()));
  return (
    <section className="space-y-2">
      {Boolean(panels?.length) && <ToolSearch value={search} onChange={setSearch} label={t('catalog.search')} />}
      {Boolean(panels?.length) && !matching?.length && <p role="status" className="text-sm text-muted-foreground">{t('catalog.noResults')}</p>}
      {(!autoLoad || failed) && <button type="button" className="text-sm underline" disabled={busy} onClick={() => { setBackStack([]); void load(initialPanel); }}>
        {autoLoad ? t('pluginSettings.dshGoRetry', { defaultValue: '重新加载' })
          : t('pluginSettings.dshGoPanels', { defaultValue: 'DSH Go 插件面板' })}
      </button>}
      {autoLoad && busy && <p role="status" className="text-sm text-muted-foreground">
        {t('pluginSettings.dshGoLoadingList', { defaultValue: '正在加载插件面板。' })}
      </p>}
      {failed && <p role="status" className="text-sm text-muted-foreground">
        {t('pluginSettings.dshGoUnavailable', { defaultValue: '暂时无法读取本机 DSH Go 插件面板。' })}
      </p>}
      {panels?.length === 0 && <p className="text-sm text-muted-foreground">
        {t('pluginSettings.dshGoEmpty', { defaultValue: '没有可用的 DSH Go 插件面板。' })}
      </p>}
      {Boolean(panels?.length) && <ul className="flex max-h-[26dvh] flex-wrap gap-2 overflow-y-auto overscroll-contain">
        {matching?.map(panel => <li key={`${panel.pkg}/${panel.id}`}>
          <button aria-pressed={preview?.panel.id === panel.id && panel.pkg === preview.panel.pkg} className="work-control border px-3 text-sm aria-pressed:bg-muted" type="button" disabled={busy} onClick={() => { setBackStack([]); void load(panel); }}>
            {panel.title}
          </button>
        </li>)}
      </ul>}
      {backStack.length > 0 && <button type="button" className="text-sm underline" disabled={busy} onClick={() => {
        const previous = backStack.at(-1);
        if (previous) {
          setBackStack(backStack.slice(0, -1));
          void load(previous);
        }
      }}>{t('pluginSettings.dshGoPanelBack', { defaultValue: '返回上一个面板' })}</button>}
      {fileOffer && <div className="space-y-2 rounded border p-3 text-sm">
        <label className="block">
          {t('pluginSettings.dshGoSelectFiles', { defaultValue: '选择要交给插件的文件' })}
          <input type="file" className="mt-2 block w-full" disabled={fileBusy}
            accept={fileOffer.type === 'pickImage' ? 'image/*' : undefined} multiple={fileOffer.maxFiles > 1}
            onChange={event => void selectFiles(event.target.files)} />
        </label>
        <button type="button" className="underline" disabled={fileBusy} onClick={() => {
          cancelFilePicker();
          setFileOffer(null);
        }}>{t('pluginSettings.dshGoCopyCancel', { defaultValue: '取消' })}</button>
      </div>}
      {commandOffer && preview?.panel === commandOffer.panel && <div className="space-y-2 rounded border p-3 text-sm">
        <p>{t('pluginSettings.dshGoCommandConfirm', { defaultValue: '插件请求运行以下只读聊天命令。' })}</p>
        <code>/{commandOffer.name}</code>
        <div className="flex gap-3">
          <button type="button" className="underline" onClick={() => {
            setCommandOffer(null);
            if (commandOffer.path !== window.location.pathname) {
              setActionFailed(true);
              return;
            }
            void runReadOnlyChatCommand(commandOffer.name).then(ok => {
              if (ok) onRunCommand?.();
              else setActionFailed(true);
            }, () => setActionFailed(true));
          }}>{t('pluginSettings.dshGoCommandRun', { defaultValue: '确认运行命令' })}</button>
          <button type="button" className="underline" onClick={() => setCommandOffer(null)}>
            {t('pluginSettings.dshGoCopyCancel', { defaultValue: '取消' })}
          </button>
        </div>
      </div>}
      {draftOffer && preview?.panel === draftOffer.panel && <div className="space-y-2 rounded border p-3 text-sm">
        <p>{t('pluginSettings.dshGoDraftConfirm', { defaultValue: '插件请求将以下文本添加到聊天草稿。' })}</p>
        <pre className="max-h-40 overflow-auto whitespace-pre-wrap break-words">{draftOffer.text}</pre>
        <div className="flex gap-3">
          <button type="button" className="underline" onClick={() => {
            if (draftOffer.path !== window.location.pathname || !insertComposerText(draftOffer.text)) {
              setActionFailed(true);
              return;
            }
            setDraftOffer(null);
            setDraftAdded(true);
          }}>{t('pluginSettings.dshGoDraftAdd', { defaultValue: '添加到草稿' })}</button>
          <button type="button" className="underline" onClick={() => setDraftOffer(null)}>
            {t('pluginSettings.dshGoCopyCancel', { defaultValue: '取消' })}
          </button>
        </div>
      </div>}
      {draftAdded && <p role="status" className="text-sm">
        {t('pluginSettings.dshGoDraftAdded', { defaultValue: '已添加到聊天草稿。' })}
      </p>}
      {linkOffer && preview?.panel === linkOffer.panel && <div className="space-y-2 rounded border p-3 text-sm">
        <p>{t('pluginSettings.dshGoLinkConfirm', { defaultValue: '插件请求打开外部链接。' })}</p>
        <p className="break-all">{linkOffer.url}</p>
        <div className="flex gap-3">
          <a className="underline" href={linkOffer.url} target="_blank" rel="noopener noreferrer"
            onClick={() => setLinkOffer(null)}>
            {t('pluginSettings.dshGoOpenLink', { defaultValue: '确认打开链接' })}
          </a>
          <button type="button" className="underline" onClick={() => setLinkOffer(null)}>
            {t('pluginSettings.dshGoCopyCancel', { defaultValue: '取消' })}
          </button>
        </div>
      </div>}
      {copyOffer && preview?.panel === copyOffer.panel && <div className="space-y-2 rounded border p-3 text-sm">
        <p>{t('pluginSettings.dshGoCopyConfirm', { defaultValue: '插件请求将以下内容复制到剪贴板。' })}</p>
        <pre className="max-h-40 overflow-auto whitespace-pre-wrap break-words">{copyOffer.text}</pre>
        <div className="flex gap-3">
          <button type="button" className="underline" onClick={() => {
            void (async () => {
              try {
                await navigator.clipboard.writeText(copyOffer.text);
                setCopyOffer(current => current === copyOffer ? null : current);
                setCopied(true);
              } catch {
                setActionFailed(true);
              }
            })();
          }}>{t('pluginSettings.dshGoCopy', { defaultValue: '确认复制' })}</button>
          <button type="button" className="underline" onClick={() => setCopyOffer(null)}>
            {t('pluginSettings.dshGoCopyCancel', { defaultValue: '取消' })}
          </button>
        </div>
      </div>}
      {copied && <p role="status" className="text-sm">{t('pluginSettings.dshGoCopied', { defaultValue: '已复制到剪贴板。' })}</p>}
      {actionNotice && preview?.panel === actionNotice.panel && <p role="status" className="text-sm">
        {actionNotice.text}
      </p>}
      {actionFailed && <p role="status" className="text-sm text-muted-foreground">
        {t('pluginSettings.dshGoActionFailed', { defaultValue: '插件动作未能完成。' })}
      </p>}
      {preview && <NativeDshReply
        key={`${preview.panel.pkg}/${preview.panel.id}`}
        pluginPreview={preview.content}
        pluginAssets={assets?.pkg === preview.panel.pkg ? assets.images : undefined}
        onPluginAction={preview.content.allowedActions?.length ? (action, value, userGesture) => invoke(preview, action, value, userGesture) : undefined}
      >
        <p className="text-sm text-muted-foreground">
          {t('pluginSettings.dshGoLoading', { defaultValue: '正在加载原生面板预览。' })}
        </p>
      </NativeDshReply>}
      {panelCaption && <p className="truncate text-xs text-muted-foreground" title={panelCaption}>{panelCaption}</p>}
    </section>
  );
}
