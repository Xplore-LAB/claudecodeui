import { fireEvent, render, screen } from '@testing-library/react';
import { expect, test, vi } from 'vitest';

import { IntelligentReplyDraftContext } from '@/modules/chat/context/IntelligentReplyDraftContext';
import { Markdown } from '@/modules/chat/transcript/Markdown';
import StreamingMarkdown from '@/modules/chat/transcript/StreamingMarkdown';

const fence = (text: string) => ['```cloudcli-ui', text, '```'].join('\n');
const reply = fence(JSON.stringify({ version: 1, panels: [
  { type: 'metrics', title: 'Summary', items: [{ label: 'Total', value: 42 }] },
  { type: 'bar', title: 'Comparison', items: [{ label: 'A', value: -5 }, { label: 'B', value: 10 }] },
  { type: 'table', title: 'Results', columns: ['Name', 'Value'], rows: [['A', 12]] },
  { type: 'details', title: 'Method', text: '<script>Plain text</script>' },
] }));

test('an assistant reply combines prose with typed panels and expandable details', () => {
  const { container } = render(<StreamingMarkdown content={`Takeaway\n\n${reply}`} isStreaming={false} />);
  expect(screen.getByText('Takeaway')).toBeTruthy();
  expect(screen.getByText('42')).toBeTruthy();
  expect(screen.getByText('-5')).toBeTruthy();
  expect(screen.getByRole('table', { name: 'Results' })).toBeTruthy();
  const summary = screen.getByText('Method');
  fireEvent.click(summary);
  expect(summary.closest('details')?.open).toBe(true);
  expect(screen.getByText('<script>Plain text</script>')).toBeTruthy();
  expect(container.querySelector('script')).toBeNull();
});

test.each([
  '{',
  '{"version":2,"panels":[]}',
  '{"version":1,"panels":[{"type":"iframe","src":"https://example.test"}]}',
  '{"version":1,"panels":[{"type":"table","columns":["A","B"],"rows":[[1]]}]}',
])('invalid blocks fall back to fenced code: %s', (source) => {
  const { container } = render(<StreamingMarkdown content={fence(source)} isStreaming={false} />);
  expect(container.querySelector('[data-cloudcli-ui]')).toBeNull();
  expect(container.querySelector('code')?.textContent).toContain(source);
});

test('ordinary Markdown keeps the protocol block as code', () => {
  const { container } = render(<Markdown>{reply}</Markdown>);
  expect(container.querySelector('[data-cloudcli-ui]')).toBeNull();
  expect(container.querySelector('code')).toBeTruthy();
});

test('partial blocks become panels when the answer finishes', () => {
  const { container, rerender } = render(<StreamingMarkdown content={reply.slice(0, 40)} isStreaming />);
  expect(container.querySelector('[data-cloudcli-ui]')).toBeNull();
  rerender(<StreamingMarkdown content={reply} isStreaming={false} />);
  expect(screen.getByText('42')).toBeTruthy();
});

test('assistant forms place answers in the composer draft only on explicit submission', () => {
  const appendDraft = vi.fn((_response: string) => true);
  const content = fence(JSON.stringify({ version: 1, panels: [{
    type: 'form', title: 'Run options',
    fields: [
      { name: 'mode', type: 'select', label: 'Mode', options: ['Quick', 'Detailed'], required: true },
      { name: 'count', type: 'number', label: 'Count' },
    ],
  }] }));
  render(
    <IntelligentReplyDraftContext.Provider value={appendDraft}>
      <StreamingMarkdown content={content} isStreaming={false} />
    </IntelligentReplyDraftContext.Provider>,
  );

  fireEvent.change(screen.getByRole('combobox'), { target: { value: 'Detailed' } });
  fireEvent.change(screen.getByRole('spinbutton'), { target: { value: '4' } });
  expect(appendDraft).not.toHaveBeenCalled();
  fireEvent.click(screen.getByRole('button', { name: 'Add to draft' }));
  expect(JSON.parse(appendDraft.mock.calls[0][0])).toEqual({
    form: 'Run options',
    answers: [{ field: 'mode', label: 'Mode', value: 'Detailed' }, { field: 'count', label: 'Count', value: '4' }],
  });
  expect(screen.getByRole('status').textContent).toContain('Review it before sending');
});

test('an open block adds complete table rows in place while the assistant streams', () => {
  const prefix = '```cloudcli-ui\n{"version":1,"panels":[{"type":"table","title":"Forecast","columns":["City","High"],"rows":[["Beijing",9],["Shanghai",2';
  const { rerender } = render(<StreamingMarkdown content={prefix} isStreaming />);
  const table = screen.getByRole('table', { name: 'Forecast' });
  expect(table.textContent).toContain('Beijing');
  expect(table.textContent).not.toContain('Shanghai');

  const completeRows = prefix + '4],["Chongqing",20]';
  rerender(<StreamingMarkdown content={completeRows} isStreaming />);
  expect(screen.getByRole('table', { name: 'Forecast' })).toBe(table);
  expect(table.textContent).toContain('Shanghai24');
  expect(table.textContent).toContain('Chongqing20');

  rerender(<StreamingMarkdown content={completeRows + ']}]}\n```'} isStreaming={false} />);
  expect(screen.getByRole('table', { name: 'Forecast' }).textContent).toContain('Chongqing20');
});

test('a chart waits for a complete value and an invalid final block falls back to code', () => {
  const prefix = '```cloudcli-ui\n{"version":1,"panels":[{"type":"bar","items":[{"label":"A","value":1},{"label":"B","value":2';
  const { rerender } = render(<StreamingMarkdown content={prefix} isStreaming />);
  expect(screen.getByText('A')).toBeTruthy();
  expect(screen.queryByText('B')).toBeNull();

  rerender(<StreamingMarkdown content={prefix + '5}'} isStreaming />);
  expect(screen.getByText('25')).toBeTruthy();

  rerender(<StreamingMarkdown content={prefix + '5} broken\n```'} isStreaming={false} />);
  expect(screen.queryByText('25')).toBeNull();
  expect(screen.getByText(/broken/).tagName).toBe('CODE');
});

test('pie sectors and accessible legend control the same selection', () => {
  const content = fence(JSON.stringify({ version: 1, panels: [{
    type: 'pie', title: 'Weather', unit: 'days', items: [{ label: 'Cloudy', value: 3 }, { label: 'Sunny', value: 1 }],
  }] }));
  const { container } = render(<StreamingMarkdown content={content} isStreaming={false} />);
  const cloudy = screen.getByRole('button', { name: /Cloudy/ });
  const sunny = screen.getByRole('button', { name: /Sunny/ });
  fireEvent.click(cloudy);
  expect(cloudy.getAttribute('aria-pressed')).toBe('true');
  expect(screen.getByRole('status').textContent).toBe('Cloudy · 3 days · 75%');
  const sunnySlice = container.querySelectorAll('svg[viewBox="0 0 200 200"] path')[1];
  fireEvent.click(sunnySlice);
  expect(sunny.getAttribute('aria-pressed')).toBe('true');
  expect(screen.getByRole('status').textContent).toBe('Sunny · 1 days · 25%');
  fireEvent.click(sunny);
  expect(screen.queryByRole('status')).toBeNull();
});

test('table headers sort numerically and a search filters the visible rows', () => {
  const content = fence(JSON.stringify({ version: 1, panels: [{
    type: 'table', title: 'Forecast', columns: ['City', 'High'],
    rows: [['Shanghai', 24], ['Beijing', 9], ['Tianjin', 8]],
  }] }));
  render(<StreamingMarkdown content={content} isStreaming={false} />);
  const sort = screen.getByRole('button', { name: 'High' });
  fireEvent.click(sort);
  expect(sort.closest('th')?.getAttribute('aria-sort')).toBe('ascending');
  expect(screen.getAllByRole('row')[1].textContent).toContain('Tianjin8');
  fireEvent.click(sort);
  expect(screen.getAllByRole('row')[1].textContent).toContain('Shanghai24');
  fireEvent.change(screen.getByRole('searchbox'), { target: { value: 'BEIJ' } });
  expect(screen.queryByText('Shanghai')).toBeNull();
  expect(screen.getByText('Beijing')).toBeTruthy();
  fireEvent.change(screen.getByRole('searchbox'), { target: { value: 'none' } });
  expect(screen.getByRole('status').textContent).toContain('No matching rows');
});

test('selecting a bar toggles its highlight and ranking details', () => {
  render(<StreamingMarkdown content={reply} isStreaming={false} />);
  const bar = screen.getByRole('button', { name: 'B 10' });
  fireEvent.click(bar);
  expect(bar.getAttribute('aria-pressed')).toBe('true');
  expect(screen.getByRole('status').textContent).toContain('rank');
  fireEvent.click(bar);
  expect(bar.getAttribute('aria-pressed')).toBe('false');
  expect(screen.queryByRole('status')).toBeNull();
});

test('calculator inputs stay in sync and only append calculated values when requested', () => {
  const appendDraft = vi.fn((_response: string) => true);
  const content = fence(JSON.stringify({ version: 1, panels: [{
    type: 'calculator', title: 'Energy estimate',
    inputs: [{ id: 'watts', label: 'Power', unit: 'W', value: 35, min: 1, max: 200, step: 1 }],
    outputs: [{ label: 'Daily energy', unit: 'kWh', formula: ['watts', 24, '*', 1000, '/'] }],
  }] }));
  render(<IntelligentReplyDraftContext.Provider value={appendDraft}>
    <StreamingMarkdown content={content} isStreaming={false} />
  </IntelligentReplyDraftContext.Provider>);
  expect(screen.getByText('0.84 kWh')).toBeTruthy();
  const number = screen.getByRole('spinbutton', { name: 'Power (W)' }) as HTMLInputElement;
  const slider = screen.getByRole('slider', { name: 'Adjust Power (W)' }) as HTMLInputElement;
  fireEvent.change(slider, { target: { value: '50' } });
  expect(number.value).toBe('50');
  expect(screen.getByText('1.2 kWh')).toBeTruthy();
  expect(appendDraft).not.toHaveBeenCalled();
  fireEvent.click(screen.getByRole('button', { name: 'Add calculation to draft' }));
  expect(appendDraft).toHaveBeenCalledWith('Energy estimate\nPower: 50 W\nDaily energy: 1.2 kWh');
  fireEvent.change(number, { target: { value: '60' } });
  expect(slider.value).toBe('60');
  fireEvent.change(number, { target: { value: '999' } });
  expect(screen.getByText('—')).toBeTruthy();
  expect(screen.queryByRole('button', { name: 'Add calculation to draft' })).toBeNull();
  fireEvent.click(screen.getByRole('button', { name: 'Reset inputs' }));
  expect(screen.getByText('0.84 kWh')).toBeTruthy();
});

test('calculator rejects references outside declared inputs and unsafe operators', () => {
  for (const formula of [['undeclared'], ['watts', 'constructor'], ['watts', '+']]) {
    const content = fence(JSON.stringify({ version: 1, panels: [{
      type: 'calculator', title: 'Energy estimate', inputs: [{ id: 'watts', label: 'Power', value: 35, min: 1, max: 200 }],
      outputs: [{ label: 'Daily energy', formula }],
    }] }));
    const { container, unmount } = render(<StreamingMarkdown content={content} isStreaming={false} />);
    expect(container.querySelector('[data-cloudcli-ui]')).toBeNull();
    expect(container.querySelector('code')).toBeTruthy();
    unmount();
  }
});

test('follow-up actions wait for a completed response and place their prompt in the draft', () => {
  const appendDraft = vi.fn((_response: string) => true);
  const content = fence(JSON.stringify({ version: 1, panels: [{
    type: 'actions', items: [{ label: 'Check assumptions', prompt: 'Review the assumptions.' }],
  }] }));
  const surface = (isStreaming: boolean) => <IntelligentReplyDraftContext.Provider value={appendDraft}>
    <StreamingMarkdown content={isStreaming ? content.slice(0, -3) : content} isStreaming={isStreaming} />
  </IntelligentReplyDraftContext.Provider>;
  const { rerender } = render(surface(true));
  expect(screen.queryByRole('button', { name: 'Check assumptions' })).toBeNull();
  rerender(surface(false));
  expect(appendDraft).not.toHaveBeenCalled();
  fireEvent.click(screen.getByRole('button', { name: 'Check assumptions' }));
  expect(appendDraft).toHaveBeenCalledWith('Review the assumptions.');
});

test('trend spaces points by numeric x and highlights a selected point', () => {
  const content = fence(JSON.stringify({ version: 1, panels: [{
    type: 'trend', title: 'Trend', unit: 'kg',
    items: [{ x: 0, label: 'Day 1', value: 2 }, { x: 1, label: 'Day 2', value: 3 }, { x: 4, label: 'Day 5', value: 1 }],
  }] }));
  const { container } = render(<StreamingMarkdown content={content} isStreaming={false} />);
  expect(container.querySelector('polyline')?.getAttribute('points')).toBe('4,50 77,6 296,94');
  fireEvent.change(screen.getByRole('combobox', { name: 'Inspect trend point' }), { target: { value: '1' } });
  expect(container.querySelector('line')?.getAttribute('x1')).toBe('77');
});

const dshFence = (source: unknown) => ['```dsh-ui', typeof source === 'string' ? source : JSON.stringify(source), '```'].join('\n');

test('DSH Go native cards render nested display components and send only visible choices to the draft', () => {
  const appendDraft = vi.fn((_response: string) => true);
  const content = dshFence({ type: 'stack', title: 'DSH overview', children: [
    { type: 'row', children: [{ type: 'text', text: '**Overview text**' }, { type: 'metric', label: 'Total', value: 42 }] },
    { type: 'chart', kind: 'line', categories: ['Mon', 'Tue'], series: [{ name: 'Visits', values: [3, 7] }] },
    { type: 'compare', items: [{ title: 'Mode A', rows: [['Cost', 10]] }, { title: 'Mode B', rows: [['Cost', 20]] }] },
    { type: 'steps', items: [{ label: 'Running validation', status: 'current', detail: 'Review notes' }] },
    { type: 'callout', tone: 'warn', text: 'Check the source' },
    { type: 'options', id: 'method', multi: true, options: [{ label: 'Quick', value: 'hidden' }, { label: 'Detailed' }] },
    { type: 'confirm', id: 'confirm', confirmLabel: 'Proceed', cancelLabel: 'Stop' },
  ] });
  const { container } = render(<IntelligentReplyDraftContext.Provider value={appendDraft}>
    <StreamingMarkdown content={content} isStreaming={false} />
  </IntelligentReplyDraftContext.Provider>);
  for (const label of ['Overview text', '42', 'Visits', 'Mode A', 'Running validation', 'Review notes', 'Check the source']) {
    expect(screen.getAllByText(label).length).toBeGreaterThan(0);
  }
  expect(container.querySelector('[aria-current="step"]')).toBeTruthy();
  fireEvent.click(screen.getByRole('button', { name: 'Quick' }));
  fireEvent.click(screen.getByRole('button', { name: 'Detailed' }));
  expect(appendDraft).not.toHaveBeenCalled();
  fireEvent.click(screen.getByRole('button', { name: 'Add to draft' }));
  expect(appendDraft).toHaveBeenCalledWith('[dsh-ui reply] DSH overview\nSelected：Quick、Detailed');
  fireEvent.click(screen.getByRole('button', { name: 'Proceed' }));
  expect(appendDraft).toHaveBeenCalledWith('[dsh-ui reply] DSH overview\nConfirm：Proceed');
});

test('GenUI layout, tabs and table work while web-only blocks have an explicit fallback', () => {
  const content = dshFence({ title: 'GenUI overview', items: [
    { type: 'hero', value: '8.3', label: 'Score', delta: '+0.4' },
    { type: 'tabs', tabs: [{ label: 'Summary', items: [{ type: 'progress', value: 45 }] }, { label: 'Rows', items: [
      { type: 'table', columns: ['Name', 'Value'], rows: [['Observed', 42]] },
    ] }] },
    { type: 'file-tree', items: [] },
  ] });
  const { container, rerender } = render(<StreamingMarkdown content={content} isStreaming={false} />);
  expect(screen.getByText('8.3')).toBeTruthy();
  expect(screen.getByRole('progressbar')).toBeTruthy();
  fireEvent.click(screen.getByRole('button', { name: 'Rows' }));
  expect(screen.getByRole('table')).toBeTruthy();
  expect(screen.getByText('file-tree')).toBeTruthy();
  rerender(<StreamingMarkdown content={dshFence('{broken')} isStreaming={false} />);
  expect(container.querySelector('[data-dsh-ui]')).toBeNull();
  expect(container.querySelector('code')?.textContent).toContain('{broken');
});

test('DSH fences accept relaxed JSON in completed assistant replies only', () => {
  const content = dshFence('{type:"text", text:"DSH sample",}');
  const { container, rerender } = render(<StreamingMarkdown content={content.slice(0, -3)} isStreaming />);
  expect(container.querySelector('[data-dsh-ui]')).toBeNull();
  rerender(<StreamingMarkdown content={content} isStreaming={false} />);
  expect(screen.getByText('DSH sample')).toBeTruthy();
  rerender(<Markdown>{content}</Markdown>);
  expect(container.querySelector('[data-dsh-ui]')).toBeNull();
});

test('DSH v2 controls update bound values and an upstream formula locally before explicit submission', () => {
  const appendDraft = vi.fn((_response: string) => true);
  const content = dshFence({
    v: 2, type: 'form', title: 'Energy', submit: 'save', submitLabel: 'Use values',
    data: { price: 2, quantity: 3, agreed: false },
    children: [
      { type: 'number', label: 'Price', bind: 'data.price', min: 0, max: 10 },
      { type: 'stepper', label: 'Quantity', bind: 'data.quantity', min: 1, max: 5 },
      { type: 'toggle', label: 'Agreed', bind: 'data.agreed' },
      { type: 'metric', label: 'Total', value: { '=': 'data.price * data.quantity' } },
      { type: 'text', text: { '$': 'data.quantity' } },
    ],
  });
  render(<IntelligentReplyDraftContext.Provider value={appendDraft}>
    <StreamingMarkdown content={content} isStreaming={false} />
  </IntelligentReplyDraftContext.Provider>);
  expect(screen.getByText('6')).toBeTruthy();
  fireEvent.click(screen.getByRole('button', { name: 'Quantity +' }));
  expect(screen.getByText('8')).toBeTruthy();
  fireEvent.change(screen.getByRole('spinbutton', { name: 'Price' }), { target: { value: '5' } });
  expect(screen.getByText('20')).toBeTruthy();
  expect(appendDraft).not.toHaveBeenCalled();
  fireEvent.click(screen.getByRole('button', { name: 'Use values' }));
  const [marker, ...payload] = appendDraft.mock.calls[0][0].split('\n');
  expect(marker).toBe('[dsh-ui reply]');
  expect(JSON.parse(payload.join('\n'))).toEqual({
    title: 'Energy', values: { 'data.price': 5, 'data.quantity': 4, 'data.agreed': false },
  });
});

test('a stopped DSH fence with no closer stays readable as source', () => {
  const source = JSON.stringify({ type: 'text', text: 'The card is incomplete' });
  const { container } = render(<StreamingMarkdown content={'```dsh-ui\n' + source} isStreaming={false} />);
  expect(container.querySelector('[data-dsh-ui]')).toBeNull();
  expect(container.querySelector('code')?.textContent).toContain(source);
});
