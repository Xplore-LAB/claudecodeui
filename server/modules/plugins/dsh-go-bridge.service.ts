import { formatDshGoUsageCopy, formatDshGoUsageStrip, readDshGoUsage } from './dsh-go-session-usage.service.js';
import { saveDshGoSessionNote } from './dsh-go-session-notes.service.js';

import WebSocket from 'ws';

import { sessionsDb } from '@/modules/database/index.js';
import { AppError, isWorkspaceSessionVisible } from '@/shared/utils.js';

export type DshGoActionSurface = 'composer.actions' | 'message.actions' | 'session.actions' | 'composer.tools';

const usagePlugin = 'dsh-go-example-usage';
const protocol = '/dsh-go/v1';
const loopbackHosts = new Set(['127.0.0.1', '[::1]']);
const sessionCookie = /^dsh-auth-[\w-]+=[^;\s,]+$/;
const maxResponseBytes = 1024 * 1024;
const readableCommands = new Set(['help', 'models', 'cost', 'status']);
const packagePattern = /^(?:@[a-z0-9._-]+\/)?[a-z0-9][a-z0-9._-]*$/i;
const audioTypes = new Set(['audio/mpeg', 'audio/wav', 'audio/ogg', 'audio/mp4', 'audio/aac']);
const imageTypes = new Set(['image/png', 'image/jpeg', 'image/webp', 'image/gif']);
const panelIdPattern = /^[A-Za-z0-9][A-Za-z0-9_.-]{0,39}$/;

function mergeUsagePatch(base: unknown, patch: unknown): unknown {
  if (!patch || typeof patch !== 'object' || Array.isArray(patch)) return patch;
  const entries = new Map(Object.entries(base && typeof base === 'object' && !Array.isArray(base) ? base : {}));
  for (const [key, value] of Object.entries(patch)) {
    if (value === null) entries.delete(key);
    else entries.set(key, mergeUsagePatch(entries.get(key), value));
  }
  return Object.fromEntries(entries);
}

function actionOutcome(effects: unknown, panelId: string) {
  if (!Array.isArray(effects)) return { accepted: false };
  const copy = effects.find(effect => effect?.type === 'copy' && typeof effect.text === 'string'
    && Buffer.byteLength(effect.text) <= 4096);
  const insert = effects.find(effect => effect?.type === 'insert' && typeof effect.text === 'string'
    && effect.text.trim().length > 0 && Buffer.byteLength(effect.text) <= 4096);
  const link = effects.find(effect => effect?.type === 'link' && typeof effect.url === 'string'
    && Buffer.byteLength(effect.url) <= 2048);
  const url = link ? URL.parse(link.url) : null;
  const linkUrl = url && url.protocol === 'https:' &&
    !url.username && !url.password ? url.toString() : undefined;
  // DSH Go validates open targets against the invoking plugin's manifest.
  const openPanel = effects.find(effect => effect?.type === 'open' && typeof effect.page === 'string' &&
    effect.page.startsWith('panel:') && panelIdPattern.test(effect.page.slice(6)));
  const command = effects.find(effect => effect?.type === 'command' && readableCommands.has(effect.name) && !effect.args);
  const panelUpdates = effects.flatMap(effect => {
    if (effect?.id !== panelId) return [];
    if (effect.type === 'refresh') return [{ type: 'refresh' }];
    if (effect.type === 'patch' && effect.data && typeof effect.data === 'object' &&
        !Array.isArray(effect.data) && Buffer.byteLength(JSON.stringify(effect.data)) <= 16_384) {
      return [{ type: 'patch', data: effect.data as Record<string, unknown> }];
    }
    return [];
  });
  const toast = !copy && !insert && !linkUrl && effects.find(effect =>
    effect?.type === 'toast' && typeof effect.text === 'string' && Buffer.byteLength(effect.text) <= 512);
  return {
    accepted: true,
    ...(command ? { commandName: command.name as string } : {}),
    ...(insert ? { insertText: insert.text as string } : {}),
    ...(copy ? { copyText: copy.text as string } : {}),
    ...(linkUrl ? { linkUrl } : {}),
    ...(toast ? { toastText: toast.text as string } : {}),
    ...(openPanel ? { openPanelId: openPanel.page.slice(6) as string } : {}),
    ...(panelUpdates.length ? { panelUpdates } : {}),
  };
}

/** Transport for the plugins module's configured local DSH Go runtime. */
export function createDshGoBridge(origin: string, readToken: string | (() => Promise<string>), grants: readonly string[] = []) {
  const host = new URL(origin);
  if (host.protocol !== 'http:' || !loopbackHosts.has(host.hostname) ||
      host.pathname !== '/' || host.search || host.hash || host.username || host.password || !readToken) {
    throw new Error('DSH Go bridge requires a loopback HTTP origin and a login token.');
  }

  const allowed = new Set(grants);
  const panelActions = (pkg: string, id: string) => {
    const prefix = `${pkg}/${id}:`;
    return [...allowed].filter(grant => grant.startsWith(prefix)).map(grant => grant.slice(prefix.length));
  };

  let login: Promise<string> | undefined;

  async function authenticate() {
    const url = new URL('/', host);
    const token = typeof readToken === 'string' ? readToken : await readToken();
    if (!token) throw new Error('DSH Go bridge login token is unavailable.');
    url.searchParams.set('token', token);
    const response = await fetch(url, { redirect: 'manual', signal: AbortSignal.timeout(3000) });
    await response.body?.cancel();
    const cookie = response.headers.getSetCookie()
      .map(header => header.split(';', 1)[0])
      .find(value => sessionCookie.test(value));
    if (response.status !== 303 || !cookie) throw new Error('DSH Go rejected bridge authentication.');
    return cookie;
  }

  async function request(path: string, body?: object, signal?: AbortSignal, image = false, bytes?: Uint8Array<ArrayBuffer>, audio = false): Promise<unknown> {
    try {
      login ??= authenticate();
      const cookie = await login;
      const response = await fetch(new URL(protocol + path, host), {
        method: body || bytes ? 'POST' : 'GET',
        headers: {
          Cookie: cookie,
          Origin: host.origin,
          ...(bytes ? { 'Content-Type': 'application/octet-stream' } : body ? { 'Content-Type': 'application/json' } : {}),
        },
        body: bytes ?? (body ? JSON.stringify(body) : undefined),
        redirect: 'error',
        signal: signal ? AbortSignal.any([signal, AbortSignal.timeout(7000)]) : AbortSignal.timeout(7000),
      });
      if (!response.ok) {
        if (response.status === 401) login = undefined;
        await response.body?.cancel();
        const statusCode = [404, 409, 429].includes(response.status) ? response.status : 502;
        throw new AppError('DSH Go did not accept the plugin request.', { code: 'DSH_GO_REQUEST_FAILED', statusCode });
      }
      const mime = response.headers.get('content-type')?.split(';', 1)[0] ?? '';
      if (audio && !audioTypes.has(mime)) {
        await response.body?.cancel();
        throw new AppError('Unsupported DSH Go audio format.', { code: 'DSH_GO_AUDIO_FORMAT', statusCode: 502 });
      }
      if (image && !imageTypes.has(response.headers.get('content-type')?.split(';', 1)[0] ?? '')) {
        await response.body?.cancel();
        throw new AppError('DSH Go asset is not a supported image.', { code: 'DSH_GO_INVALID_ASSET', statusCode: 404 });
      }
      if (!response.body) throw new Error('DSH Go returned an empty response.');
      const reader = response.body.getReader();
      const chunks: Uint8Array[] = [];
      let length = 0;
      try {
        while (true) {
          const { value, done } = await reader.read();
          if (done) break;
          length += value.byteLength;
          if (length > (audio ? 16 * 1024 * 1024 : maxResponseBytes)) throw new Error('DSH Go response exceeded the size limit.');
          chunks.push(value);
        }
      } finally {
        await reader.cancel();
      }
      const responseBytes = Buffer.concat(chunks, length);
      if (audio) return { mime, bytes: responseBytes };
      return image ? { base64: responseBytes.toString('base64') } : JSON.parse(responseBytes.toString('utf8')) as unknown;
    } catch (error) {
      if (error instanceof AppError) throw error;
      login = undefined;
      // A failed POST may already have run the plugin, so never retry it automatically.
      throw new AppError('The local DSH Go bridge is unavailable.', { code: 'DSH_GO_UNAVAILABLE', statusCode: 502 });
    }
  }

  function validatePanel(pkg: string, id: string) {
    if (!packagePattern.test(pkg) || !panelIdPattern.test(id)) {
      throw new AppError('Invalid DSH Go plugin panel.', { code: 'DSH_GO_INVALID_PANEL', statusCode: 400 });
    }
  }

  async function runStream(
    locale: string, signal: AbortSignal,
    ready: (conn: string, socket: WebSocket) => void,
    receive: (event: Record<string, unknown>, socket: WebSocket) => void,
    features?: string[],
  ): Promise<void> {
    if (signal.aborted) return;
    login ??= authenticate();
    let cookie: string;
    try {
      cookie = await login;
    } catch {
      login = undefined;
      throw new AppError('The local DSH Go bridge is unavailable.', { code: 'DSH_GO_UNAVAILABLE', statusCode: 502 });
    }
    if (signal.aborted) return;

    const url = new URL(protocol + '/stream', host);
    url.protocol = 'ws:';
    return new Promise((resolve, reject) => {
      const socket = new WebSocket(url, {
        headers: { Cookie: cookie, Origin: host.origin },
        maxPayload: 64 * 1024,
        handshakeTimeout: 4000,
      });
      let connected = false;
      const timer = setTimeout(() => socket.terminate(), 5000);
      const abort = () => socket.terminate();
      signal.addEventListener('abort', abort, { once: true });
      socket.on('open', () => {
        socket.send(JSON.stringify({ t: 'hello', v: [1], locale, features }));
      });
      socket.on('message', bytes => {
        try {
          const event: Record<string, unknown> = JSON.parse(bytes.toString());
          if (!connected && event?.t === 'welcome' && event.v === 1 && typeof event.conn === 'string') {
            connected = true;
            clearTimeout(timer);
            ready(event.conn, socket);
            return;
          }
          if (connected && event && typeof event === 'object') receive(event, socket);
        } catch {
          socket.terminate();
        }
      });
      socket.once('error', () => {
        login = undefined;
        if (!signal.aborted) reject(new AppError('DSH Go panel stream closed.', { code: 'DSH_GO_STREAM_FAILED', statusCode: 502 }));
      });
      socket.once('close', () => {
        clearTimeout(timer);
        signal.removeEventListener('abort', abort);
        if (!connected && !signal.aborted) {
          reject(new AppError('DSH Go did not open the panel stream.', { code: 'DSH_GO_STREAM_FAILED', statusCode: 502 }));
        } else resolve();
      });
    });
  }

  function panelScope(sessionId: unknown): Record<string, string> {
    if (sessionId === undefined || sessionId === '') return {};
    if (typeof sessionId !== 'string' || !/^[^\u0000-\u001f\u007f]{1,256}$/.test(sessionId)) {
      throw new AppError('Invalid DSH Go session scope.', { code: 'DSH_GO_INVALID_SCOPE', statusCode: 400 });
    }
    return { sessionId };
  }

  function subscribePanel(
    pkg: string, id: string, locale: string, rev: string | undefined,
    signal: AbortSignal, emit: (event: Record<string, unknown>) => void, sessionId?: unknown,
  ) {
    validatePanel(pkg, id);
    const scope = panelScope(sessionId);
    const showUsage = pkg === usagePlugin && (id === 'usage' || id === 'today');
    let snapshot: Record<string, unknown> | undefined;
    let latestRev = '';
    let fingerprint = '';
    let updating = false;
    let tick = 0;
    async function publishUsage() {
      if (!snapshot || updating || signal.aborted) return;
      updating = true;
      try {
        const usage = await readDshGoUsage(scope.sessionId);
        if (signal.aborted || !snapshot) return;
        const original = snapshot.data;
        const base = original && typeof original === 'object' && !Array.isArray(original) ? original : {};
        const data = id === 'usage' ? { ...base, ...usage }
          : { ...base, text: formatDshGoUsageStrip(usage, locale) };
        const signature = JSON.stringify(data);
        if (signature === fingerprint) return;
        fingerprint = signature;
        emit({ ...snapshot, t: 'data', data, rev: `cloudcli-${++tick}` });
      } catch {
        if (!signal.aborted && snapshot) emit(snapshot);
      } finally {
        updating = false;
      }
    }
    const timer = showUsage ? setInterval(() => void publishUsage(), 2500) : undefined;
    return runStream(locale, signal, (_conn, socket) => {
      socket.send(JSON.stringify({ t: 'sub', sub: 'panel', pkg, id, rev: showUsage ? undefined : rev, scope }));
    }, (event, socket) => {
      if (event.sub !== 'panel') return;
      if (showUsage && event.t === 'data' && typeof event.rev === 'string') {
        snapshot = event;
        latestRev = event.rev;
        void publishUsage();
      } else if (showUsage && event.t === 'patch' && snapshot && event.base === latestRev && typeof event.rev === 'string') {
        // DSH Go patches replace or remove top-level usage fields, which can
        // contain their own merge patches.
        snapshot = { ...snapshot, data: mergeUsagePatch(snapshot.data, event.merge) };
        latestRev = event.rev;
        void publishUsage();
      } else if (event.t === 'data' || event.t === 'patch' || event.t === 'stale' || event.t === 'sync') emit(event);
      if (event.t === 'end') socket.close();
    }).finally(() => clearInterval(timer));
  }

  const selections = new Map<string, { owner: string; stream: string; panelId: string; signal: AbortSignal; close: () => void }>();

  function lookupSelection(id: string, owner: string) {
    const selection = /^[A-Za-z0-9_-]{32}$/.test(id) ? selections.get(id) : undefined;
    if (!selection || !owner || selection.owner !== owner || selection.signal.aborted) {
      throw new AppError('File selection is unavailable.', { code: 'DSH_GO_FILE_SELECTION', statusCode: 404 });
    }
    return selection;
  }

  async function panelMicroChannel(pkg: string, id: string, locale: string, signal?: AbortSignal) {
    const query = new URLSearchParams({ locale, features: 'micro' });
    const result = await request(`/contributions?${query}`, undefined, signal) as {
      plugins?: { pkg: string; native?: boolean; contributes?: {
        panels?: { id: string; ready?: boolean; micro?: string }[]; micro?: { id: string }[];
      } }[];
    };
    const plugin = result.plugins?.find(row => row.pkg === pkg && row.native);
    const channel = plugin?.contributes?.panels?.find(panel => panel.id === id && panel.ready)?.micro;
    return channel && panelIdPattern.test(channel) && plugin?.contributes?.micro?.some(entry => entry.id === channel)
      ? channel : undefined;
  }

  type Caption = { text?: string; progress?: number };
  const audioLeases = new Map<string, {
    owner: string; pkg: string; src: string; key?: string; socket: WebSocket;
    overlay: boolean; voice: boolean; caption?: Caption; listeners: Set<(caption: Caption) => void>; signal: AbortSignal;
  }>();

  function audioLease(id: string, owner: string) {
    const lease = /^[A-Za-z0-9_-]{32}$/.test(id) ? audioLeases.get(id) : undefined;
    if (!lease || !owner || lease.owner !== owner || lease.socket.readyState !== WebSocket.OPEN) {
      throw new AppError('Audio lease unavailable.', { code: 'DSH_GO_AUDIO_LEASE', statusCode: 404 });
    }
    return lease;
  }

  async function invokeWithStream(body: { id: string; [key: string]: unknown }, locale: string, clientSignal?: AbortSignal, pickerOwner?: string, audioOwner?: string) {
    const signal = clientSignal
      ? AbortSignal.any([clientSignal, AbortSignal.timeout(64_000)])
      : AbortSignal.timeout(64_000);
    const lifetime = new AbortController();
    let retained = false;
    const streamSignal = pickerOwner || audioOwner
      ? AbortSignal.any([AbortSignal.timeout(5 * 60_000), lifetime.signal])
      : AbortSignal.any([signal, lifetime.signal]);
    let onConnection!: (conn: string) => void;
    const connection = new Promise<string>(resolve => { onConnection = resolve; });
    let onTerminal!: (frame: Record<string, unknown>) => void;
    const terminal = new Promise<Record<string, unknown>>(resolve => { onTerminal = resolve; });
    let audioSocket: WebSocket | undefined;
    let activeAudioId: string | undefined;
    const streamClosed = runStream(locale, streamSignal, (conn, socket) => {
      audioSocket = socket;
      onConnection(conn);
    }, frame => {
      // Each invoke owns its connection. Buffer its terminal frame even if it
      // arrives before the HTTP response has identified the pending id.
      if (frame.t === 'done' || frame.t === 'void') onTerminal(frame);
      const lease = activeAudioId && audioLeases.get(activeAudioId);
      if (lease && frame.t === 'micro.data' && frame.sub === 'caption' && frame.data && typeof frame.data === 'object') {
        const data = frame.data as Record<string, unknown>;
        const caption: Caption = {
          ...(typeof data.text === 'string' && data.text.length <= 480 ? { text: data.text } : {}),
          ...(typeof data.progress === 'number' && Number.isFinite(data.progress) &&
            data.progress >= 0 && data.progress <= 1 ? { progress: data.progress } : {}),
        };
        lease.caption = caption;
        for (const listener of lease.listeners) listener(caption);
      }
    }, pickerOwner ? ['files'] : audioOwner ? ['audio', 'overlay', 'micro', 'voice'] : undefined).then(() => {
      throw new AppError('DSH Go action stream closed.', { code: 'DSH_GO_STREAM_FAILED', statusCode: 502 });
    });
    try {
      const stream = await Promise.race([connection, streamClosed]);
      const result = await request('/invoke', { ...body, stream }, signal);
      if (!result || typeof result !== 'object') return { accepted: false };
      const pending = 'pending' in result ? result.pending : undefined;
      if (!pending) {
        const effects = 'effects' in result ? result.effects : undefined;
        const picker = pickerOwner && Array.isArray(effects) ? effects.find(effect =>
          (effect?.type === 'pickFile' || effect?.type === 'pickImage') &&
          typeof effect.request === 'string' && /^[A-Za-z0-9_-]{32}$/.test(effect.request) &&
          Number.isInteger(effect.maxFiles) && effect.maxFiles >= 1 && effect.maxFiles <= 4) : undefined;
        if (picker && pickerOwner && !signal.aborted && selections.size < 8) {
          const id: string = picker.request;
          const close = () => { selections.delete(id); lifetime.abort(); };
          selections.set(id, { owner: pickerOwner, stream, panelId: body.id, signal: streamSignal, close });
          streamSignal.addEventListener('abort', close, { once: true });
          void streamClosed.catch(close);
          retained = true;
          return { accepted: true, filePicker: { id, type: picker.type, maxFiles: picker.maxFiles } };
        }
        const clip = audioOwner && Array.isArray(effects) ? effects.find(effect =>
          effect?.type === 'audio' && effect.op === 'play' &&
          typeof effect.src === 'string' && /^media:[A-Za-z0-9][A-Za-z0-9_.-]{0,39}$/.test(effect.src) &&
          typeof effect.lease === 'string' && /^[A-Za-z0-9_-]{32}$/.test(effect.lease) &&
          (effect.key === undefined || typeof effect.key === 'string' && /^[A-Za-z0-9_-]{1,128}$/.test(effect.key))) : undefined;
        if (clip && audioOwner && audioSocket && typeof body.pkg === 'string' &&
            !signal.aborted && audioLeases.size < 8) {
          const lease: string = clip.lease;
          const stop = () => { audioLeases.delete(lease); lifetime.abort(); };
          const overlay = (effects as Record<string, unknown>[]).find(effect =>
            effect?.type === 'overlay' && effect.op === 'show' && effect.lease === lease &&
            typeof effect.id === 'string' && panelIdPattern.test(effect.id));
          const voice = (effects as Record<string, unknown>[]).some(effect =>
            effect?.type === 'voice' && effect.op === 'start' && effect.lease === lease);
          let overlayDescriptor: { text?: string; channel?: string } | undefined;
          if (overlay) {
            try {
              const query = new URLSearchParams({ locale, features: 'audio,overlay,micro' });
              const choices = await request(`/contributions?${query}`, undefined, signal) as {
                plugins?: { pkg: string; contributes?: {
                  overlays?: { id: string; channel?: string; text?: string }[];
                  micro?: { id: string }[];
                } }[];
              };
              const plugin = choices.plugins?.find(candidate => candidate.pkg === body.pkg);
              const match = plugin?.contributes?.overlays?.find(entry => entry.id === overlay.id);
              if (match) overlayDescriptor = {
                text: typeof match.text === 'string' ? match.text : undefined,
                channel: match.channel && panelIdPattern.test(match.channel) &&
                  plugin?.contributes?.micro?.some(channel => channel.id === match.channel) ? match.channel : undefined,
              };
            } catch {
              // Playback is still available if the optional overlay cannot be resolved.
            }
          }
          if (signal.aborted || audioSocket.readyState !== WebSocket.OPEN) return { accepted: false };
          audioLeases.set(lease, { owner: audioOwner, pkg: body.pkg, src: clip.src.slice(6),
            key: clip.key, socket: audioSocket, overlay: Boolean(overlay), voice,
            caption: overlayDescriptor?.text ? { text: overlayDescriptor.text } : undefined,
            listeners: new Set(), signal: streamSignal });
          activeAudioId = lease;
          if (overlayDescriptor?.channel) audioSocket.send(JSON.stringify({
            t: 'micro.sub', sub: 'caption', pkg: body.pkg, id: overlayDescriptor.channel, scope: body.scope,
          }));
          streamSignal.addEventListener('abort', stop, { once: true });
          void streamClosed.catch(stop);
          retained = true;
          return { accepted: true, audioLease: lease, voice, hasCaption: Boolean(overlayDescriptor?.channel || overlayDescriptor?.text) };
        }
        return actionOutcome(effects, body.id);
      }
      if (typeof pending !== 'object' || !('id' in pending) || typeof pending.id !== 'string') return { accepted: false };
      const done = await Promise.race([terminal, streamClosed]);
      return actionOutcome(done.pending === pending.id && done.t === 'done' ? done.effects : undefined, body.id);
    } finally {
      if (!retained) lifetime.abort();
    }
  }

  return {
    subscribePanel,
    subscribePanelCaption: async (
      pkg: string, id: string, locale: string, sessionId: unknown,
      signal: AbortSignal, emit: (caption: Caption) => void,
    ) => {
      validatePanel(pkg, id);
      const scope = panelScope(sessionId);
      const channel = await panelMicroChannel(pkg, id, locale, signal);
      if (!channel) throw new AppError('No caption declared for this DSH Go panel.', {
        code: 'DSH_GO_PANEL_CAPTION', statusCode: 404,
      });
      await runStream(locale, signal, (_conn, socket) => {
        socket.send(JSON.stringify({ t: 'micro.sub', sub: 'panel-caption', pkg, id: channel, scope }));
      }, (frame, socket) => {
        if (frame.sub !== 'panel-caption') return;
        if (frame.t === 'micro.end') socket.close();
        if (frame.t !== 'micro.data' || !frame.data || typeof frame.data !== 'object') return;
        const { text } = frame.data as Record<string, unknown>;
        emit(typeof text === 'string' && text.length <= 480 ? { text } : {});
      }, ['micro']);
    },
    readAudio: async (owner: string, id: string) => {
      const lease = audioLease(id, owner);
      const pkg = lease.pkg.split('/').map(encodeURIComponent).join('/');
      const query = new URLSearchParams({ lease: id });
      if (lease.key) query.set('key', lease.key);
      return await request(`/media/${pkg}/${lease.src}?${query}`, undefined, undefined, false, undefined, true) as { mime: string; bytes: Buffer };
    },
    subscribeAudioCaption: (owner: string, id: string, signal: AbortSignal, emit: (caption: Caption) => void) => {
      const lease = audioLease(id, owner);
      if (lease.caption) emit(lease.caption);
      if (lease.signal.aborted || signal.aborted) return Promise.resolve();
      const lifetime = AbortSignal.any([lease.signal, signal]);
      return new Promise<void>(resolve => {
        lease.listeners.add(emit);
        lifetime.addEventListener('abort', () => {
          lease.listeners.delete(emit);
          resolve();
        }, { once: true });
      });
    },
    endAudio: (owner: string, id: string, event: unknown) => {
      const lease = audioLease(id, owner);
      if (event !== 'audio.ended' && event !== 'audio.stopped' && event !== 'audio.error' &&
          !(event === 'voice.speechStart' && lease.voice)) {
        throw new AppError('Invalid audio event.', { code: 'DSH_GO_AUDIO_EVENT', statusCode: 400 });
      }
      // Retire the local lease immediately. The socket drains the event first.
      audioLeases.delete(id);
      const events = [event, ...(lease.voice ? ['voice.stopped'] : []),
        ...(lease.overlay ? ['overlay.closed'] : [])];
      for (const [index, capabilityEvent] of events.entries()) lease.socket.send(JSON.stringify({
        t: 'cap.event', seq: index + 1, lease: id, event: capabilityEvent,
      }));
      lease.socket.close();
      return { accepted: true };
    },
    uploadSelectedFile: async (owner: string, id: string, name: string, mediaType: string, bytes: unknown) => {
      const selection = lookupSelection(id, owner);
      if (!Buffer.isBuffer(bytes) || bytes.length > 8 * 1024 * 1024 || !name || name.length > 256 || mediaType.length > 128) {
        throw new AppError('Invalid selected file.', { code: 'DSH_GO_FILE_INVALID', statusCode: 400 });
      }
      const query = new URLSearchParams({ stream: selection.stream, name, mediaType: mediaType || 'application/octet-stream' });
      await request(`/files/${id}/upload?${query}`, undefined, selection.signal, false, new Uint8Array(bytes));
      return { uploaded: true };
    },
    finishFileSelection: async (owner: string, id: string, status: unknown) => {
      const selection = lookupSelection(id, owner);
      if (status !== 'selected' && status !== 'cancelled' && status !== 'error') {
        throw new AppError('Invalid file selection status.', { code: 'DSH_GO_FILE_INVALID', statusCode: 400 });
      }
      const query = new URLSearchParams({ stream: selection.stream });
      try {
        const result = await request(`/files/${id}/complete?${query}`, { status }, selection.signal);
        return actionOutcome(result && typeof result === 'object' && 'effects' in result ? result.effects : undefined,
          selection.panelId);
      } finally {
        selection.close();
      }
    },
    asset: (pkg: string, path: string) => {
      const segments = path.split('/');
      if (!packagePattern.test(pkg) || path.length > 1024 || !/\.(png|jpe?g|webp|gif)$/i.test(path) ||
          segments.some(segment => !segment || segment === '.' || segment === '..' || /[\\\x00-\x1f]/.test(segment))) {
        throw new AppError('Invalid DSH Go image path.', { code: 'DSH_GO_INVALID_ASSET', statusCode: 400 });
      }
      const assetPath = [...pkg.split('/'), ...segments].map(encodeURIComponent).join('/');
      return request(`/assets/${assetPath}`, undefined, undefined, true);
    },
    contributions: async (locale = '', surface?: DshGoActionSurface) => {
      const query = new URLSearchParams({ locale });
      if (surface) query.set('surfaces', surface);
      if (surface === 'message.actions' && [...allowed].some(grant => grant.startsWith('audio:message.actions:'))) {
        query.set('features', 'audio');
      }
      const contributions = await request(`/contributions?${query}`);
      if (!surface || !contributions || typeof contributions !== 'object') return contributions;
      return { ...contributions, allowedComposerActions: [...allowed]
        .filter(grant => grant.startsWith(surface + ':'))
        .map(grant => grant.slice(surface.length + 1)) };
    },
    invokeContextAction: async (surface: DshGoActionSurface, body: Record<string, unknown>, signal: AbortSignal, owner?: string) => {
      const { pkg, id, sessionId, messageId, locale } = body;
      const field = {
        'message.actions': 'message', 'composer.actions': 'clipboard', 'composer.tools': 'draft',
        'session.actions': undefined,
      }[surface];
      const context = field ? body[field] : undefined;
      if (typeof pkg !== 'string' || typeof id !== 'string') {
        throw new AppError('Invalid DSH Go context action.', { code: 'DSH_GO_INVALID_ACTION', statusCode: 400 });
      }
      validatePanel(pkg, id);
      if (!allowed.has(`${surface}:${pkg}/${id}`)) {
        throw new AppError('This DSH Go context action is not allowed.', { code: 'DSH_GO_ACTION_DENIED', statusCode: 403 });
      }
      if (field && (typeof context !== 'string' || Buffer.byteLength(context) > 16_384)) {
        throw new AppError('Invalid DSH Go action context.', { code: 'DSH_GO_INVALID_ACTION', statusCode: 400 });
      }
      const language = typeof locale === 'string' ? locale : '';
      if (surface === 'message.actions' && pkg === 'dsh-go-example-quick' && id === 'save-note') {
        const scope = panelScope(sessionId);
        if (!scope.sessionId) {
          throw new AppError('Conversation required to save a note.', { code: 'DSH_GO_INVALID_SCOPE', statusCode: 400 });
        }
        return saveDshGoSessionNote(scope.sessionId, context as string, language, signal);
      }
      const scope = panelScope(sessionId);
      if (surface === 'session.actions') {
        const session = scope.sessionId && sessionsDb.getSessionById(scope.sessionId);
        if (!session || session.isArchived || !isWorkspaceSessionVisible(session.provider, session.project_path, session.agent_id)) {
          throw new AppError('Conversation unavailable for a session action.', { code: 'DSH_GO_INVALID_SCOPE', statusCode: 404 });
        }
      }
      const audioOwner = surface === 'message.actions' && owner &&
        allowed.has(`audio:${surface}:${pkg}/${id}`) ? owner : undefined;
      return invokeWithStream({
        v: 1, pkg, id, surface,
        scope: { ...scope, ...(surface === 'message.actions' && messageId !== undefined
          ? { messageId: panelScope(messageId).sessionId } : {}) },
        ...(field ? { context: { [field]: context } } : {}), locale: language, userGesture: false,
      }, language, signal, undefined, audioOwner);
    },
    panel: async (pkg: string, id: string, locale: string, sessionId?: unknown) => {
      validatePanel(pkg, id);
      const query = new URLSearchParams({ locale, surfaces: 'composer.tools,session.actions,chat.panel', ...panelScope(sessionId) });
      const filePrefix = `files:${pkg}/${id}:`;
      if ([...allowed].some(grant => grant.startsWith(filePrefix))) query.set('features', 'files');
      const path = pkg.split('/').map(encodeURIComponent).join('/');
      const panel = await request(`/views/${path}/${encodeURIComponent(id)}?${query}`);
      if (!panel || typeof panel !== 'object' || Array.isArray(panel)) {
        throw new AppError('Invalid DSH Go panel response.', { code: 'DSH_GO_INVALID_RESPONSE', statusCode: 502 });
      }
      const usage = pkg === usagePlugin && id === 'usage'
        ? await readDshGoUsage(panelScope(sessionId).sessionId) : undefined;
      const data = 'data' in panel && panel.data && typeof panel.data === 'object' && !Array.isArray(panel.data)
        ? panel.data : {};
      const micro = await panelMicroChannel(pkg, id, locale).catch(() => undefined);
      return { ...panel, ...(usage ? { data: { ...data, ...usage } } : {}), micro, allowedActions: panelActions(pkg, id) };
    },
    invokePanel: async (pkg: string, id: string, action: string, value: unknown, locale: string, signal?: AbortSignal, sessionId?: unknown, pickerOwner?: string) => {
      validatePanel(pkg, id);
      if (action.length < 1 || action.length > 64 || Buffer.byteLength(JSON.stringify(value ?? null)) > 4096) {
        throw new AppError('Invalid DSH Go panel action.', { code: 'DSH_GO_INVALID_ACTION', statusCode: 400 });
      }
      if (!allowed.has(`${pkg}/${id}:${action}`)) {
        throw new AppError('This DSH Go plugin action is not allowed.', { code: 'DSH_GO_ACTION_DENIED', statusCode: 403 });
      }
      const scope = panelScope(sessionId);
      const filesOwner = pickerOwner && allowed.has(`files:${pkg}/${id}:${action}`) ? pickerOwner : undefined;
      const outcome = await invokeWithStream(
        { v: 1, pkg, id, surface: 'panel', action, value, locale, scope, userGesture: Boolean(filesOwner) }, locale, signal, filesOwner,
      );
      if (pkg !== usagePlugin || id !== 'usage' || action !== 'copy' || !('copyText' in outcome) ||
          typeof outcome.copyText !== 'string') return outcome;
      const usage = await readDshGoUsage(scope.sessionId);
      return { ...outcome, copyText: formatDshGoUsageCopy(usage, locale) };
    },
  };
}
