import { authenticatedFetch } from '@/shared/api';

export async function readDshGoEvents(
  query: Record<string, string>, signal: AbortSignal, receive: (event: Record<string, unknown>) => void,
  path = 'panel-stream',
) {
  const response = await authenticatedFetch(`/api/plugins/dsh-go/${path}?${new URLSearchParams(query)}`, { signal });
  if (!response.ok || !response.body || !response.headers.get('content-type')?.includes('application/x-ndjson')) return;

  const reader = response.body.getReader();
  const decoder = new TextDecoder();
  let buffered = '';
  try {
    while (!signal.aborted) {
      const { done, value } = await reader.read();
      if (done) break;
      const lines = (buffered + decoder.decode(value, { stream: true })).split('\n');
      buffered = lines.pop() ?? '';
      if (buffered.length > 65_536) break;
      for (const line of lines) {
        if (!line || line.length > 65_536) continue;
        const event: unknown = JSON.parse(line);
        if (event && typeof event === 'object' && !Array.isArray(event)) receive(event as Record<string, unknown>);
      }
    }
  } finally {
    await reader.cancel().catch(() => undefined);
    reader.releaseLock();
  }
}
