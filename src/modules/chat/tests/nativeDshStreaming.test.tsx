import { fireEvent, render, waitFor } from '@testing-library/react';
import { expect, test, vi } from 'vitest';

import StreamingMarkdown from '@/modules/chat/transcript/StreamingMarkdown';

test('the native frame receives incremental fence content and a distinct final state', async () => {
  const origin = window.location.origin;
  vi.stubGlobal('fetch', vi.fn(async () => new Response(JSON.stringify({
    channel: 'cloudcli-dsh-go-v1',
    revision: '2068c27ec3b9022d18f08adbba4abf9564d905a4',
  }), { headers: { 'Content-Type': 'application/json' } })));

  const start = '```dsh-ui\n{"type":"text","text":"';
  const finished = start + 'Expanded"}\n```';
  const view = render(<StreamingMarkdown content={start} isStreaming />);
  try {
    const currentFrame = () => view.container.querySelector<HTMLIFrameElement>('iframe')?.contentWindow;
    async function requestFrame() {
      await waitFor(() => expect(currentFrame()).toBeTruthy());
      const frame = currentFrame()!;
      const post = vi.spyOn(frame, 'postMessage').mockImplementation(() => undefined);
      fireEvent(window, new MessageEvent('message', { source: frame, origin, data: { channel: 'cloudcli-dsh-go-v1', type: 'ready' } }));
      return post;
    }
    const stream = await requestFrame();
    expect(stream).toHaveBeenCalledWith(expect.objectContaining({ payload: expect.objectContaining({
      streaming: true, closed: false, canReply: false,
    }) }), origin);
    view.rerender(<StreamingMarkdown content={start + 'Expanded'} isStreaming />);
    expect(stream.mock.lastCall?.[0].payload.source).toContain('Expanded');
    const openedFrame = currentFrame();

    view.rerender(<StreamingMarkdown content={finished} isStreaming={false} />);
    expect(currentFrame()).toBe(openedFrame);
    expect(stream).toHaveBeenCalledWith(expect.objectContaining({ payload: expect.objectContaining({
      streaming: false, closed: true, canReply: false,
    }) }), origin);
    stream.mockRestore();
  } finally {
    view.unmount();
    vi.unstubAllGlobals();
    vi.restoreAllMocks();
  }
});
