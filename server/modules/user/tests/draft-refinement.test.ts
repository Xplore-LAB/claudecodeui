import assert from 'node:assert/strict';
import test from 'node:test';

import { refineDraft } from '../draft-refinement.service.js';

test('refines a draft as data and preserves its references', async (t) => {
  const endpoint = 'http://localhost:8000/v1/chat/completions';
  const model = 'test-editor';
  for (const [key, value] of Object.entries({
    CLOUDCLI_DRAFT_REFINEMENT_URL: endpoint,
    CLOUDCLI_DRAFT_REFINEMENT_MODEL: model,
  })) {
    const previous = process.env[key];
    process.env[key] = value;
    t.after(() => {
      if (previous === undefined) delete process.env[key];
      else process.env[key] = previous;
    });
  }

  const draft = '那个，先读 @data/results.csv，别改 `test.py`。';
  const edited = '先读 @data/results.csv。请保留 `test.py`。';
  const fetchMock = t.mock.method(globalThis, 'fetch', async (url: Parameters<typeof fetch>[0], options?: RequestInit) => {
    assert.equal(url, endpoint);
    const body = JSON.parse(String(options?.body));
    assert.equal(body.model, model);
    assert.equal(body.messages[0].role, 'system');
    assert.deepEqual(body.messages[1], { role: 'user', content: draft });
    assert.equal(options?.redirect, 'error');
    assert.doesNotMatch(body.messages[0].content, /focus/);
    assert.deepEqual(body.response_format, { type: 'json_object' });
    assert.ok(body.max_tokens >= 768);
    const content = [
      JSON.stringify({ text: edited }),
      JSON.stringify({ text: '先读结果。' }),
      'broken',
      JSON.stringify({ text: '' }),
    ][fetchMock.mock.callCount()];
    return Response.json({ choices: [{ finish_reason: 'stop', message: { content } }] });
  });

  const signal = new AbortController().signal;
  await assert.rejects(refineDraft('  ', signal), { code: 'DRAFT_REFINEMENT_EMPTY' });
  await assert.rejects(refineDraft('x'.repeat(8_001), signal), { code: 'DRAFT_REFINEMENT_LIMIT' });
  assert.deepEqual(await refineDraft(draft, signal), { text: edited });
  for (let i = 0; i < 3; i++) {
    await assert.rejects(refineDraft(draft, signal), { code: 'DRAFT_REFINEMENT_FAILED' });
  }
  assert.equal(fetchMock.mock.callCount(), 4);
});
