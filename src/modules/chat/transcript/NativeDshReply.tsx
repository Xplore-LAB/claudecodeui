import { useContext, useEffect, useMemo, useRef, useState } from 'react';
import type { ReactNode } from 'react';
import JSON5 from 'json5';
import { useTranslation } from 'react-i18next';

import { useIsExportingTranscript } from '@/modules/chat/context/TranscriptRenderContext';
import { IntelligentReplyDraftContext, NativeDshSendContext, NativeDshTurnContext } from '@/modules/chat/context/IntelligentReplyDraftContext';

const CHANNEL = 'cloudcli-dsh-go-v1';
const VIEW_URL = '/dsh-go-ui/index.html';
const UPSTREAM_REVISION = '2068c27ec3b9022d18f08adbba4abf9564d905a4';

let nativeManifest: Promise<boolean> | undefined;

function nativeAvailable() {
  nativeManifest ??= fetch('/dsh-go-ui/manifest.json')
    .then(response => response.ok && response.headers.get('content-type')?.includes('application/json')
      ? response.json() as Promise<{ channel?: string; revision?: string }> : null)
    .then(manifest => manifest?.channel === CHANNEL && manifest.revision === UPSTREAM_REVISION)
    .catch(() => false);
  return nativeManifest;
}

type NativeDshReplyProps = {
  source?: string;
  toolCard?: { view: unknown };
  pluginPreview?: { view: unknown; data?: unknown };
  pluginAssets?: Record<string, string>;
  onPluginAction?: (id: string, value: unknown, userGesture: boolean) => Promise<boolean>;
  streaming?: boolean;
  closed?: boolean;
  children: ReactNode;
};

/** Hosts the pinned DSH Go Web renderer for chat fences and tool cards. */
export function NativeDshReply(props: NativeDshReplyProps) {
  if (props.source === undefined && !props.toolCard && !props.pluginPreview) return props.children;
  return <NativeDshFrame {...props} />;
}

function NativeDshFrame({ source, toolCard, pluginPreview, pluginAssets, onPluginAction, streaming = false, closed = true, children }: NativeDshReplyProps) {
  const frame = useRef<HTMLIFrameElement>(null);
  const { i18n, t } = useTranslation('chat');
  const appendDraft = useContext(IntelligentReplyDraftContext);
  const sendReply = useContext(NativeDshSendContext);
  const turn = useContext(NativeDshTurnContext);
  const isExporting = useIsExportingTranscript();
  // Explicit v2 forms in CloudCLI use the local draft protocol until a plugin
  // host is attached. The native chat renderer has a separate input protocol.
  const canUseNative = useMemo(() => {
    if (isExporting) return false;
    if (toolCard || pluginPreview) return JSON.stringify(toolCard ?? pluginPreview).length <= 131_072;
    if (source === undefined || source.length > 65_536) return false;
    if (!closed) return true;
    try {
      const value: unknown = JSON5.parse(source);
      return !(value && typeof value === 'object' && 'v' in value && value.v === 2);
    } catch {
      return true;
    }
  }, [isExporting, source, toolCard, pluginPreview, closed]);
  // Fall back to the existing renderer until the matching native build reports a layout.
  const [available, setAvailable] = useState(false);
  const [ready, setReady] = useState(false);
  const [height, setHeight] = useState(0);
  // Track the host's theme so the embedded renderer follows theme changes.
  const [dark, setDark] = useState(() => typeof document !== 'undefined' && document.documentElement.classList.contains('dark'));

  useEffect(() => {
    if (!canUseNative) return;
    let active = true;
    void nativeAvailable().then(result => { if (active) setAvailable(result); });
    const observer = new MutationObserver(() => setDark(document.documentElement.classList.contains('dark')));
    observer.observe(document.documentElement, { attributes: true, attributeFilter: ['class'] });
    return () => { active = false; observer.disconnect(); };
  }, [canUseNative]);

  const payload = useMemo(() => ({
    ...(pluginPreview ?? (toolCard ? { toolCard: toolCard.view } : { source })),
    assets: pluginPreview ? pluginAssets : undefined,
    pluginPanel: Boolean(pluginPreview && onPluginAction),
    streaming, closed,
    canReply: !toolCard && !pluginPreview && closed && !streaming && turn?.active === true && Boolean(sendReply || appendDraft),
    running: turn?.running === true,
    response: turn?.response,
    sessionId: turn?.sessionId,
    messageId: turn?.messageId,
    language: i18n?.resolvedLanguage ?? i18n?.language ?? 'zh',
    dark,
  }), [source, toolCard, pluginPreview, pluginAssets, onPluginAction, streaming, closed, appendDraft, sendReply, turn?.active, turn?.running, turn?.response, turn?.sessionId, turn?.messageId, i18n?.resolvedLanguage, i18n?.language, dark]);

  useEffect(() => {
    if (!available || !canUseNative) return;
    const origin = window.location.origin;
    const post = () => frame.current?.contentWindow?.postMessage({ channel: CHANNEL, type: 'view', payload }, origin);
    function receive(event: MessageEvent) {
      if (event.origin !== origin || event.source !== frame.current?.contentWindow || event.data?.channel !== CHANNEL) return;
      const { type, payload: value } = event.data;
      if (type === 'ready') {
        setReady(true);
        post();
      } else if (type === 'height' && typeof value === 'number' && Number.isFinite(value)) {
        setHeight(Math.min(6000, Math.max(0, value)));
      } else if (type === 'plugin-action' && payload.pluginPanel && onPluginAction) {
        const { requestId } = event.data;
        const target = frame.current?.contentWindow;
        if (!target || !Number.isSafeInteger(requestId)) return;
        const acknowledge = (accepted: boolean) => {
          if (frame.current?.contentWindow === target) {
            target.postMessage({ channel: CHANNEL, type: 'plugin-action-result', requestId, accepted }, origin);
          }
        };
        // The upstream v1 renderer dispatches the button callback immediately
        // without a timestamp. v2 captures one because form actions can queue.
        if (!value || typeof value.id !== 'string' || typeof value.source !== 'string' ||
            (value.source !== 'change' && value.gestureAt != null &&
            (!Number.isFinite(value.gestureAt) || Math.abs(Date.now() - value.gestureAt) > 3000))) {
          acknowledge(false);
          return;
        }
        void onPluginAction(value.id, value.value, value.source !== 'change').then(acknowledge, () => acknowledge(false));
      } else if (type === 'reply' && payload.canReply && typeof value === 'string' && value.length <= 4096) {
        const requestId: unknown = event.data.requestId;
        const replyFrame = frame.current?.contentWindow;
        if (!Number.isSafeInteger(requestId) || !replyFrame) return;
        const acknowledge = (accepted: boolean) => {
          if (frame.current?.contentWindow === replyFrame) {
            replyFrame.postMessage({ channel: CHANNEL, type: 'reply-result', requestId, accepted }, origin);
          }
        };
        if (sendReply) {
          void sendReply(value).then(acknowledge, () => acknowledge(false));
        } else {
          appendDraft?.(value);
          acknowledge(false);
        }
      }
    }
    window.addEventListener('message', receive);
    if (ready) post();
    return () => window.removeEventListener('message', receive);
  }, [available, canUseNative, ready, payload, sendReply, appendDraft, onPluginAction]);

  const visible = canUseNative && available && ready && height > 0;
  return (
    <div className="not-prose min-w-0">
      {!visible && children}
      {canUseNative && available && <iframe ref={frame} src={VIEW_URL} loading={streaming ? 'eager' : 'lazy'}
        title={t('intelligentUi.dshGoView', { defaultValue: 'DSH Go intelligent view' })}
        aria-hidden={!visible} tabIndex={visible ? undefined : -1}
        className={visible ? 'my-2 block w-full border-0' : 'pointer-events-none block w-full border-0 opacity-0'}
        style={{ height: visible ? height : 1 }} />}
      {visible && toolCard && <details>
        <summary className="cursor-pointer text-sm">{t('intelligentUi.toolDetails', { defaultValue: 'Tool details' })}</summary>
        {children}
      </details>}
    </div>
  );
}
