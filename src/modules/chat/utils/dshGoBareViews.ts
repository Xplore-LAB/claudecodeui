import { useEffect, useState } from 'react';

const channel = 'cloudcli-dsh-go-v1';
const inputLimit = 256 * 1024;

/** A cheap probe to avoid booting Flutter for ordinary Markdown. Only the
 * pinned upstream parser decides whether a candidate is a view. */
export function mayContainBareDshView(source: string): boolean {
  if (source.length > inputLimit || !source.includes('{') || !source.includes('"')) return false;
  let fence: string | undefined;
  for (const line of source.split('\n')) {
    if (fence) {
      const trimmed = line.trim();
      if (trimmed.length >= fence.length && trimmed === fence[0].repeat(trimmed.length)) fence = undefined;
    } else {
      fence = /^\s{0,3}(`{3,}|~{3,})/.exec(line)?.[1];
      if (!fence && /^[\s\u0085]*\{/.test(line)) return true;
    }
  }
  return false;
}

let frame: HTMLIFrameElement | undefined;
let ready = false;
let nextId = 0;
const pending = new Map<number, { source: string; resolve: (normalized: string) => void }>();
const cache = new Map<string, string>();

function post(id: number, source: string) {
  frame?.contentWindow?.postMessage({ channel, type: 'normalize', requestId: id, payload: source }, location.origin);
}

function normalize(source: string, signal: AbortSignal): Promise<string> {
  const known = cache.get(source);
  if (known !== undefined) return Promise.resolve(known);
  if (typeof document === 'undefined' || typeof window === 'undefined') return Promise.resolve(source);
  if (!frame) {
    frame = document.createElement('iframe');
    frame.src = '/dsh-go-ui/index.html?normalize=1';
    frame.title = 'DSH Go view parser';
    frame.setAttribute('aria-hidden', 'true');
    frame.tabIndex = -1;
    // Keep the Flutter engine laid out; fully hidden frames can stall startup.
    frame.style.cssText = 'position:fixed;width:1px;height:1px;left:-100px;top:0;visibility:hidden;pointer-events:none;border:0';
    window.addEventListener('message', event => {
      if (event.origin !== location.origin || event.source !== frame?.contentWindow || event.data?.channel !== channel) return;
      if (event.data.type === 'ready') {
        ready = true;
        for (const [id, request] of pending) post(id, request.source);
      } else if (event.data.type === 'normalized' && typeof event.data.payload === 'string') {
        const request = pending.get(event.data.requestId);
        if (!request || event.data.payload.length > request.source.length * 4) return;
        if (cache.size >= 32) cache.delete(cache.keys().next().value!);
        cache.set(request.source, event.data.payload);
        request.resolve(event.data.payload);
      }
    });
    document.body.append(frame);
  }
  return new Promise(resolve => {
    const id = ++nextId;
    const timeout = window.setTimeout(() => finish(source), 15_000);
    const abort = () => finish(source);
    function finish(normalized: string) {
      window.clearTimeout(timeout);
      signal.removeEventListener('abort', abort);
      pending.delete(id);
      resolve(normalized);
    }
    if (signal.aborted) return abort();
    signal.addEventListener('abort', abort, { once: true });
    pending.set(id, { source, resolve: finish });
    if (ready) post(id, source);
  });
}

export function useDshGoBareViews(source: string, candidate: boolean): string {
  const [result, setResult] = useState<{ source: string; normalized: string }>();
  useEffect(() => {
    if (!candidate) return;
    const controller = new AbortController();
    void normalize(source, controller.signal).then(normalized => {
      if (!controller.signal.aborted) setResult({ source, normalized });
    });
    return () => controller.abort();
  }, [source, candidate]);
  return candidate ? cache.get(source) ?? (result?.source === source ? result.normalized : source) : source;
}
