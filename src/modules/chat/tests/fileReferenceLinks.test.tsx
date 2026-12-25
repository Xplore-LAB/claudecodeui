import assert from 'node:assert/strict';

import { act, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { afterEach, beforeEach, test, vi } from 'vitest';

import { MarkdownWorkspaceContext } from '@/modules/chat/context/MarkdownWorkspaceContext';
import { IntelligentReplyDraftContext } from '@/modules/chat/context/IntelligentReplyDraftContext';
import { WorkspacePdfPreviewProvider } from '@/modules/paper-library';
import { RemoteBrowserProvider } from '@/modules/remote-browser';
import type { readApiJson } from '@/shared/api';

/**
 * Regression guard: what a file reference in a chat message hands to the
 * editor. Both suffix helpers are anchored at the end of the string, so a
 * reference picked up from the link text — which, unlike the href, keeps the
 * whitespace around it — used to reach the API with `:12 ` still attached and
 * answer a 404.
 */

const openFileInEditor = vi.fn();
const openDirectory = vi.fn();
const readFileBlob = vi.fn();
const startBrowserDownload = vi.fn();
const saveWorkspaceFileOnAndroid = vi.fn();
const readWorkspacePdfPage = vi.fn();
const translatePaperExcerpt = vi.fn();
const getRemoteBrowserUrl = vi.fn();

vi.mock('@/modules/command-palette', () => ({
  usePaletteOps: () => ({ openFileInEditor, openDirectory }),
}));
vi.mock('@/shared/api', async (importOriginal) => ({
  readApiJson: (await importOriginal<{ readApiJson: typeof readApiJson }>()).readApiJson,
  workspacePdfSource: (_projectId: string, path: string) => ({ url: path, httpHeaders: {} }),
  api: { readFileBlob: (...args: unknown[]) => readFileBlob(...args),
    readWorkspacePdfPage: (...args: unknown[]) => readWorkspacePdfPage(...args),
    translatePaperExcerpt: (...args: unknown[]) => translatePaperExcerpt(...args) },
  readWorkspaceDownload: (...args: unknown[]) => readFileBlob(...args),
  startBrowserDownload: (...args: unknown[]) => startBrowserDownload(...args),
  saveWorkspaceFileOnAndroid: (...args: unknown[]) => saveWorkspaceFileOnAndroid(...args),
  getRemoteBrowserUrl: (...args: unknown[]) => getRemoteBrowserUrl(...args),
}));

vi.mock('@/modules/paper-library/PaperReader', () => ({
  default: ({ initialPage, file, quote, region }: { initialPage: number; file: { url: string }; quote?: string; region?: string }) => <p data-url={file.url} data-quote={quote} data-region={region}>PDF page {initialPage}</p>,
}));

const { Markdown } = await import('@/modules/chat/transcript/Markdown');
const { default: StreamingMarkdown } = await import('@/modules/chat/transcript/StreamingMarkdown');

beforeEach(() => {
  readWorkspacePdfPage.mockReset().mockResolvedValue({ ok: false });
  translatePaperExcerpt.mockReset();
});

afterEach(() => {
  vi.useRealTimers();
  readFileBlob.mockReset();
  startBrowserDownload.mockReset();
  saveWorkspaceFileOnAndroid.mockReset();
  getRemoteBrowserUrl.mockReset();
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
});

const renderInProject = (markdown: string) => render(
  <MarkdownWorkspaceContext.Provider value={{ projectId: 'project-download' }}>
    <Markdown>{markdown}</Markdown>
  </MarkdownWorkspaceContext.Provider>,
);

const clickReference = (markdown: string, linkText: string) => {
  openFileInEditor.mockReset();
  openDirectory.mockReset();
  render(<Markdown>{markdown}</Markdown>);
  fireEvent.click(screen.getByText(linkText));
};

test('a `path:line` reference opens the path without its suffix, at that line', () => {
  clickReference('See [src/foo.ts:130](src/foo.ts:130).', 'src/foo.ts:130');
  assert.deepEqual(openFileInEditor.mock.calls[0], ['src/foo.ts', 130]);
});

test('whitespace around a reference taken from the link text is dropped', () => {
  clickReference('See [`src/foo.ts:12` ]().', 'src/foo.ts:12');
  assert.deepEqual(openFileInEditor.mock.calls[0], ['src/foo.ts', 12]);
});

test('a directory reference goes to the file tree, not the editor', () => {
  clickReference('See [decisions/](decisions/).', 'decisions/');
  assert.equal(openFileInEditor.mock.calls.length, 0);
  assert.deepEqual(openDirectory.mock.calls[0], ['decisions/']);
});

test('a plain file reference opens with no line', () => {
  clickReference('See [src/foo.ts](src/foo.ts).', 'src/foo.ts');
  assert.deepEqual(openFileInEditor.mock.calls[0], ['src/foo.ts', null]);
});

test('a Chinese file link is decoded after markdown URI normalization', () => {
  const path = '/home/researcher/workspace/实验资料/方法推导与设计依据.md';
  clickReference(`[方法文档](${path}:619)`, '方法文档');
  assert.deepEqual(openFileInEditor.mock.calls[0], [path, 619]);
});

test('an already encoded Chinese link opens its real file path', () => {
  const path = '/project/实验资料/引言与相关工作.md';
  clickReference(`[引言](${encodeURI(path)})`, '引言');
  assert.deepEqual(openFileInEditor.mock.calls[0], [path, null]);
});

test('Chinese filenames with spaces and reserved characters are decoded once', () => {
  const path = '/project/实验资料/报告 100% #1?.md';
  const href = path.split('/').map(encodeURIComponent).join('/');
  clickReference(`[实验报告](${href})`, '实验报告');
  assert.deepEqual(openFileInEditor.mock.calls[0], [path, null]);
});

test('Chinese directory links are decoded before opening the file tree', () => {
  clickReference('[实验目录](实验资料/)', '实验目录');
  assert.equal(openFileInEditor.mock.calls.length, 0);
  assert.deepEqual(openDirectory.mock.calls[0], ['实验资料/']);
});

test('literal percent escapes in link text are not decoded as a URL', () => {
  clickReference('[src/report%20draft.md]()', 'src/report%20draft.md');
  assert.deepEqual(openFileInEditor.mock.calls[0], ['src/report%20draft.md', null]);
});

test('a malformed escape in a local href does not break link activation', () => {
  clickReference('[report](src/report%E4.md)', 'report');
  assert.deepEqual(openFileInEditor.mock.calls[0], ['src/report%E4.md', null]);
});

test('external encoded URLs keep browser navigation', () => {
  clickReference('[论文](https://example.org/%E8%AE%BA%E6%96%87.pdf)', '论文');
  assert.equal(openFileInEditor.mock.calls.length, 0);
  assert.equal(openDirectory.mock.calls.length, 0);
  assert.equal(screen.getByText('论文').getAttribute('href'), 'https://example.org/%E8%AE%BA%E6%96%87.pdf');
});

test('the assistant handoff link opens the server browser and keeps it open when the reply finishes', async () => {
  getRemoteBrowserUrl.mockResolvedValue('/remote-browser/vnc.html#authorized');
  const content = '请先登录。[打开服务器浏览器](#server-browser)';
  const { rerender } = render(<StreamingMarkdown content={content} isStreaming />);
  assert.equal(getRemoteBrowserUrl.mock.calls.length, 0);
  fireEvent.click(screen.getByRole('link', { name: '打开服务器浏览器' }));
  await waitFor(() => assert.ok(screen.getByRole('dialog').querySelector('iframe')));
  const frame = screen.getByRole('dialog').querySelector('iframe');
  assert.equal(frame?.getAttribute('src'), '/remote-browser/vnc.html#authorized');

  rerender(<StreamingMarkdown content={`${content}\n\n登录后回复我。`} isStreaming={false} />);
  assert.equal(screen.getByRole('dialog').querySelector('iframe'), frame);
  assert.equal(getRemoteBrowserUrl.mock.calls.length, 1);
});

test('server browser stays connected when the chat replaces the message row', async () => {
  getRemoteBrowserUrl.mockResolvedValue('/remote-browser/vnc.html#authorized');
  const row = (key: string) => <StreamingMarkdown key={key} content="[打开服务器浏览器](#server-browser)" isStreaming={false} />;
  const { rerender } = render(<RemoteBrowserProvider>{row('before')}</RemoteBrowserProvider>);
  fireEvent.click(screen.getByRole('link'));
  await waitFor(() => assert.ok(screen.getByRole('dialog').querySelector('iframe')));
  const frame = screen.getByRole('dialog').querySelector('iframe');
  rerender(<RemoteBrowserProvider>{row('after')}</RemoteBrowserProvider>);
  assert.equal(screen.queryByRole('dialog')?.querySelector('iframe') === frame, true);
  assert.equal(getRemoteBrowserUrl.mock.calls.length, 1);
  fireEvent.keyDown(document, { key: 'Escape' });
  assert.equal(screen.queryByRole('dialog'), null);
});

test('non-assistant Markdown leaves the browser fragment as an ordinary link', () => {
  render(<Markdown>[普通片段](#server-browser)</Markdown>);
  assert.equal(screen.getByRole('link', { name: '普通片段' }).getAttribute('href'), '#server-browser');
  assert.equal(screen.queryByRole('dialog'), null);
  assert.equal(getRemoteBrowserUrl.mock.calls.length, 0);
});

test('archive links let the browser download a single file without a save picker or a blob in the page', async () => {
  const picker = vi.fn();
  vi.stubGlobal('showSaveFilePicker', picker);
  const path = '/project/研究资料/release/archive-no-weights.tar.gz';
  renderInProject(`[完整迁移包](<${path}>)`);
  const browser = screen.getByRole('button', { name: 'buttons.browserDownload archive-no-weights.tar.gz' });
  assert.ok(screen.getByRole('button', { name: 'buttons.pageDownload archive-no-weights.tar.gz' }));
  fireEvent.click(browser);
  assert.equal((await screen.findByRole('status')).textContent, 'buttons.browserDownloadStatus');
  assert.deepEqual(startBrowserDownload.mock.calls[0].slice(0, 2), ['project-download', path]);
  assert.equal(startBrowserDownload.mock.calls.length, 1);
  assert.equal(picker.mock.calls.length, 0);
  assert.equal(readFileBlob.mock.calls.length, 0);
});

test('the browser action is offered after a normal save failure and a blocked handoff leaves the retry available', async () => {
  readFileBlob.mockRejectedValueOnce(new TypeError('write failed'));
  startBrowserDownload.mockRejectedValueOnce(new Error('blocked'));
  renderInProject('[数据](data.bin)');
  const button = screen.getByRole<HTMLButtonElement>('button', { name: 'buttons.download data.bin' });
  fireEvent.click(button);
  fireEvent.click(await screen.findByRole('button', { name: 'buttons.browserDownload data.bin' }));
  assert.equal((await screen.findByRole('alert')).textContent, 'buttons.browserDownloadFailed');
  assert.equal(button.disabled, false);
});

test('the fallback is a clickable local save link with the original name and the same path as the preview', async () => {
  const filename = '报告 100% #1.xlsx';
  const path = '/project/实验资料/' + filename;
  const href = path.split('/').map(encodeURIComponent).join('/');
  const blob = new Blob([new Uint8Array([0x50, 0x4b, 0xff])]);
  readFileBlob.mockResolvedValue({ ok: true, blob: async () => blob });
  const createObjectURL = vi.fn((_blob: Blob) => 'blob:workspace-test');
  const revokeObjectURL = vi.fn();
  vi.stubGlobal('URL', Object.assign(class extends URL {}, { createObjectURL, revokeObjectURL }));

  openFileInEditor.mockClear();
  const { unmount } = renderInProject(`[实验报告](${href}:12)`);
  fireEvent.click(screen.getByRole('link', { name: '实验报告' }));
  assert.deepEqual(openFileInEditor.mock.calls, [[path, 12]]);
  fireEvent.click(screen.getByRole('button', { name: `buttons.download ${filename}` }));

  const save = await screen.findByRole('link', { name: 'buttons.saveFileToDevice' });
  assert.equal(save.getAttribute('href'), 'blob:workspace-test');
  assert.equal(save.getAttribute('download'), filename);
  assert.deepEqual(readFileBlob.mock.calls[0].slice(0, 2), ['project-download', path]);
  assert.equal(createObjectURL.mock.calls.length, 1);
  const [[downloadBlob]] = createObjectURL.mock.calls;
  assert.equal(downloadBlob.size, blob.size);
  assert.equal(downloadBlob.type, 'application/octet-stream');
  unmount();
  assert.deepEqual(revokeObjectURL.mock.calls, [['blob:workspace-test']]);
});

test.each([true, false])('streamed downloads show progress and rate (size known: %s)', async (knownSize) => {
  vi.useFakeTimers({ toFake: ['setInterval', 'clearInterval', 'performance'] });
  let stream: ReadableStreamDefaultController<Uint8Array>;
  const body = new ReadableStream<Uint8Array>({ start(controller) { stream = controller; } });
  const createObjectURL = vi.fn((_blob: Blob) => 'blob:workspace-progress-test');
  vi.stubGlobal('URL', Object.assign(class extends URL {}, { createObjectURL, revokeObjectURL: vi.fn() }));
  readFileBlob.mockResolvedValue(new Response(body, {
    headers: knownSize ? { 'X-CloudCLI-File-Size': '8192' } : {},
  }));

  const { unmount } = renderInProject('[录像](录像.mp4)');
  fireEvent.click(screen.getByRole('button', { name: 'buttons.download 录像.mp4' }));
  await act(async () => stream.enqueue(new Uint8Array(4096)));
  act(() => vi.advanceTimersByTime(500));

  const progress = screen.getByRole('progressbar');
  assert.equal(progress.getAttribute('value'), knownSize ? '4096' : null);
  assert.match(progress.parentElement?.textContent ?? '', knownSize ? /50%.*8\.0 KiB\/s/ : /4\.0 KiB.*8\.0 KiB\/s/);

  await act(async () => {
    stream.enqueue(new Uint8Array(4096));
    stream.close();
  });
  assert.equal(screen.getByRole('link', { name: 'buttons.saveFileToDevice' }).getAttribute('download'), '录像.mp4');
  assert.equal(createObjectURL.mock.calls[0][0].size, 8192);
  unmount();
});

test('the local file picker opens before the request and writes the original bytes', async () => {
  const blob = new Blob(['test']);
  const write = vi.fn();
  const close = vi.fn();
  const picker = vi.fn(async () => ({ createWritable: async () => ({ write, close }) }));
  vi.stubGlobal('showSaveFilePicker', picker);
  readFileBlob.mockImplementation(async () => {
    assert.deepEqual(picker.mock.calls, [[{ suggestedName: '报告.pdf' }]]);
    return { ok: true, body: null, blob: async () => blob };
  });
  renderInProject('[报告](报告.pdf)');
  fireEvent.click(screen.getByRole('button', { name: 'buttons.download 报告.pdf' }));
  assert.equal(picker.mock.calls.length, 1);
  assert.equal((await screen.findByRole('status')).textContent, 'buttons.savedToDevice');
  assert.deepEqual(write.mock.calls, [[blob]]);
  assert.equal(close.mock.calls.length, 1);
});

test('canceling the local picker leaves the file intact and does not request it', async () => {
  vi.stubGlobal('showSaveFilePicker', vi.fn().mockRejectedValue(new DOMException('Canceled', 'AbortError')));
  renderInProject('[报告](报告.pdf)');
  const button = screen.getByRole<HTMLButtonElement>('button', { name: 'buttons.download 报告.pdf' });
  fireEvent.click(button);
  await waitFor(() => assert.equal(button.disabled, false));
  assert.equal(readFileBlob.mock.calls.length, 0);
  assert.equal(screen.queryByRole('alert'), null);
});

test('the Android client opens its device picker and unsupported builds get a visible hint', () => {
  saveWorkspaceFileOnAndroid.mockReturnValueOnce('started').mockReturnValueOnce('unsupported');
  renderInProject('[报告](报告.pdf)');
  const button = screen.getByRole('button', { name: 'buttons.download 报告.pdf' });
  fireEvent.click(button);
  assert.equal(screen.getByRole('status').textContent, 'buttons.devicePickerOpened');
  fireEvent.click(button);
  assert.equal(screen.getByRole('alert').textContent, 'buttons.downloadAndroidUpgrade');
  assert.equal(readFileBlob.mock.calls.length, 0);
});

test('downloads are only offered for workspace file links', () => {
  renderInProject('[目录](实验资料/) [论文](https://example.com/paper.pdf)');
  assert.equal(screen.queryByRole('button'), null);
});

test('an unsuccessful download reports an error and allows a retry', async () => {
  readFileBlob.mockResolvedValue({ ok: false, status: 404 });
  renderInProject('[报告](报告.pdf)');
  const button = screen.getByRole('button', { name: 'buttons.download 报告.pdf' }) as HTMLButtonElement;
  fireEvent.click(button);
  assert.equal((await screen.findByRole('alert')).textContent, 'buttons.downloadFailed');
  assert.equal(button.disabled, false);
  fireEvent.click(button);
  await waitFor(() => assert.equal(readFileBlob.mock.calls.length, 2));
  await screen.findByRole('alert');
});

test('a workspace PDF citation opens the existing reader at its cited page', async () => {
  readFileBlob.mockResolvedValue({ ok: true, blob: async () => new Blob(['%PDF-']) });
  renderInProject('[图 9](实验资料/论文.pdf#page=15)');
  fireEvent.click(screen.getByRole('link', { name: '图 9' }));
  fireEvent.click(screen.getByRole('button', { name: 'papers.openFullReader' }));
  assert.equal((await screen.findByText('PDF page 15')).getAttribute('data-url'), '实验资料/论文.pdf');
  assert.equal(readFileBlob.mock.calls.length, 0);
  fireEvent.click(screen.getByRole('button', { name: 'papers.closePreview' }));
  assert.equal(screen.queryByText('PDF page 15'), null);
});

test('a workspace PDF citation forwards its decoded quote and region without changing the file path', async () => {
  renderInProject('[表 10](实验资料/论文.pdf#page=27&quote=Lifecycle%20transition&rect=0.2,0.3,0.4,0.1)');
  fireEvent.click(screen.getByRole('link', { name: '表 10' }));
  fireEvent.click(screen.getByRole('button', { name: 'papers.openFullReader' }));
  const reader = await screen.findByText('PDF page 27');
  assert.equal(reader.getAttribute('data-url'), '实验资料/论文.pdf');
  assert.equal(reader.getAttribute('data-quote'), 'Lifecycle transition');
  assert.equal(reader.getAttribute('data-region'), '0.2,0.3,0.4,0.1');
});

test('an Agent response can offer a saved evidence note only for an existing project reading request', () => {
  const request = '00000000-0000-4000-8000-000000000001';
  sessionStorage.setItem('cloudcli-paper-agent:' + request, JSON.stringify({
    projectId: 'project-download', path: '实验资料/论文.pdf',
    note: { title: '论文', page: 27, quote: 'unknown', edition: 'v2' },
  }));
  try {
    const content = '~~~paper-agent-note\n' + JSON.stringify({ request, comment: '阶段未知。' }) + '\n~~~';
    render(<MarkdownWorkspaceContext.Provider value={{ projectId: 'project-download' }}>
      <StreamingMarkdown content={content} isStreaming={false} />
    </MarkdownWorkspaceContext.Provider>);
    assert.ok(screen.getByRole('button', { name: 'papers.agentSave' }));
    assert.ok(screen.getByText('阶段未知。'));
    assert.match(screen.getByRole('link', { name: /论文/ }).getAttribute('href') ?? '', /#page=27&quote=unknown$/);
  } finally {
    sessionStorage.removeItem('cloudcli-paper-agent:' + request);
  }
});

test('workspace web PDF citations open a single-page preview before loading the full reader', async () => {
  readWorkspacePdfPage.mockResolvedValue({
    ok: true,
    json: async () => ({ page: 27, total: 36, image: 'aW1hZ2U=', width: 400, height: 600, areas: [], comments: [] }),
  });
  renderInProject('[表 10](实验资料/论文.pdf#page=27&quote=unknown)');
  fireEvent.click(screen.getByRole('link', { name: '表 10' }));
  assert.ok(await screen.findByText('27 / 36'));
  assert.deepEqual(readWorkspacePdfPage.mock.calls[0].slice(0, 4), ['project-download', '实验资料/论文.pdf', 27, { quote: 'unknown', rect: undefined }]);
  assert.equal(screen.queryByText('PDF page 27'), null);
  assert.equal(readFileBlob.mock.calls.length, 0);
  assert.equal(translatePaperExcerpt.mock.calls.length, 0);
});

test('the cited page and PDF excerpt stay available while translation runs or fails', async () => {
  const source = 'The method was evaluated only on a single plant.';
  readWorkspacePdfPage.mockResolvedValue({
    ok: true,
    json: async () => ({ page: 27, total: 36, image: 'aW1hZ2U=', width: 400, height: 600, areas: [], comments: [], excerpt: source }),
  });
  let release!: (response: Response) => void;
  translatePaperExcerpt.mockReturnValueOnce(new Promise<Response>((resolve) => { release = resolve; }))
    .mockResolvedValueOnce(new Response(JSON.stringify({ data: { text: '该方法仅在一家工厂进行了评估。' } })));
  renderInProject('[表 10](论文.pdf#page=27&rect=0.2,0.3,0.4,0.1)');
  fireEvent.click(screen.getByRole('link', { name: '表 10' }));
  assert.ok(await screen.findByText('27 / 36'));
  assert.ok(screen.getByText('papers.citationTranslating'));
  assert.deepEqual(readWorkspacePdfPage.mock.calls[0][3], { quote: undefined, rect: '0.2,0.3,0.4,0.1' });
  assert.deepEqual(translatePaperExcerpt.mock.calls[0].slice(0, 2), [source, 'zh-CN']);
  await act(async () => release(new Response(JSON.stringify({ error: 'Unavailable' }), { status: 503 })));
  assert.ok(screen.getByText('papers.citationTranslationError'));
  assert.ok(screen.getByText(source));
  fireEvent.click(screen.getByRole('button', { name: 'papers.reflowRetry' }));
  assert.ok(await screen.findByText('该方法仅在一家工厂进行了评估。'));
  assert.equal(readWorkspacePdfPage.mock.calls.length, 1);
});

test('the reading panel can be hidden and the reader can jump back to the opening citation', async () => {
  readWorkspacePdfPage.mockImplementation(async (_projectId, _path, page) => ({
    ok: true,
    json: async () => ({ page, total: 36, image: 'aW1hZ2U=', width: 400, height: 600, areas: [], comments: [] }),
  }));
  renderInProject('[表 10](论文.pdf#page=27&quote=unknown)');
  fireEvent.click(screen.getByRole('link', { name: '表 10' }));
  await screen.findByText('27 / 36');
  fireEvent.click(screen.getByRole('button', { name: 'papers.readingPanel' }));
  assert.equal(screen.queryByRole('complementary', { name: 'papers.readingPanel' }), null);

  const input = screen.getByRole('textbox', { name: 'papers.goToPage' }) as HTMLInputElement;
  fireEvent.change(input, { target: { value: '29' } });
  fireEvent.submit(input.form!);
  await screen.findByText('29 / 36');
  assert.deepEqual(readWorkspacePdfPage.mock.calls[1][3], { quote: undefined, rect: undefined });

  fireEvent.click(screen.getByRole('button', { name: 'papers.returnToCitation' }));
  await screen.findByText('27 / 36');
  assert.ok(screen.getByRole('complementary', { name: 'papers.readingPanel' }));
  assert.deepEqual(readWorkspacePdfPage.mock.calls[2][3], { quote: 'unknown', rect: undefined });
});

test('an open citation stays visible when the transcript and composer update', async () => {
  readWorkspacePdfPage.mockImplementation(async (_projectId, _path, page) => ({
    ok: true,
    json: async () => ({ page, total: 36, image: 'aW1hZ2U=', width: 400, height: 600, areas: [], comments: [] }),
  }));
  const conversation = (content: string, isStreaming: boolean, scopeKey = 'conversation-1') => (
    <MarkdownWorkspaceContext.Provider value={{ projectId: 'project-download' }}>
      <IntelligentReplyDraftContext.Provider value={() => true}>
        <WorkspacePdfPreviewProvider scopeKey={scopeKey}>
          <StreamingMarkdown key={isStreaming ? 'pending' : 'settled'} content={content} isStreaming={isStreaming} />
        </WorkspacePdfPreviewProvider>
      </IntelligentReplyDraftContext.Provider>
    </MarkdownWorkspaceContext.Provider>
  );
  const citation = '原文见[表 10](实验资料/论文.pdf#page=27)。';
  const { rerender } = render(conversation(citation, true));
  fireEvent.click(screen.getByRole('link', { name: '表 10' }));
  await screen.findByText('27 / 36');
  const dialog = screen.getByRole('dialog');

  rerender(conversation(`${citation}\n\n后续结论。`, false));
  assert.equal(screen.queryByRole('dialog'), dialog);
  assert.ok(screen.getByText('27 / 36'));
  assert.equal(readWorkspacePdfPage.mock.calls.length, 1);

  rerender(conversation('另一个会话。', false, 'conversation-2'));
  assert.equal(screen.queryByRole('dialog'), null);
});

test('a sandbox Word link uses the workspace editor with a decoded absolute path', () => {
  clickReference('[Word 版](sandbox:/repo/综述%20初稿.docx)', 'Word 版');
  assert.deepEqual(openFileInEditor.mock.calls[0], ['/repo/综述 初稿.docx', null]);
});

test('a sandbox PDF opens the project preview and refreshes the current page', async () => {
  readWorkspacePdfPage.mockImplementation(async (_id, _path, page) => ({
    ok: true,
    json: async () => ({ page, total: 6, image: 'aW1hZ2U=', width: 400, height: 600, areas: [], comments: [] }),
  }));
  renderInProject('[PDF 版](sandbox:/repo/综述%20初稿.pdf#page=3)');
  fireEvent.click(screen.getByRole('link', { name: 'PDF 版' }));
  await screen.findByText('3 / 6');
  fireEvent.click(screen.getByRole('button', { name: 'Refresh file' }));
  await waitFor(() => assert.equal(readWorkspacePdfPage.mock.calls.length, 2));
  assert.deepEqual(readWorkspacePdfPage.mock.calls[1].slice(0, 3), ['project-download', '/repo/综述 初稿.pdf', 3]);
  await screen.findByText('3 / 6');
});

test('sandbox syntax cannot turn a protocol-relative link into a local preview', () => {
  renderInProject('[outside](sandbox://example.org/file.pdf)');
  assert.ok(!screen.getByText('outside').getAttribute('href'));
  assert.equal(readWorkspacePdfPage.mock.calls.length, 0);
});

test('a local file URL uses the same decoded path for preview and download', () => {
  openFileInEditor.mockClear();
  renderInProject('[查看报告](file:///repo/报告%20初稿.md#L12-L14)');
  fireEvent.click(screen.getByRole('link', { name: '查看报告' }));
  assert.deepEqual(openFileInEditor.mock.calls.at(-1), ['/repo/报告 初稿.md', 12]);
  assert.ok(screen.getByRole('button', { name: 'buttons.download 报告 初稿.md' }));
});

test('protocol-relative URLs are not passed to the workspace editor', () => {
  clickReference('[外部文件](//example.org/report.pdf)', '外部文件');
  assert.equal(openFileInEditor.mock.calls.length, 0);
  assert.equal(screen.getByText('外部文件').getAttribute('href'), '//example.org/report.pdf');
});

test('a PDF page image that fails to display offers a retry and download', async () => {
  readWorkspacePdfPage.mockResolvedValue({
    ok: true,
    json: async () => ({ page: 1, total: 2, image: 'aW1hZ2U=', width: 400, height: 600, areas: [], comments: [] }),
  });
  renderInProject('[报告](/repo/报告.pdf#page=1)');
  fireEvent.click(screen.getByRole('link', { name: '报告' }));
  fireEvent.error(await screen.findByRole('img'));
  const dialog = screen.getByRole('dialog');
  assert.ok(dialog.querySelector('[role="alert"]'));
  const retry = [...dialog.querySelectorAll('button')].find(button => button.textContent === 'papers.reflowRetry');
  assert.ok(retry);
  assert.ok(dialog.querySelector('button[aria-label="buttons.download 报告.pdf"]'));
  fireEvent.click(retry);
  await waitFor(() => assert.equal(readWorkspacePdfPage.mock.calls.length, 2));
  assert.ok(await screen.findByRole('img'));
});

test.each([
  [403, 'application/json', 'papers.previewForbidden'],
  [404, 'application/json', 'papers.previewMissing'],
  [200, 'text/html; charset=utf-8', 'papers.previewUnexpected'],
])('PDF preview reports a specific error for HTTP %i and %s', async (status, mime, message) => {
  readWorkspacePdfPage.mockResolvedValue(new Response('', {
    status, headers: { 'content-type': mime },
  }));
  renderInProject('[报告](/repo/报告.pdf#page=1)');
  fireEvent.click(screen.getByRole('link', { name: '报告' }));
  assert.ok(await screen.findByText(message));
});

test('a same-origin server PDF URL opens the workspace sidebar and offers download', () => {
  openFileInEditor.mockClear();
  renderInProject(`[PDF](${window.location.origin}/home/operator/报告%20一.pdf)`);
  fireEvent.click(screen.getByRole('link', { name: 'PDF' }));
  assert.deepEqual(openFileInEditor.mock.calls.at(-1), ['/home/operator/报告 一.pdf', null]);
  assert.ok(screen.getByRole('button', { name: 'buttons.download 报告 一.pdf' }));
});

test('a PDF on another origin stays an external link even with a server-like path', () => {
  clickReference('[PDF](https://example.org/home/operator/report.pdf)', 'PDF');
  assert.equal(openFileInEditor.mock.calls.length, 0);
});
