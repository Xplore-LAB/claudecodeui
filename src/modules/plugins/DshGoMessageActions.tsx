import { useEffect, useRef, useState } from 'react';
import { MoreHorizontal, X } from 'lucide-react';
import { useTranslation } from 'react-i18next';

import { ApiRequestError, authenticatedFetch, readApiJson } from '@/shared/api';
import { DshGoActionEffects, readDshGoActionEffects, type DshGoEffectOffer } from '@/modules/plugins/DshGoActionEffects';
import { watchDshGoVoiceInterrupt } from '@/modules/plugins/dshGoVoiceInterrupt';
import { readDshGoEvents } from '@/modules/plugins/dshGoEvents';

const MAX_MESSAGE_BYTES = 16_384;

type AudioEnd = 'audio.ended' | 'audio.stopped' | 'audio.error' | 'voice.speechStart';
type Action = { pkg: string; id: string; label: string; source: string };
type Contributions = {
  allowedComposerActions?: string[];
  plugins: { pkg: string; title: string; contributes?: {
    'message.actions'?: { id: string; label: string; ready: boolean; effect?: unknown }[];
  } }[];
};

/** Provides the actions menu beneath assistant replies in the chat transcript. */
export function DshGoMessageActions({ sessionId, messageId, message }: {
  sessionId: string; messageId?: string; message: string;
}) {
  const { t, i18n } = useTranslation('settings');
  const locale = i18n.resolvedLanguage ?? i18n.language;
  // Distinguish an open menu loading its actions from one that is closed.
  const [loadingActions, setLoadingActions] = useState(false);
  const [actions, setActions] = useState<Action[] | null>(null);
  const [offer, setOffer] = useState<Action | null>(null);
  const [audio, setAudio] = useState<{ lease: string; url?: string; hasCaption?: boolean; voice?: boolean } | null>(null);
  const audioElement = useRef<HTMLAudioElement>(null);
  const microphone = useRef<AbortController | null>(null);
  const [voiceState, setVoiceState] = useState<'off' | 'requesting' | 'active'>('off');
  const liveAudio = useRef<typeof audio>(null);
  const [caption, setCaption] = useState<{ text?: string; progress?: number } | null>(null);
  const captionLease = audio?.hasCaption ? audio.lease : null;
  useEffect(() => {
    setCaption(null);
    if (!captionLease) return;
    const controller = new AbortController();
    void readDshGoEvents({}, controller.signal, frame => {
      if (controller.signal.aborted) return;
      setCaption({
        text: typeof frame.text === 'string' ? frame.text : undefined,
        progress: typeof frame.progress === 'number' ? frame.progress : undefined,
      });
    }, `audio/${captionLease}/caption`).catch(() => undefined);
    return () => controller.abort();
  }, [captionLease]);
  const [effects, setEffects] = useState<DshGoEffectOffer | null>(null);
  const [notice, setNotice] = useState('');
  const pending = useRef<AbortController | null>(null);
  const failure = t('pluginSettings.dshGoActionFailed', { defaultValue: '插件操作未能完成。' });
  const tooLong = Boolean(actions?.length) && new TextEncoder().encode(message).byteLength > MAX_MESSAGE_BYTES;
  function discardAudio(event: AudioEnd) {
    microphone.current?.abort();
    microphone.current = null;
    audioElement.current?.pause();
    const current = liveAudio.current;
    liveAudio.current = null;
    if (!current) return;
    if (current.url) URL.revokeObjectURL(current.url);
    void authenticatedFetch(`/api/plugins/dsh-go/audio/${current.lease}/event`, {
      method: 'POST', body: JSON.stringify({ event }),
    }).catch(() => undefined);
  }

  useEffect(() => () => {
    pending.current?.abort();
    discardAudio('audio.stopped');
  }, []);

  function endAudio(event: AudioEnd) {
    discardAudio(event);
    setAudio(null);
    setVoiceState('off');
  }

  async function enableInterrupt() {
    if (!liveAudio.current?.voice || microphone.current) return;
    const controller = new AbortController();
    microphone.current = controller;
    setVoiceState('requesting');
    try {
      await watchDshGoVoiceInterrupt(controller.signal,
        () => !!audioElement.current && !audioElement.current.paused,
        () => {
          endAudio('voice.speechStart');
          setNotice(t('pluginSettings.dshGoVoiceInterrupted', { defaultValue: '检测到说话，已停止朗读。' }));
        });
      if (!controller.signal.aborted) setVoiceState('active');
    } catch {
      if (controller.signal.aborted) return;
      microphone.current = null;
      setVoiceState('off');
      setNotice(t('pluginSettings.dshGoMicUnavailable', { defaultValue: '麦克风不可用，仍可手动停止朗读。' }));
    }
  }

  function loadAudio(lease: string) {
    void run(async signal => {
      const response = await authenticatedFetch(`/api/plugins/dsh-go/audio/${lease}`, { signal });
      if (!response.ok) {
        endAudio('audio.error');
        throw new Error('Audio unavailable');
      }
      return response.blob();
    }, blob => {
      if (liveAudio.current?.lease !== lease) return;
      const next = { ...liveAudio.current, lease, url: URL.createObjectURL(blob) };
      liveAudio.current = next;
      setAudio(next);
    });
  }

  async function run<T>(task: (signal: AbortSignal) => Promise<T>, apply: (value: T) => void) {
    pending.current?.abort();
    const controller = new AbortController();
    pending.current = controller;
    setNotice('');
    try {
      const result = await task(controller.signal);
      if (!controller.signal.aborted) apply(result);
    } catch (error) {
      if (!controller.signal.aborted) {
        const code = error instanceof ApiRequestError ? error.code : undefined;
        setNotice(code === 'DSH_GO_ACTION_DENIED'
          ? t('pluginSettings.dshGoMessageDenied', { defaultValue: '此插件操作未获授权。' })
          : code === 'DSH_GO_NOTE_WORKSPACE' || code === 'DSH_GO_INVALID_SCOPE'
            ? t('pluginSettings.dshGoMessageWorkspace', { defaultValue: '当前会话的项目目录不可用。' })
            : error instanceof ApiRequestError && error.status >= 500
              ? t('pluginSettings.dshGoMessageUnavailable', { defaultValue: '插件服务暂不可用，请稍后重试。' })
              : failure);
      }
    } finally {
      if (pending.current === controller) {
        pending.current = null;
        setLoadingActions(false);
      }
    }
  }

  function toggle() {
    if (actions || pending.current || notice) {
      pending.current?.abort();
      pending.current = null;
      setLoadingActions(false);
      setActions(null);
      setOffer(null);
      setEffects(null);
      endAudio('audio.stopped');
      setNotice('');
      return;
    }
    setLoadingActions(true);
    void run(async signal => {
      const query = new URLSearchParams({ locale, surfaces: 'message.actions' });
      const response = await authenticatedFetch(`/api/plugins/dsh-go/contributions?${query}`, { signal });
      const { plugins, allowedComposerActions = [] } = await readApiJson<Contributions>(response);
      return plugins.flatMap(plugin => (plugin.contributes?.['message.actions'] ?? [])
        .filter(action => action.ready && action.label && !action.effect &&
          allowedComposerActions.includes(`${plugin.pkg}/${action.id}`))
        .map(action => ({ pkg: plugin.pkg, id: action.id, label: action.label, source: plugin.title })));
    }, setActions);
  }

  function invoke(action: Action) {
    const path = window.location.pathname;
    setOffer(null);
    endAudio('audio.stopped');
    void run(async signal => {
      const response = await authenticatedFetch('/api/plugins/dsh-go/message-action', {
        method: 'POST', signal,
        body: JSON.stringify({ pkg: action.pkg, id: action.id, sessionId, messageId, message, locale }),
      });
      const result = await readApiJson<Record<string, unknown>>(response);
      if (!result.accepted) throw new Error('Action rejected');
      return result;
    }, result => {
      if (typeof result.audioLease === 'string' && /^[A-Za-z0-9_-]{32}$/.test(result.audioLease)) {
        liveAudio.current = { lease: result.audioLease, hasCaption: result.hasCaption === true, voice: result.voice === true };
        setAudio(liveAudio.current);
      }
      const offered = readDshGoActionEffects(result);
      if (offered.length) setEffects({ pkg: action.pkg, path, effects: offered });
      if (typeof result.toastText === 'string') setNotice(result.toastText);
    });
  }

  const expanded = loadingActions || actions !== null || Boolean(notice);
  const label = t('pluginSettings.dshGoMessageActions', { defaultValue: 'DSH Go 消息操作' });
  return <>
    <button type="button" className="grid size-9 place-items-center rounded-lg hover:bg-accent hover:text-foreground aria-expanded:bg-muted sm:size-8"
      aria-label={label} title={label} aria-expanded={expanded} onClick={toggle}>
      {expanded ? <X className="size-4" aria-hidden /> : <MoreHorizontal className="size-4" aria-hidden />}
    </button>
    {expanded && <div className="order-last flex min-w-0 basis-full flex-wrap items-center gap-2 rounded-xl border bg-muted/40 p-2 text-xs text-foreground [overflow-wrap:anywhere]">
      {loadingActions && <span role="status">{t('pluginSettings.dshGoMessageLoading', { defaultValue: '正在读取可用操作…' })}</span>}
      {actions && actions.length > 0 && tooLong && <span role="status">{t('pluginSettings.dshGoMessageTooLong', {
        defaultValue: '此回复超过插件的 16 KiB 上限，可用消息旁的复制按钮保存原文。',
      })}</span>}
      {!tooLong && actions?.map(action => <button key={`${action.pkg}/${action.id}`} type="button" className="min-h-9 rounded-lg border bg-background px-3 hover:bg-accent"
        onClick={() => { setEffects(null); setOffer(action); }}>{action.label}</button>)}
      {actions?.length === 0 && <p role="status">{t('pluginSettings.dshGoMessageActionsEmpty', {
        defaultValue: '没有可用的消息插件操作。',
      })}</p>}
      {offer && <>
        <span>{t('pluginSettings.dshGoMessageAllow', {
          defaultValue: '允许「{{plugin}}」读取此回复？', plugin: offer.source,
        })}</span>
        <button type="button" className="min-h-9 rounded-lg border bg-background px-3 hover:bg-accent" onClick={() => invoke(offer)}>
          {t('pluginSettings.dshGoMessageRead', { defaultValue: '允许读取回复' })}
        </button>
        <button type="button" className="min-h-9 rounded-lg border bg-background px-3 hover:bg-accent" onClick={() => setOffer(null)}>
          {t('pluginSettings.dshGoCopyCancel', { defaultValue: '取消' })}
        </button>
      </>}
      {effects && <DshGoActionEffects offer={effects} sessionId={sessionId} onNotice={setNotice} />}
      {audio && <div className="flex w-full flex-wrap items-center gap-2">
        {(caption?.text || typeof caption?.progress === 'number') && <div className="w-full rounded-lg bg-muted px-3 py-2 text-sm" aria-label={t('pluginSettings.dshGoCaption', { defaultValue: '朗读字幕' })}>
          {caption.text && <p>{caption.text}</p>}
          {typeof caption.progress === 'number' && <progress className="block h-1.5 w-full" max={1} value={caption.progress}
            aria-label={t('pluginSettings.dshGoCaptionProgress', { defaultValue: '朗读进度' })} />}
        </div>}
        {audio.url ? <audio ref={audioElement} controls autoPlay src={audio.url} className="max-w-full"
          onEnded={() => endAudio('audio.ended')} onError={() => endAudio('audio.error')} />
          : <button type="button" className="min-h-9 rounded-lg border bg-background px-3 hover:bg-accent" onClick={() => loadAudio(audio.lease)}>
            {t('pluginSettings.dshGoLoadAudio', { defaultValue: '加载朗读音频' })}
          </button>}
        {audio.voice && typeof navigator.mediaDevices?.getUserMedia === 'function' && <button type="button"
          className="min-h-9 rounded-lg border bg-background px-3 hover:bg-accent" aria-pressed={voiceState === 'active'} onClick={() => {
            if (voiceState !== 'off') {
              microphone.current?.abort();
              microphone.current = null;
              setVoiceState('off');
            } else void enableInterrupt();
          }}>
          {voiceState === 'active'
            ? t('pluginSettings.dshGoVoiceOff', { defaultValue: '关闭说话打断' })
            : voiceState === 'requesting'
              ? t('pluginSettings.dshGoVoiceCancel', { defaultValue: '取消开启麦克风' })
              : t('pluginSettings.dshGoVoiceOn', { defaultValue: '允许麦克风打断朗读' })}
        </button>}
        <button type="button" className="min-h-9 rounded-lg border bg-background px-3 hover:bg-accent" onClick={() => endAudio('audio.stopped')}>
          {t('pluginSettings.dshGoStopAudio', { defaultValue: '关闭朗读' })}
        </button>
      </div>}
      {notice && <p role="status">{notice}</p>}
    </div>}
  </>;
}
