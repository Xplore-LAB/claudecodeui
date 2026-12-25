type ReadTeamHub = (path: string, options: { token: string }) => Promise<Response>;

type SpeechMessage = {
  id: string;
  tenant_id: string;
  room_id: string;
  message_kind: string;
  author: { kind: string; id: string };
  segments: { type: string; content?: string }[];
};

function localWorker(origin?: string) {
  if (!origin) return undefined;
  try {
    const url = new URL(origin);
    if (url.protocol !== 'http:' || !['localhost', '127.0.0.1', '[::1]'].includes(url.hostname)
      || url.username || url.password || url.pathname !== '/' || url.search || url.hash) return undefined;
    return new URL('/synthesize', url);
  } catch {
    return undefined;
  }
}

function spokenText(segments: SpeechMessage['segments']) {
  const text = segments.filter(segment => segment.type === 'text')
    .map(segment => segment.content ?? '').join('')
    .replace(/```[\s\S]*?(?:```|$)|~~~[\s\S]*?(?:~~~|$)/g, ' ')
    .replace(/!?\[([^\]\n]*)\]\([^)\n]*\)/g, '$1')
    .replace(/<https?:\/\/[^>]+>|https?:\/\/[^\s，。]+/g, ' ')
    .replace(/^[ \t]*(?:#{1,6}|>|[-*+] |\d+\. )\s*/gm, '')
    .replace(/[`*_~]/g, '')
    .replace(/\s+/g, ' ').trim();
  return text;
}

function speechParts(text: string) {
  const chars = Array.from(text);
  const parts: string[] = [];
  for (let start = 0; start < chars.length;) {
    let end = Math.min(start + 100, chars.length);
    if (end < chars.length) {
      // Prefer a sentence end or comma without making the segments too short.
      for (let i = end - 1; i >= start + 45; i--) {
        if (/[。！？!?，,；;\s]/.test(chars[i])) {
          end = i + 1;
          break;
        }
      }
    }
    const part = chars.slice(start, end).join('').trim();
    if (/[\p{L}\p{N}]/u.test(part)) parts.push(part);
    start = end;
  }
  return parts;
}

async function generateAudio(worker: URL | undefined, text: string) {
  if (!worker) return undefined;
  try {
    const response = await fetch(worker, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ text }),
      redirect: 'error',
      signal: AbortSignal.timeout(35000),
    });
    if (!response.ok || response.headers.get('content-type') !== 'audio/mpeg') {
      await response.body?.cancel();
      return undefined;
    }
    const engine = response.headers.get('X-Linger-Speech-Engine');
    const audio = Buffer.from(await response.arrayBuffer());
    if (!audio.length) return undefined;
    return { audio, ...(engine === 'chattts' || engine === 'kokoro' ? { engine } : {}) };
  } catch {
    return undefined;
  }
}

/** Used by the native Linger gateway to read aloud only committed replies by the account's personal agent. */
export function createLingerSpeechService(readTeamHub: ReadTeamHub, workerOrigin?: string, fallbackOrigin?: string) {
  const worker = localWorker(workerOrigin);
  const fallback = localWorker(fallbackOrigin);

  return async function synthesize(tenant: string, room: string, messageId: string, token: string, part: number | 'count' = 0) {
    if (!worker && !fallback) return { status: 503 } as const;
    const account = await readTeamHub(`/v0/tenants/${tenant}/another-me`, { token });
    if (!account.ok) return { status: 404 } as const;
    const personal = await account.json() as { room_id?: string; agent_actor_id?: string };
    if (personal.room_id !== room || !personal.agent_actor_id) return { status: 404 } as const;

    const reply = await readTeamHub(`/v0/rooms/${room}/messages/${messageId}`, { token });
    if (!reply.ok) return { status: 404 } as const;
    const message = await reply.json() as SpeechMessage;
    if (message.id !== messageId || message.room_id !== room || message.tenant_id !== tenant
      || message.message_kind !== 'conversation' || message.author.kind !== 'agent'
      || message.author.id !== personal.agent_actor_id) return { status: 404 } as const;

    const parts = speechParts(spokenText(message.segments));
    if (!parts.length) return { status: 422 } as const;
    if (part === 'count') return { status: 200, count: parts.length } as const;
    const text = parts[part];
    if (!text) return { status: 404 } as const;
    const audio = await generateAudio(worker, text) ?? await generateAudio(fallback, text);
    return audio ? { status: 200, ...audio } as const : { status: 503 } as const;
  };
}
