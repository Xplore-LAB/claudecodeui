import assert from 'node:assert/strict';
import test from 'node:test';

import type { Request, Response } from 'express';

import providerRouter from '@/modules/providers/provider.routes.js';
import { sessionsService } from '@/modules/providers/services/sessions.service.js';

test('terminal HTTP handler forwards attachment-only messages, rejects invalid arrays and keeps text-only requests compatible', async () => {
  const route = providerRouter.stack.find((layer) => layer.route?.path === '/sessions/:sessionId/terminal-messages')?.route;
  assert.ok(route);
  const handler = route.stack[0]?.handle;
  assert.ok(handler);
  const original = sessionsService.sendTerminalMessage;
  const calls: unknown[][] = [];
  sessionsService.sendTerminalMessage = async (...args) => { calls.push(args); return { submittedAt: 123 }; };
  const invoke = (body: unknown) => new Promise<unknown>((resolve, reject) => {
    handler({ params: { sessionId: 'original' }, body } as unknown as Request, { json: resolve } as unknown as Response, reject);
  });
  try {
    const attachments = [{ path: '/home/test/.cloudcli/assets/paper.pdf', name: 'paper.pdf' }];
    const result = await invoke({ message: '', requestId: 'attachment-1', attachments });
    assert.deepEqual(calls[0], ['original', '', 'attachment-1', attachments]);
    assert.deepEqual(result, { success: true, data: { delivered: true, requestId: 'attachment-1', submittedAt: 123 } });
    await invoke({ message: '普通消息', requestId: 'plain-1' });
    assert.deepEqual(calls[1], ['original', '普通消息', 'plain-1']);
    await assert.rejects(invoke({ message: 'hello', requestId: 'bad', attachments: 'invalid' }), { code: 'INVALID_TERMINAL_ATTACHMENTS' });
    await assert.rejects(invoke({ message: 'hello', requestId: 'many', attachments: Array(11).fill(attachments[0]) }), { code: 'INVALID_TERMINAL_ATTACHMENTS' });
    await assert.rejects(invoke({ message: 1, requestId: 'invalid' }), { code: 'INVALID_TERMINAL_MESSAGE' });
    assert.equal(calls.length, 2);
  } finally { sessionsService.sendTerminalMessage = original; }
});
