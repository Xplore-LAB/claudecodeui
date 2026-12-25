import assert from 'node:assert/strict';
import { test } from 'node:test';

import { createNormalizedMessage, withIntelligentUiHint } from '@/shared/utils.js';

test('presentation guidance reaches opted-in turns without leaking into CloudCLI history', () => {
  const command = 'Compare A and B.';
  const prompt = withIntelligentUiHint(`/ui ${command}`, true);
  assert.match(prompt, /^Compare A and B\.\n\n<cloudcli-presentation-v1>/);
  assert.match(prompt, /fenced cloudcli-ui block/);
  assert.match(prompt, /fenced dsh-ui block/);
  assert.match(prompt, /"type":"pie"/);
  assert.match(prompt, /"type":"mermaid"/);
  assert.match(prompt, /"type":"visio"/);
  assert.match(prompt, /"type":"form"/);
  assert.match(prompt, /"type":"calculator"/);
  assert.match(prompt, /"type":"actions"/);
  assert.match(prompt, /"type":"trend"/);
  assert.equal(createNormalizedMessage({ kind: 'text', provider: 'codex', role: 'user', content: prompt }).content, `/ui ${command}`);
  assert.equal(createNormalizedMessage({ kind: 'text', provider: 'codex', role: 'assistant', content: prompt }).content, prompt);
});

test('presentation guidance leaves other clients, empty prompts and commands alone', () => {
  assert.equal(withIntelligentUiHint('Compare A and B.', false), 'Compare A and B.');
  for (const command of ['', '  ', '  /status', '!pwd']) {
    assert.equal(withIntelligentUiHint(command, true), command);
  }
});

test('/ui sends an explicit panel request and preserves the original command in chat history', () => {
  const original = '/ui Compare A and B.';
  const prompt = withIntelligentUiHint(original, true);
  assert.match(prompt, /^Compare A and B\./);
  assert.match(prompt, /Include at least one valid cloudcli-ui panel/);
  assert.equal(createNormalizedMessage({ kind: 'text', provider: 'codex', role: 'user', content: prompt }).content, original);
  assert.equal(withIntelligentUiHint(original, false), original);
  assert.equal(withIntelligentUiHint('/ui', true), '/ui');
  assert.equal(withIntelligentUiHint('/uikit test', true), '/uikit test');
});

test('ordinary prompts omit automatic visualization guidance', () => {
  const command = 'Compare A and B.';
  for (const locale of ['zh-CN', 'en-US']) {
    assert.equal(withIntelligentUiHint(command, true, locale), command);
  }
});

test('history strips the earlier automatic routing preference as well', () => {
  const command = 'Compare A and B.';
  const previous = withIntelligentUiHint(`/ui ${command}`, true).split(' The user explicitly requested')[0]
    + ' Use plain Markdown for greetings, short factual answers, explanations, and code. Prefer panels when they make data comparisons or choices easier to inspect. Use forms when you need the user to provide structured input.';
  assert.equal(createNormalizedMessage({ kind: 'text', provider: 'codex', role: 'user', content: previous }).content, command);
});

test('history restores turns saved before calculator and action guidance was introduced', () => {
  for (const original of ['/ui Compare A and B.']) {
    const previous = withIntelligentUiHint(original, true).split(' For what-if questions')[0];
    assert.equal(createNormalizedMessage({ kind: 'text', provider: 'codex', role: 'user', content: previous }).content, original);
  }
});

test('history preserves text and attachment metadata from pre-DSH presentation guidance', () => {
  for (const original of ['/ui Compare A and B.']) {
    const previous = withIntelligentUiHint(original, true).split(' For composable summaries')[0];
    const suffix = '\n\nAttachment: sample.csv';
    assert.equal(createNormalizedMessage({ kind: 'text', provider: 'codex', role: 'user', content: previous + suffix }).content, original + suffix);
  }
});

test('shared Chrome handoff guidance works with or without the visualization preference', (t) => {
  const previous = process.env.CLOUDCLI_NOVNC_DIRECTORY;
  process.env.CLOUDCLI_NOVNC_DIRECTORY = '/opt/novnc';
  t.after(() => {
    if (previous === undefined) delete process.env.CLOUDCLI_NOVNC_DIRECTORY;
    else process.env.CLOUDCLI_NOVNC_DIRECTORY = previous;
  });

  const suffix = '\n\nAttachment: screenshot.png';
  for (const [command, enabled] of [['Open the login page.', false], ['Open the login page.', true], ['/ui Open the login page.', true]] as const) {
    const prompt = withIntelligentUiHint(command, enabled, 'en');
    assert.match(prompt, /\[Open server browser\]\(#server-browser\)/);
    assert.equal(createNormalizedMessage({ kind: 'text', provider: 'codex', role: 'user', content: prompt + suffix }).content, command + suffix);
  }
  assert.equal(withIntelligentUiHint('/status', true), '/status');
  const oldPrompt = '<cloudcli-server-browser-v1>Earlier handoff instructions.</cloudcli-server-browser-v1>\n\nOpen the login page.';
  assert.equal(createNormalizedMessage({ kind: 'text', provider: 'codex', role: 'user', content: oldPrompt }).content, 'Open the login page.');
});
