import { act, cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import type { ComponentProps } from 'react';
import { afterEach, beforeAll, beforeEach, expect, test, vi } from 'vitest';

import { i18n } from '@/modules/i18n';
import ChatComposer from '@/modules/chat/composer/ChatComposer';
import { useTerminalChatComposer } from '@/modules/chat/hooks/useTerminalChatComposer';
import { useChatComposerState } from '@/modules/chat/hooks/useChatComposerState';
import { readDraftText, resetChatDrafts, writeDraftText } from '@/shared/chatDrafts';

const mocks = vi.hoisted(() => ({ queueAction: vi.fn(), send: vi.fn(), interrupt: vi.fn(), listModels: vi.fn(), switchModel: vi.fn(), sdkSend: vi.fn(), voice: vi.fn(), files: vi.fn(), upload: vi.fn(), activity: vi.fn(), subscribe: () => () => {} }));
vi.mock('@/modules/chat/hooks/useVoiceAvailable', () => ({ useVoiceAvailable: () => false }));
vi.mock('@/modules/chat/hooks/useVoiceInput', () => ({ useVoiceInput: (callback: unknown) => {
  mocks.voice(callback); return { state: 'idle', preview: '', toggle: () => {}, stop: () => {} };
} }));
vi.mock('@/shared/context/WebSocketContext', () => ({ useWebSocket: () => ({ subscribe: mocks.subscribe }) }));
vi.mock('@/shared/api', async (importOriginal) => ({
  ...await importOriginal<Record<string, unknown>>(),
  uploadChatAttachments: mocks.upload,
  api: { changeTerminalQueue: mocks.queueAction, interruptTerminalTurn: mocks.interrupt, terminalMessage: mocks.send, terminalActivity: mocks.activity, listTerminalModels: mocks.listModels, setTerminalModel: mocks.switchModel,
    commands: { list: vi.fn(async () => ({ ok: true, json: async () => ({ commands: [] }) })) },
    getFiles: mocks.files,
    providers: { codexQuota: vi.fn(async () => ({ ok: true, json: async () => ({ data: { windows: [{ durationMinutes: 300, remainingPercent: 75 }] } }) })), skills: vi.fn(async () => ({ ok: true, json: async () => ({ data: { skills: [] } }) })) },
    user: {
    savePreferences: vi.fn(async () => ({ ok: true })),
    drafts: vi.fn(async () => ({ ok: true, json: async () => ({ drafts: [] }) })),
    saveDraft: vi.fn(async () => ({ ok: true })), deleteDraft: vi.fn(async () => ({ ok: true })),
  } },
}));

const project = { projectId: 'terminal-project', fullPath: '/workspace', displayName: 'Terminal test' };
function TerminalChatComposer(props: Omit<Parameters<typeof useTerminalChatComposer>[0], 'enabled'> & { enabled?: boolean; sendByCtrlEnter?: boolean; showNativeReply?: boolean }) {
  const terminal = useTerminalChatComposer({ ...props, enabled: props.enabled ?? true });
  const editor = useChatComposerState({
    selectedProject: project, selectedSession: props.sessionId ? { id: props.sessionId } : null,
    currentSessionId: props.sessionId, provider: 'codex', permissionMode: 'default',
    cyclePermissionMode: () => {}, resolvePermissionModeForProvider: () => 'default',
    currentProviderModel: 'test-model', currentProviderEffort: 'max', isLoading: false,
    canAbortSession: false, tokenBudget: null, sendMessage: mocks.sdkSend,
    submitToTerminal: props.enabled === false ? undefined : terminal.submit,
    onTerminalCommand: props.enabled === false ? undefined : terminal.handleCommand,
    sendByCtrlEnter: props.sendByCtrlEnter, scrollToBottom: () => {}, addMessage: () => {},
    setIsUserScrolledUp: () => {}, setPendingPermissionRequests: () => {},
  });
  const shared: ComponentProps<typeof ChatComposer> = {
    pendingPermissionRequests: [], handlePermissionDecision: editor.handlePermissionDecision,
    handleGrantToolPermission: editor.handleGrantToolPermission, activity: null, isLoading: false,
    onAbortSession: editor.handleAbortSession, permissionMode: 'default', availablePermissionModes: [],
    onSelectPermissionMode: () => {}, providerLabel: 'Codex', effort: 'max', availableEffortOptions: [],
    onSelectEffort: () => {}, model: 'test-model', availableModelOptions: [], onSelectModel: () => {},
    modelsLoading: false, tokenBudget: null, onShowTokenUsage: editor.showCostModal,
    slashCommandsCount: editor.slashCommandsCount, onToggleCommandMenu: editor.handleToggleCommandMenu,
    hasInput: Boolean(editor.input.trim()), onClearInput: editor.handleClearInput, onSubmit: editor.handleSubmit,
    isDragActive: false, queuedDraft: null, isEditingSentMessage: false, onCancelEditMessage: () => {},
    scheduledMessages: [], onScheduleMessage: () => {}, onCancelScheduledMessage: () => {},
    onEditQueuedDraft: () => {}, onDeleteQueuedDraft: () => {}, attachedFiles: editor.attachedFiles, onRemoveAttachment: (index) => editor.setAttachedFiles((files) => files.filter((_, i) => i !== index)),
    fileErrors: new Map(), showFileDropdown: editor.showFileDropdown, filteredFiles: editor.filteredFiles,
    selectedFileIndex: editor.selectedFileIndex, onSelectFile: editor.selectFile,
    filteredCommands: editor.filteredCommands, selectedCommandIndex: editor.selectedCommandIndex,
    onCommandSelect: editor.handleCommandSelect, onCloseCommandMenu: editor.resetCommandMenuState,
    isCommandMenuOpen: editor.showCommandMenu, frequentCommands: [],
    getRootProps: editor.getRootProps as ComponentProps<typeof ChatComposer>['getRootProps'], getInputProps: editor.getInputProps as ComponentProps<typeof ChatComposer>['getInputProps'], openAttachmentPicker: editor.openAttachmentPicker,
    inputHighlightRef: editor.inputHighlightRef, renderInputWithMentions: editor.renderInputWithMentions,
    textareaRef: editor.textareaRef, input: editor.input, onVoiceTranscript: editor.handleVoiceTranscript,
    onInputChange: editor.handleInputChange, onTextareaClick: editor.handleTextareaClick,
    onTextareaKeyDown: editor.handleKeyDown, onTextareaPaste: editor.handlePaste,
    onTextareaScrollSync: editor.syncInputOverlayScroll, onTextareaInput: editor.handleTextareaInput,
    placeholder: 'Message Codex', sendByCtrlEnter: props.sendByCtrlEnter,
  };
  return <>
    {props.showNativeReply && <button type="button" onClick={() => void editor.sendNativeDshReply('[dsh-ui reply]\nConfirm')}>Native reply</button>}
    <ChatComposer {...shared} {...(props.enabled === false ? {} : terminal.composerProps)} />
  </>;
}
beforeAll(async () => {
  await i18n.changeLanguage('en');
  await i18n.loadNamespaces(['common', 'chat']);
});
beforeEach(() => {
  resetChatDrafts();
  sessionStorage.clear();
  mocks.files.mockResolvedValue({ ok: true, json: async () => [] });
  mocks.upload.mockReset().mockImplementation(async (files: File[]) => files.map((file) => ({
    path: `/home/test/.cloudcli/assets/${file.name}`, name: file.name, mimeType: file.type, size: file.size,
  })));
  vi.stubGlobal('URL', Object.assign(URL, { createObjectURL: vi.fn(() => 'blob:test'), revokeObjectURL: vi.fn() }));
  mocks.activity.mockResolvedValue({ ok: true, json: async () => ({ data: {
    state: 'unknown', startedAt: null, updatedAt: null, submittedAt: null,
  } }) });
});

async function selectFiles(container: HTMLElement, files: File[]) {
  await act(async () => { fireEvent.change(container.querySelector('input[type="file"]')!, { target: { files } }); });
}

test('terminal conversations use the default composer and its voice input without SDK controls', () => {
  const { container } = render(<TerminalChatComposer sessionId="default-view" onSent={vi.fn()} />);
  expect(container.querySelector('[data-slot="prompt-input"]')).toBeTruthy();
  expect(container.querySelector('[data-slot="prompt-input-textarea"]')).toBe(screen.getByRole('textbox'));
  expect(screen.getByRole('button', { name: 'Voice input' }).closest('details')?.open).toBe(false);
  container.querySelector('summary[aria-label="More actions"]')?.parentElement?.setAttribute('open', '');
  expect(screen.getByRole('button', { name: 'Voice input' })).toBeTruthy();
  expect(screen.queryByRole('button', { name: /schedule/i })).toBeNull();
  expect(screen.queryByText('test-model')).toBeNull();
});

test.each([true, false])('the album button adds photos to the draft with terminal mode %s', async (enabled) => {
  const onSent = vi.fn();
  const { container, rerender } = render(<TerminalChatComposer enabled={enabled} sessionId={`album-${enabled}-previous`} onSent={onSent} />);
  rerender(<TerminalChatComposer enabled={enabled} sessionId={`album-${enabled}`} onSent={onSent} />);
  const album = container.querySelector<HTMLInputElement>('input[type="file"][accept="image/*"]')!;
  const files = container.querySelector<HTMLInputElement>('input[type="file"]:not([accept])')!;
  expect(album.multiple).toBe(true);
  const openAlbum = vi.spyOn(album, 'click');
  const openFiles = vi.spyOn(files, 'click');
  fireEvent.click(screen.getByRole('button', { name: 'Add attachments' }));
  fireEvent.click(screen.getByRole('button', { name: 'Choose photos' }));
  expect(openAlbum).toHaveBeenCalledTimes(1);
  expect(openFiles).not.toHaveBeenCalled();
  const photos = ['one.jpg', 'two.jpg'].map((name) => new File(['jpeg'], name, { type: 'image/jpeg' }));
  await act(async () => { fireEvent.change(album, { target: { files: photos } }); });
  for (const photo of photos) expect(screen.getByAltText(photo.name)).toBeTruthy();
  expect(mocks.send).not.toHaveBeenCalled();
  expect(mocks.sdkSend).not.toHaveBeenCalled();
  fireEvent.click(screen.getByRole('button', { name: 'Add attachments' }));
  fireEvent.click(screen.getByRole('button', { name: 'Attach files' }));
  expect(openFiles).toHaveBeenCalledTimes(1);
  expect(openAlbum).toHaveBeenCalledTimes(1);
  rerender(<TerminalChatComposer enabled={enabled} sessionId={`album-${enabled}-previous`} onSent={onSent} />);
  for (const photo of photos) expect(screen.queryByAltText(photo.name)).toBeNull();
});

test('default voice appends to the current text and sends through the original terminal', async () => {
  mocks.send.mockResolvedValue(success());
  render(<TerminalChatComposer sessionId="default-voice" onSent={vi.fn()} />);
  fireEvent.change(screen.getByRole('textbox'), { target: { value: '原有文字' } });
  const transcript = mocks.voice.mock.calls.at(-1)![0];
  await act(async () => { transcript('语音补充', true); });
  await waitFor(() => expect(mocks.send).toHaveBeenCalledTimes(1));
  expect(mocks.send.mock.calls[0].slice(0, 2)).toEqual(['default-voice', '原有文字 语音补充']);
  expect(mocks.sdkSend).not.toHaveBeenCalled();
});

test('the default Ctrl+Enter preference is respected by terminal sends', async () => {
  mocks.send.mockResolvedValue(success());
  render(<TerminalChatComposer sessionId="default-keyboard" sendByCtrlEnter onSent={vi.fn()} />);
  const textbox = screen.getByRole('textbox');
  fireEvent.change(textbox, { target: { value: '继续工作' } });
  fireEvent.keyDown(textbox, { key: 'Enter' });
  expect(mocks.send).not.toHaveBeenCalled();
  fireEvent.keyDown(textbox, { key: 'Enter', ctrlKey: true });
  await waitFor(() => expect(mocks.send).toHaveBeenCalledTimes(1));
  expect(mocks.sdkSend).not.toHaveBeenCalled();
});

test('a typed native slash command is sent to the CLI without an SDK run', async () => {
  mocks.send.mockResolvedValue(success());
  render(<TerminalChatComposer sessionId="native-command" onSent={vi.fn()} />);
  const textbox = screen.getByRole('textbox');
  fireEvent.change(textbox, { target: { value: '/diff' } });
  fireEvent.keyDown(textbox, { key: 'Enter' });
  await waitFor(() => expect(mocks.send).toHaveBeenCalledTimes(1));
  expect(mocks.send.mock.calls[0].slice(0, 2)).toEqual(['native-command', '/diff']);
  expect(mocks.sdkSend).not.toHaveBeenCalled();
});

test('a late response for A does not disable or clear the same editor opened for B', async () => {
  let finish: (response: ReturnType<typeof success>) => void = () => {};
  mocks.send.mockImplementationOnce(() => new Promise((resolve) => { finish = resolve; }));
  const onSent = vi.fn();
  const view = render(<TerminalChatComposer sessionId="pending-A" onSent={onSent} />);
  const textbox = screen.getByRole('textbox');
  fireEvent.change(textbox, { target: { value: 'A的消息' } });
  fireEvent.click(screen.getByRole('button', { name: 'Send' }));
  view.rerender(<TerminalChatComposer sessionId="draft-B" onSent={onSent} />);
  expect(screen.getByRole('textbox')).toBe(textbox);
  expect((textbox as HTMLTextAreaElement).disabled).toBe(false);
  fireEvent.change(textbox, { target: { value: 'B的新草稿' } });
  await act(async () => { finish(success()); });
  expect((textbox as HTMLTextAreaElement).value).toBe('B的新草稿');
  expect(readDraftText('draft-B')).toBe('B的新草稿');
});

test('ownership discovery keeps the default textbox mounted', () => {
  const onSent = vi.fn();
  const view = render(<TerminalChatComposer sessionId="discovery" enabled={false} onSent={onSent} />);
  const textbox = screen.getByRole('textbox');
  fireEvent.change(textbox, { target: { value: '检查期间的草稿' } });
  view.rerender(<TerminalChatComposer sessionId="discovery" onSent={onSent} />);
  expect(screen.getByRole('textbox')).toBe(textbox);
  expect((textbox as HTMLTextAreaElement).value).toBe('检查期间的草稿');
});

test('PDF and image attachments upload before delivery and appear in the optimistic message', async () => {
  mocks.send.mockResolvedValue(success());
  const onMessageState = vi.fn();
  const { container } = render(<TerminalChatComposer sessionId="attachment-mixed" onSent={vi.fn()} onMessageState={onMessageState} />);
  fireEvent.change(screen.getByRole('textbox'), { target: { value: '请分析这些附件' } });
  const files = [new File(['pdf'], '论文.pdf', { type: 'application/pdf' }), new File(['png'], 'plot.png', { type: 'image/png' })];
  await selectFiles(container, files);
  expect(screen.getByText('论文.pdf')).toBeTruthy();
  expect(screen.getByAltText('plot.png')).toBeTruthy();
  fireEvent.click(screen.getByRole('button', { name: 'Send' }));
  await waitFor(() => expect(mocks.send).toHaveBeenCalledTimes(1));
  expect(mocks.upload).toHaveBeenCalledWith(files, expect.objectContaining({ signal: expect.any(AbortSignal) }));
  expect(mocks.send.mock.calls[0][3].attachments).toHaveLength(2);
  expect(onMessageState.mock.calls[0][0]).toMatchObject({ content: '请分析这些附件', state: 'sending', images: [{ name: 'plot.png' }], files: [{ name: '论文.pdf' }] });
  await waitFor(() => expect(screen.queryByText('论文.pdf')).toBeNull());
});

test.each([true, false])('long Unicode text is attached intact through terminal mode %s', async (enabled) => {
  mocks.send.mockResolvedValue(success());
  const { container } = render(<TerminalChatComposer enabled={enabled} sessionId={`full-text-${enabled}`} onSent={vi.fn()} />);
  const textbox = screen.getByRole('textbox');
  const draft = '  /ui 请分析下面的内容\n' + '中文🙂'.repeat(5_800) + '\n完整结尾  ';
  fireEvent.change(textbox, { target: { value: draft } });
  expect(textbox.getAttribute('maxlength')).toBeNull();
  expect(screen.getByText('This draft will be sent in full as a TXT attachment.')).toBeTruthy();
  const photo = new File(['png'], 'chart.png', { type: 'image/png' });
  await selectFiles(container, [photo]);
  fireEvent.click(screen.getByRole('button', { name: 'Send' }));
  const send = enabled ? mocks.send : mocks.sdkSend;
  await waitFor(() => expect(send).toHaveBeenCalledTimes(1));
  const [files] = mocks.upload.mock.calls[0] as [File[]];
  expect(files.map((file) => file.name)).toEqual(['chart.png', 'message.txt']);
  const fileText = await new Promise<string>((resolve, reject) => {
    const reader = new FileReader();
    reader.onload = () => resolve(String(reader.result));
    reader.onerror = () => reject(reader.error);
    reader.readAsText(files[1]);
  });
  expect(fileText).toBe(draft);
  const sent = enabled ? send.mock.calls[0][1] : send.mock.calls[0][0].content;
  expect(sent).toMatch(/^\/ui .*message\.txt/);
  expect(enabled ? send.mock.calls[0][3].attachments : send.mock.calls[0][0].options.attachments).toHaveLength(2);
});

test('a failed long-text submission keeps the draft and retries the same TXT and request', async () => {
  mocks.send.mockRejectedValueOnce(new Error('lost acknowledgement')).mockResolvedValue(success());
  const onSent = vi.fn();
  const sessionId = 'long-text-retry';
  const draft = '中'.repeat(8_001);
  const view = render(<TerminalChatComposer sessionId={sessionId} onSent={onSent} />);
  fireEvent.change(screen.getByRole('textbox'), { target: { value: draft } });
  fireEvent.click(screen.getByRole('button', { name: 'Send' }));
  await screen.findByText('lost acknowledgement');
  expect(readDraftText(sessionId)).toBe(draft);
  view.unmount();
  render(<TerminalChatComposer sessionId={sessionId} onSent={onSent} />);
  fireEvent.click(screen.getByRole('button', { name: 'Send' }));
  await waitFor(() => expect(onSent).toHaveBeenCalledTimes(1));
  expect(mocks.upload).toHaveBeenCalledTimes(1);
  expect(mocks.send.mock.calls[1].slice(0, 3)).toEqual(mocks.send.mock.calls[0].slice(0, 3));
  expect(mocks.send.mock.calls[1][3].attachments).toEqual(mocks.send.mock.calls[0][3].attachments);
  expect(readDraftText(sessionId)).toBe('');
});

test('long text reserves a slot while ten existing attachments stay in the draft', async () => {
  const sessionId = 'full-attachment-list';
  const draft = 'x'.repeat(24_001);
  const { container } = render(<TerminalChatComposer sessionId={sessionId} onSent={vi.fn()} />);
  const files = Array.from({ length: 10 }, (_, index) => new File(['x'], `existing-${index}.txt`));
  await selectFiles(container, files);
  fireEvent.change(screen.getByRole('textbox'), { target: { value: draft } });
  fireEvent.click(screen.getByRole('button', { name: 'Send' }));
  expect((await screen.findByRole('alert')).textContent).toContain('one attachment slot');
  expect(readDraftText(sessionId)).toBe(draft);
  expect(mocks.upload).not.toHaveBeenCalled();
  expect(mocks.send).not.toHaveBeenCalled();
  expect(screen.getByText('existing-9.txt')).toBeTruthy();
});

test('a gateway text upload cannot clear the draft of a different session', async () => {
  const sent = vi.fn();
  const first = 'gateway-upload-first';
  const second = 'gateway-upload-second';
  let finish: (result: { path: string; name: string; mimeType: string }[]) => void = () => {};
  mocks.upload.mockImplementationOnce(() => new Promise((resolve) => { finish = resolve; }));
  const view = render(<TerminalChatComposer enabled={false} sessionId={first} onSent={sent} />);
  fireEvent.change(screen.getByRole('textbox'), { target: { value: '长'.repeat(8_001) } });
  fireEvent.click(screen.getByRole('button', { name: 'Send' }));
  view.rerender(<TerminalChatComposer enabled={false} sessionId={second} onSent={sent} />);
  fireEvent.change(screen.getByRole('textbox'), { target: { value: 'Draft in the second session' } });
  await act(async () => { finish([{path: '/tmp/message.txt', name: 'message.txt', mimeType: 'text/plain'}]); });
  expect(mocks.sdkSend).toHaveBeenCalledWith(expect.objectContaining({ sessionId: first }));
  expect(readDraftText(first)).toBe('');
  expect(readDraftText(second)).toBe('Draft in the second session');
});

test('an attachment-only message is sent and files are reused with the same request id after a lost acknowledgement and remount', async () => {
  mocks.send.mockRejectedValueOnce(new Error('lost acknowledgement')).mockResolvedValue(success());
  const view = render(<TerminalChatComposer sessionId="attachment-retry" onSent={vi.fn()} />);
  await selectFiles(view.container, [new File(['data'], 'data.csv', { type: 'text/csv' })]);
  fireEvent.click(screen.getByRole('button', { name: 'Send' }));
  await screen.findByRole('alert');
  expect(screen.getByText('data.csv')).toBeTruthy();
  expect(JSON.parse(sessionStorage.getItem('terminal-attachments:attachment-retry')!)).toHaveLength(1);
  const firstCall = mocks.send.mock.calls[0];
  view.unmount();
  render(<TerminalChatComposer sessionId="attachment-retry" onSent={vi.fn()} />);
  fireEvent.click(screen.getByRole('button', { name: 'Send' }));
  await waitFor(() => expect(mocks.send).toHaveBeenCalledTimes(2));
  expect(mocks.send.mock.calls[1].slice(0, 3)).toEqual(firstCall.slice(0, 3));
  expect(mocks.send.mock.calls[1][3].attachments).toEqual(firstCall[3].attachments);
  expect(mocks.upload.mock.calls.filter(([files]) => files.length)).toHaveLength(1);
  await waitFor(() => expect(screen.queryByText('data.csv')).toBeNull());
  expect(sessionStorage.getItem('terminal-attachments:attachment-retry')).toBeNull();
});

test('an upload error retains the file and text without dispatching a partial message', async () => {
  mocks.upload.mockRejectedValueOnce(new Error('Upload unavailable'));
  const { container } = render(<TerminalChatComposer sessionId="attachment-upload-failure" onSent={vi.fn()} />);
  fireEvent.change(screen.getByRole('textbox'), { target: { value: '先读取文件' } });
  await selectFiles(container, [new File(['pdf'], 'retained.pdf', { type: 'application/pdf' })]);
  fireEvent.click(screen.getByRole('button', { name: 'Send' }));
  await screen.findByText('Upload unavailable');
  expect(screen.getByText('retained.pdf')).toBeTruthy();
  expect(readDraftText('attachment-upload-failure')).toBe('先读取文件');
  expect(mocks.send).not.toHaveBeenCalled();
  fireEvent.click(screen.getByRole('button', { name: 'Remove retained.pdf' }));
  expect(screen.queryByText('retained.pdf')).toBeNull();
});

test('paste and drop accept large files while the total count limit rejects the whole selection', async () => {
  const { container } = render(<TerminalChatComposer sessionId="attachment-limits" onSent={vi.fn()} />);
  const paste = new File(['a'], 'pasted.txt', { type: 'text/plain' });
  fireEvent.paste(screen.getByRole('textbox'), { clipboardData: { files: [paste] } });
  expect(screen.getByText('pasted.txt')).toBeTruthy();
  const huge = new File(['a'], 'huge.pdf', { type: 'application/pdf' });
  Object.defineProperty(huge, 'size', { value: 10 * 1024 * 1024 + 1 });
  await selectFiles(container, [huge]);
  expect(screen.queryByRole('alert')).toBeNull();
  expect(screen.getByText('huge.pdf')).toBeTruthy();
  await selectFiles(container, Array.from({ length: 10 }, (_, index) => new File(['x'], `file-${index}.txt`)));
  expect(screen.getByRole('alert').textContent).toContain('10 files');
  expect(screen.queryByText('file-0.txt')).toBeNull();
  const dropped = new File(['b'], 'dropped.txt', { type: 'text/plain' });
  await act(async () => { fireEvent.drop(container.querySelector('form')!, { dataTransfer: {
    files: [dropped], items: [{ kind: 'file', type: dropped.type, getAsFile: () => dropped }], types: ['Files'],
  } }); });
  expect(screen.getByText('dropped.txt')).toBeTruthy();
  fireEvent.click(screen.getByRole('button', { name: 'Remove pasted.txt' }));
  fireEvent.click(screen.getByRole('button', { name: 'Remove dropped.txt' }));
  fireEvent.click(screen.getByRole('button', { name: 'Remove huge.pdf' }));
});

test('pending attachments stay scoped to the selected session', async () => {
  const view = render(<TerminalChatComposer sessionId="attachment-scope-one" onSent={vi.fn()} />);
  await selectFiles(view.container, [new File(['a'], 'session-one.txt')]);
  view.rerender(<TerminalChatComposer sessionId="attachment-scope-two" onSent={vi.fn()} />);
  expect(screen.queryByText('session-one.txt')).toBeNull();
  view.rerender(<TerminalChatComposer sessionId="attachment-scope-one" onSent={vi.fn()} />);
  expect(screen.getByText('session-one.txt')).toBeTruthy();
  fireEvent.click(screen.getByRole('button', { name: 'Remove session-one.txt' }));
});

test('uploaded attachment descriptors restore after a reload without another upload', async () => {
  const uploaded = { path: '/home/test/.cloudcli/assets/restored.pdf', name: 'restored.pdf', mimeType: 'application/pdf' };
  sessionStorage.setItem('terminal-attachments:attachment-reload', JSON.stringify([{ id: 'saved-file', uploaded }]));
  mocks.send.mockResolvedValue(success());
  render(<TerminalChatComposer sessionId="attachment-reload" onSent={vi.fn()} />);
  expect(screen.getByText('restored.pdf')).toBeTruthy();
  fireEvent.click(screen.getByRole('button', { name: 'Send' }));
  await waitFor(() => expect(mocks.send).toHaveBeenCalledTimes(1));
  expect(mocks.send.mock.calls[0][3].attachments).toEqual([uploaded]);
  expect(mocks.upload).not.toHaveBeenCalled();
  await waitFor(() => expect(screen.queryByText('restored.pdf')).toBeNull());
});
afterEach(() => { cleanup(); resetChatDrafts(); vi.useRealTimers(); vi.clearAllMocks(); });

const success = () => ({ ok: true, json: async () => ({ success: true, data: { delivered: true } }) });

const turn = (state: string) => ({ ok: true, json: async () => ({ data: {
  state, startedAt: Date.now(), updatedAt: Date.now(), submittedAt: null,
} }) });

const runningCodex = (queue: { id: string; preview: string }[] = []) => ({
  ok: true, json: async () => ({ data: { state: 'running', queue, startedAt: Date.now(), updatedAt: Date.now(), submittedAt: null } }),
});

test.each(['tap', 'keyboard'])('a %s queues without creating a fake chat entry or overwriting a previous item', async mode => {
  const onMessageState = vi.fn();
  const first = { id: 'q1', preview: 'first item' };
  mocks.activity.mockResolvedValue(runningCodex([first]));
  mocks.send.mockImplementationOnce(async () => {
    mocks.activity.mockResolvedValue(runningCodex([first, { id: 'q2', preview: 'second item' }]));
    return { ok: true, json: async () => ({ data: { delivered: false, queued: true } }) };
  });
  render(<TerminalChatComposer sessionId="queued" provider="codex" onSent={vi.fn()} onMessageState={onMessageState} />);
  const queue = await screen.findByRole('button', { name: 'Queue' });
  const input = screen.getByRole('textbox');
  expect(input.getAttribute('placeholder')).toBe('Queue for later or steer this turn');
  expect(screen.queryByText('Queue for later or steer this turn')).toBeNull();
  fireEvent.change(input, { target: { value: 'second item' } });
  if (mode === 'tap') fireEvent.click(queue);
  else fireEvent.keyDown(input, { key: 'Enter', ctrlKey: true });
  await screen.findByText('2 queued');
  expect(await screen.findByText('Added to queue')).toBeTruthy();
  expect(mocks.send).toHaveBeenCalledWith('queued', 'second item', expect.any(String), expect.objectContaining({ followUp: 'queue' }));
  expect(readDraftText('queued')).toBe('');
  expect(onMessageState).not.toHaveBeenCalled();
  expect(mocks.sdkSend).not.toHaveBeenCalled();
  expect(mocks.interrupt).not.toHaveBeenCalled();
});

test('steering while running delivers to the original turn and preserves queued items', async () => {
  const onMessageState = vi.fn();
  mocks.activity.mockResolvedValue(runningCodex([{ id: 'q1', preview: 'waiting' }]));
  mocks.send.mockResolvedValue(success());
  render(<TerminalChatComposer sessionId="steer" provider="codex" onSent={vi.fn()} onMessageState={onMessageState} />);
  const steer = await screen.findByRole('button', { name: 'Steer' });
  fireEvent.change(screen.getByRole('textbox'), { target: { value: 'new constraints' } });
  fireEvent.click(steer);
  await waitFor(() => expect(onMessageState).toHaveBeenCalledTimes(2));
  expect(mocks.send).toHaveBeenCalledWith('steer', 'new constraints', expect.any(String), expect.objectContaining({ followUp: 'steer' }));
  expect(screen.getByText('1 queued')).toBeTruthy();
  expect(await screen.findByText('Sent to this turn')).toBeTruthy();
  expect(mocks.interrupt).not.toHaveBeenCalled();
});

test.each(['completed', 'action_required', 'offline'])('steering never starts a new turn or confirms a prompt when state becomes %s', async state => {
  mocks.activity.mockResolvedValue(runningCodex());
  render(<TerminalChatComposer sessionId="changed" provider="codex" onSent={vi.fn()} />);
  const steer = await screen.findByRole('button', { name: 'Steer' });
  fireEvent.change(screen.getByRole('textbox'), { target: { value: 'keep my draft' } });
  mocks.activity.mockResolvedValue(turn(state));
  fireEvent.click(steer);
  expect(await screen.findByRole('alert')).toBeTruthy();
  expect(readDraftText('changed')).toBe('keep my draft');
  expect(mocks.send).not.toHaveBeenCalled();
  expect(mocks.interrupt).not.toHaveBeenCalled();
});

test('queue actions address the observed native id and are scoped to the selected session', async () => {
  mocks.activity.mockResolvedValue(runningCodex([{ id: 'one', preview: 'one' }, { id: 'two', preview: 'two' }]));
  mocks.queueAction.mockResolvedValue({ ok: true, json: async () => ({ data: { updated: true } }) });
  const view = render(<TerminalChatComposer sessionId="first" provider="codex" onSent={vi.fn()} />);
  fireEvent.click(await screen.findByText('2 queued'));
  fireEvent.click(await screen.findByRole('button', { name: 'Move first' }));
  await waitFor(() => expect(mocks.queueAction.mock.calls[0].slice(0, 3)).toEqual(['first', 'two', 'first']));
  fireEvent.click(screen.getAllByRole('button', { name: 'Remove' })[0]);
  await waitFor(() => expect(mocks.queueAction.mock.calls[1].slice(0, 3)).toEqual(['first', 'one', 'cancel']));
  mocks.activity.mockResolvedValue(runningCodex());
  view.rerender(<TerminalChatComposer sessionId="second" provider="codex" onSent={vi.fn()} />);
  expect(screen.queryByRole('dialog')).toBeNull();
  expect(screen.queryByText('2 queued')).toBeNull();
});

test.each(['cancel', 'steer'])('quick %s acts on the only pending ID once and preserves the unrelated draft', async action => {
  const onSent = vi.fn();
  mocks.activity.mockResolvedValue(runningCodex([{ id: 'pending-1', preview: 'truncated' }]));
  let resolve!: (response: unknown) => void;
  mocks.queueAction.mockImplementationOnce(() => new Promise(finish => { resolve = finish; }));
  render(<TerminalChatComposer sessionId="quick" provider="codex" onSent={onSent} />);
  const button = await screen.findByRole('button', { name: action === 'cancel' ? 'Remove' : 'Steer now' });
  const input = screen.getByRole('textbox') as HTMLTextAreaElement;
  fireEvent.change(input, { target: { value: 'new draft' } });
  fireEvent.click(button);
  fireEvent.click(button);
  expect(mocks.queueAction).toHaveBeenCalledOnce();
  expect(mocks.queueAction).toHaveBeenCalledWith('quick', 'pending-1', action, expect.objectContaining({ startedAt: expect.any(Number) }));
  mocks.activity.mockResolvedValue(runningCodex());
  await act(async () => resolve({ ok: true, json: async () => ({ data: { updated: true } }) }));
  expect(await screen.findByText(action === 'cancel' ? 'Removed from queue' : 'Sent to this turn')).toBeTruthy();
  await waitFor(() => expect(screen.queryByText('1 queued')).toBeNull());
  expect(input.value).toBe('new draft');
  expect(readDraftText('quick')).toBe('new draft');
  expect(onSent).toHaveBeenCalledTimes(action === 'steer' ? 1 : 0);
  expect(mocks.send).not.toHaveBeenCalled();
  expect(mocks.interrupt).not.toHaveBeenCalled();
});

test('steering the second item reports a changed turn and never sends the preview', async () => {
  const items = [{ id: 'one', preview: 'one' }, { id: 'two', preview: 'cut off' }];
  mocks.activity.mockResolvedValue(runningCodex(items));
  mocks.queueAction.mockResolvedValueOnce({ ok: false, status: 409, json: async () => ({ error: { code: 'TERMINAL_TURN_CHANGED' } }) });
  render(<TerminalChatComposer sessionId="racing" provider="codex" onSent={vi.fn()} />);
  fireEvent.click(await screen.findByText('Manage'));
  fireEvent.click((await screen.findAllByRole('button', { name: 'Steer now' }))[1]);
  expect((await screen.findByRole('alert')).textContent).toMatch(/turn changed/);
  expect(mocks.queueAction.mock.calls[0].slice(0, 3)).toEqual(['racing', 'two', 'steer']);
  expect(mocks.send).not.toHaveBeenCalled();
  expect(mocks.interrupt).not.toHaveBeenCalled();
});

test('a terminal awaiting approval allows recall but never steering', async () => {
  mocks.activity.mockResolvedValue({ ok: true, json: async () => ({ data: {
    state: 'action_required', startedAt: 1, updatedAt: 1, queue: [{ id: 'one', preview: 'pending' }],
  } }) });
  render(<TerminalChatComposer sessionId="waiting" provider="codex" onSent={vi.fn()} />);
  expect(await screen.findByRole('button', { name: 'Remove' })).toBeTruthy();
  expect(screen.queryByRole('button', { name: 'Steer now' })).toBeNull();
});

test('a phone press keeps the editor focused until click and never sends on pointer down', async () => {
  mocks.send.mockResolvedValue(success());
  render(<TerminalChatComposer sessionId="keyboard" onSent={vi.fn()} />);
  const input = screen.getByRole('textbox');
  input.focus();
  fireEvent.change(input, { target: { value: '中文消息' } });
  const send = screen.getByRole('button', { name: 'Send' });
  expect(fireEvent.mouseDown(send, { button: 0 })).toBe(false);
  expect(mocks.send).not.toHaveBeenCalled();
  fireEvent.click(send);
  await waitFor(() => expect(readDraftText('keyboard')).toBe(''));
  expect(mocks.send).toHaveBeenCalledOnce();
});

test.each(['tap', 'keyboard'])('a stale busy status is checked before a %s sends exactly once', async mode => {
  mocks.activity.mockResolvedValue(turn('running'));
  mocks.send.mockResolvedValue(success());
  render(<TerminalChatComposer sessionId="finishing" onSent={vi.fn()} />);
  await screen.findByRole('button', { name: 'Stop' });
  const input = screen.getByRole('textbox');
  fireEvent.change(input, { target: { value: '下一条' } });
  let finish!: (data: ReturnType<typeof turn>) => void;
  mocks.activity.mockImplementationOnce(() => new Promise(resolve => { finish = resolve; }));
  const send = () => mode === 'tap' ? fireEvent.click(screen.getByRole('button', { name: /Send/ }))
    : fireEvent.keyDown(input, { key: 'Enter', ctrlKey: true });
  send();
  send();
  expect(mocks.send).not.toHaveBeenCalled();
  await act(async () => finish(turn('completed')));
  expect(mocks.send).toHaveBeenCalledOnce();
  expect(mocks.send.mock.calls[0].slice(0, 2)).toEqual(['finishing', '下一条']);
  expect(mocks.interrupt).not.toHaveBeenCalled();
});

test.each(['running', 'action_required', 'awaiting', 'offline'])('a %s check explains the unsent draft without replay', async state => {
  mocks.activity.mockResolvedValue(turn('running'));
  render(<TerminalChatComposer sessionId="blocked" onSent={vi.fn()} />);
  await screen.findByRole('button', { name: 'Stop' });
  fireEvent.change(screen.getByRole('textbox'), { target: { value: '留在这里' } });
  if (state === 'offline') mocks.activity.mockRejectedValueOnce(new TypeError('Failed to fetch'));
  else mocks.activity.mockResolvedValueOnce(turn(state));
  fireEvent.click(screen.getByRole('button', { name: 'Send' }));
  expect((await screen.findByRole('alert')).textContent).toMatch(/Not sent|Nothing was sent/);
  mocks.activity.mockResolvedValue(turn('completed'));
  await act(async () => { window.dispatchEvent(new Event('focus')); });
  expect(readDraftText('blocked')).toBe('留在这里');
  expect(mocks.send).not.toHaveBeenCalled();
  expect(mocks.interrupt).not.toHaveBeenCalled();
});

test('switching away and back while checking cancels the send intent', async () => {
  mocks.activity.mockResolvedValue(turn('running'));
  const view = render(<TerminalChatComposer sessionId="first" onSent={vi.fn()} />);
  await screen.findByRole('button', { name: 'Stop' });
  fireEvent.change(screen.getByRole('textbox'), { target: { value: '只发第一条' } });
  let finish!: (data: ReturnType<typeof turn>) => void;
  mocks.activity.mockImplementationOnce(() => new Promise(resolve => { finish = resolve; }));
  fireEvent.click(screen.getByRole('button', { name: 'Send' }));
  view.rerender(<TerminalChatComposer sessionId="second" onSent={vi.fn()} />);
  view.rerender(<TerminalChatComposer sessionId="first" onSent={vi.fn()} />);
  await act(async () => finish(turn('completed')));
  expect(mocks.send).not.toHaveBeenCalled();
  expect(readDraftText('first')).toBe('只发第一条');
});

test('a conversation has a textbox and sends Chinese multiline text to its original session', async () => {
  mocks.send.mockImplementation(async () => {
    const now = Date.now();
    mocks.activity.mockResolvedValue({ ok: true, json: async () => ({ data: { state: 'awaiting', startedAt: now, submittedAt: now, updatedAt: null } }) });
    return success();
  });
  const onSent = vi.fn();
  render(<TerminalChatComposer sessionId="original-session" onSent={onSent} />);
  const textbox = screen.getByRole('textbox');
  fireEvent.change(textbox, { target: { value: '继续研究\n先核对机制' } });
  fireEvent.click(screen.getByRole('button', { name: 'Send' }));
  await waitFor(() => expect(onSent).toHaveBeenCalledTimes(1));
  expect(mocks.send).toHaveBeenCalledWith('original-session', '继续研究\n先核对机制', expect.any(String), expect.objectContaining({ signal: expect.any(AbortSignal) }));
  expect((textbox as HTMLTextAreaElement).value).toBe('');
  expect(screen.getByRole('status').textContent).toContain('Waiting for AI');
  expect(screen.getByText('Sent')).toBeTruthy();
});

test('an unacknowledged message remains editable and a retry reuses its request id', async () => {
  mocks.send.mockRejectedValueOnce(new Error('network unavailable')).mockResolvedValue(success());
  render(<TerminalChatComposer sessionId="original-session" onSent={vi.fn()} />);
  const textbox = screen.getByRole('textbox');
  fireEvent.change(textbox, { target: { value: '保留这条消息' } });
  fireEvent.click(screen.getByRole('button', { name: 'Send' }));
  await waitFor(() => expect(screen.getByRole('alert').textContent).toBe('network unavailable'));
  expect((textbox as HTMLTextAreaElement).value).toBe('保留这条消息');
  fireEvent.click(screen.getByRole('button', { name: 'Send' }));
  await waitFor(() => expect(mocks.send).toHaveBeenCalledTimes(2));
  expect(mocks.send.mock.calls[0].slice(0, 3)).toEqual(mocks.send.mock.calls[1].slice(0, 3));
});

test('double taps do not submit twice and Chinese input composition does not send on Enter', async () => {
  let resolve: (response: ReturnType<typeof success>) => void = () => {};
  mocks.send.mockImplementation(() => new Promise((done) => { resolve = done; }));
  render(<TerminalChatComposer sessionId="original-session" onSent={vi.fn()} />);
  const textbox = screen.getByRole('textbox');
  fireEvent.change(textbox, { target: { value: '你好' } });
  fireEvent.keyDown(textbox, { key: 'Enter', isComposing: true });
  expect(mocks.send).not.toHaveBeenCalled();
  fireEvent.keyDown(textbox, { key: 'Enter', shiftKey: true });
  expect(mocks.send).not.toHaveBeenCalled();
  fireEvent.keyDown(textbox, { key: 'Enter' });
  fireEvent.submit(textbox.closest('form')!);
  expect(mocks.send).toHaveBeenCalledTimes(1);
  await act(async () => { resolve(success()); });
});

test('a backend refusal keeps the draft and does not claim delivery', async () => {
  mocks.send.mockResolvedValue({ ok: false, status: 409, json: async () => ({ error: { message: 'Terminal exited' } }) });
  const onSent = vi.fn();
  render(<TerminalChatComposer sessionId="original-session" onSent={onSent} />);
  const textbox = screen.getByRole('textbox');
  fireEvent.change(textbox, { target: { value: '继续' } });
  fireEvent.click(screen.getByRole('button', { name: 'Send' }));
  await waitFor(() => expect(screen.getByRole('alert').textContent).toBe('Terminal exited'));
  expect((textbox as HTMLTextAreaElement).value).toBe('继续');
  expect(onSent).not.toHaveBeenCalled();
});

test('running status stays visible while drafting the next message and completion removes its spinner', async () => {
  const now = Date.now();
  mocks.activity.mockResolvedValue({ ok: true, json: async () => ({ data: {
    state: 'running', startedAt: now - 5000, updatedAt: now, submittedAt: null, serverTime: now,
  } }) });
  const onOpenTerminal = vi.fn();
  const { container } = render(<TerminalChatComposer sessionId="original-session" onSent={vi.fn()} onOpenTerminal={onOpenTerminal} />);
  await waitFor(() => expect(screen.getByRole('status').textContent).toBe('AI is working…'));
  const statusRow = screen.getByRole('status').closest('.chat-composer-shell')?.firstElementChild;
  expect(statusRow?.contains(screen.getByRole('status'))).toBe(true);
  expect(statusRow?.classList.contains('absolute')).toBe(false);
  fireEvent.click(screen.getByRole('button', { name: 'Open terminal' }));
  expect(onOpenTerminal).toHaveBeenCalledTimes(1);
  expect(container.querySelector('.animate-spin')).toBeTruthy();
  fireEvent.change(screen.getByRole('textbox'), { target: { value: '下一步再检查这个' } });
  expect(screen.getByRole('status').textContent).toBe('AI is working…');
  mocks.activity.mockResolvedValue({ ok: true, json: async () => ({ data: {
    state: 'completed', startedAt: now - 5000, updatedAt: now + 1000, submittedAt: null,
  } }) });
  await act(async () => { window.dispatchEvent(new Event('focus')); });
  await waitFor(() => expect(screen.getByRole('status').textContent).toBe('Reply complete'));
  expect(container.querySelector('.animate-spin')).toBeNull();
  expect((screen.getByRole('textbox') as HTMLTextAreaElement).value).toBe('下一步再检查这个');
});

test('sending feedback appears before transport acknowledgement and the input remains after a send failure', async () => {
  let reject: (error: Error) => void = () => {};
  mocks.send.mockImplementation(() => new Promise((_, fail) => { reject = fail; }));
  render(<TerminalChatComposer sessionId="original-session" onSent={vi.fn()} />);
  fireEvent.change(screen.getByRole('textbox'), { target: { value: '你好' } });
  fireEvent.click(screen.getByRole('button', { name: 'Send' }));
  expect(screen.getByRole('status').textContent).toBe('Sending…');
  const sendingButton = screen.getByRole('button', { name: 'Sending…' });
  expect(sendingButton.getAttribute('aria-busy')).toBe('true');
  expect((sendingButton as HTMLButtonElement).disabled).toBe(true);
  await act(async () => { reject(new Error('Could not send')); });
  expect(screen.queryByText('Sending…', { selector: '[role="status"]' })).toBeNull();
  expect(screen.getByRole('button', { name: 'Send' }).getAttribute('aria-busy')).toBe('false');
  expect((screen.getByRole('textbox') as HTMLTextAreaElement).value).toBe('你好');
});

 test('drafts stay scoped across session switches and a remount', async () => {
  const view = render(<TerminalChatComposer sessionId="one" onSent={vi.fn()} />);
  fireEvent.change(screen.getByRole('textbox'), { target: { value: '第一条草稿' } });
  view.rerender(<TerminalChatComposer sessionId="two" onSent={vi.fn()} />);
  expect((screen.getByRole('textbox') as HTMLTextAreaElement).value).toBe('');
  fireEvent.change(screen.getByRole('textbox'), { target: { value: '第二条草稿' } });
  view.unmount();
  render(<TerminalChatComposer sessionId="one" onSent={vi.fn()} />);
  expect((screen.getByRole('textbox') as HTMLTextAreaElement).value).toBe('第一条草稿');
  expect(readDraftText('two')).toBe('第二条草稿');
});

 test('a late acknowledgement cannot clear a newer draft and reports optimistic delivery stages', async () => {
  let resolve: (response: ReturnType<typeof success>) => void = () => {};
  mocks.send.mockImplementation(() => new Promise((done) => { resolve = done; }));
  const onMessageState = vi.fn();
  render(<TerminalChatComposer sessionId="one" onSent={vi.fn()} onMessageState={onMessageState} />);
  fireEvent.change(screen.getByRole('textbox'), { target: { value: '原消息' } });
  fireEvent.click(screen.getByRole('button', { name: 'Send' }));
  expect(onMessageState.mock.calls[0][0]).toMatchObject({ state: 'sending', content: '原消息' });
  act(() => writeDraftText('one', '新草稿'));
  await act(async () => { resolve(success()); });
  expect(readDraftText('one')).toBe('新草稿');
  expect(onMessageState.mock.calls[1][0]).toMatchObject({ state: 'delivered', content: '原消息' });
});

 test('an unacknowledged request keeps its identity after remount', async () => {
  mocks.send.mockRejectedValue(new Error('lost acknowledgement'));
  const view = render(<TerminalChatComposer sessionId="one" onSent={vi.fn()} />);
  fireEvent.change(screen.getByRole('textbox'), { target: { value: '只发送一次' } });
  fireEvent.click(screen.getByRole('button', { name: 'Send' }));
  await screen.findByRole('alert');
  const id = mocks.send.mock.calls[0][2];
  view.unmount();
  render(<TerminalChatComposer sessionId="one" onSent={vi.fn()} />);
  fireEvent.click(screen.getByRole('button', { name: 'Send' }));
  await screen.findByRole('alert');
  expect(mocks.send.mock.calls[1][2]).toBe(id);
});

 test('a timed-out send preserves the draft and never retries automatically', async () => {
  vi.useFakeTimers();
  mocks.send.mockImplementation((_session, _message, _id, { signal }) => new Promise((_, reject) => {
    signal.addEventListener('abort', () => reject(new DOMException('Aborted', 'AbortError')));
  }));
  const onMessageState = vi.fn();
  render(<TerminalChatComposer sessionId="one" onSent={vi.fn()} onMessageState={onMessageState} />);
  fireEvent.change(screen.getByRole('textbox'), { target: { value: '等待确认的消息' } });
  fireEvent.click(screen.getByRole('button', { name: 'Send' }));
  await act(async () => { await vi.advanceTimersByTimeAsync(15000); });
  expect(screen.getByRole('alert').textContent).toContain('not confirmed');
  expect(readDraftText('one')).toBe('等待确认的消息');
  expect(onMessageState.mock.calls.at(-1)?.[0]).toMatchObject({ state: 'failed' });
  await act(async () => { await vi.advanceTimersByTimeAsync(30000); });
  expect(mocks.send).toHaveBeenCalledTimes(1);
});


test('files selected before terminal ownership resolves stay visible and can be sent after ownership changes', async () => {
  mocks.send.mockResolvedValue(success());
  const view = render(<TerminalChatComposer sessionId="ownership-file-handoff" enabled={false} onSent={vi.fn()} />);
  await selectFiles(view.container, [new File(['source'], 'selected-before-status.txt', { type: 'text/plain' })]);
  expect(screen.getByText('selected-before-status.txt')).toBeTruthy();
  view.rerender(<TerminalChatComposer sessionId="ownership-file-handoff" enabled onSent={vi.fn()} />);
  expect(screen.getByText('selected-before-status.txt')).toBeTruthy();
  view.rerender(<TerminalChatComposer sessionId="ownership-file-handoff" enabled={false} onSent={vi.fn()} />);
  expect(screen.getByText('selected-before-status.txt')).toBeTruthy();
  view.rerender(<TerminalChatComposer sessionId="ownership-file-handoff" enabled onSent={vi.fn()} />);
  fireEvent.click(screen.getByRole('button', { name: 'Send' }));
  await waitFor(() => expect(mocks.send).toHaveBeenCalledTimes(1));
  expect(mocks.send.mock.calls[0][3].attachments[0].name).toBe('selected-before-status.txt');
});

test('image markup keeps the original on cancel and uploads the annotated file on apply', async () => {
  const context = {
    clearRect: vi.fn(), drawImage: vi.fn(), beginPath: vi.fn(),
    rect: vi.fn(), stroke: vi.fn(), arc: vi.fn(), fill: vi.fn(),
  };
  const getContext = vi.spyOn(HTMLCanvasElement.prototype, 'getContext')
    .mockReturnValue(context as unknown as CanvasRenderingContext2D);
  const encode = vi.spyOn(HTMLCanvasElement.prototype, 'toBlob').mockImplementation((done) =>
    done(new Blob(['annotated image'], { type: 'image/png' })));
  try {
    mocks.send.mockResolvedValue(success());
    const { container } = render(<TerminalChatComposer sessionId="markup-upload" onSent={vi.fn()} />);
    await screen.findByRole('textbox');
    const original = new File(['original image'], 'diagram.png', { type: 'image/png' });
    await selectFiles(container, [original]);
    fireEvent.click(screen.getByRole('button', { name: 'Mark up diagram.png' }));
    fireEvent.click(screen.getByRole('button', { name: 'Cancel' }));
    expect(screen.getByAltText('diagram.png')).toBeTruthy();
    expect(mocks.upload).not.toHaveBeenCalled();

    fireEvent.click(screen.getByRole('button', { name: 'Mark up diagram.png' }));
    const dialog = screen.getByRole('dialog');
    const image = dialog.querySelector('img')!;
    const canvas = dialog.querySelector('canvas')!;
    Object.defineProperties(image, { naturalWidth: { value: 400 }, naturalHeight: { value: 300 } });
    canvas.setPointerCapture = vi.fn();
    canvas.getBoundingClientRect = () => new DOMRect(0, 0, 400, 300);
    fireEvent.load(image);
    fireEvent.click(screen.getByRole('button', { name: 'Rectangle' }));
    for (const [type, clientX, clientY] of [['pointerdown', 20, 30], ['pointerup', 200, 125]] as const) {
      const event = new Event(type, { bubbles: true });
      Object.assign(event, { pointerId: 1, button: 0, clientX, clientY });
      fireEvent(canvas, event);
    }
    expect(context.rect).toHaveBeenCalledWith(20, 30, 180, 95);
    fireEvent.click(screen.getByRole('button', { name: 'Apply' }));
    await screen.findByAltText('diagram-marked.png');
    expect(screen.queryByAltText('diagram.png')).toBeNull();

    fireEvent.change(screen.getByRole('textbox'), { target: { value: 'Focus on the rectangle' } });
    fireEvent.submit(container.querySelector('form')!);
    await waitFor(() => expect(mocks.upload).toHaveBeenCalledTimes(1));
    const [[uploaded]] = mocks.upload.mock.calls[0];
    expect(uploaded).toMatchObject({ name: 'diagram-marked.png', type: 'image/png', size: 15 });
  } finally {
    encode.mockRestore();
    getContext.mockRestore();
  }
});

test('the composer opens native model and effort pickers without sending the draft', async () => {
  const onOpenTerminal = vi.fn();
  mocks.send.mockImplementation(async () => success());
  const { container } = render(<TerminalChatComposer provider="claude" sessionId="native-picker" onSent={vi.fn()} onOpenTerminal={onOpenTerminal} />);
  const textbox = await screen.findByRole('textbox');
  fireEvent.change(textbox, { target: { value: 'Keep this draft' } });
  await selectFiles(container, [new File(['draft'], 'draft.txt')]);

  const modelButton = screen.getByRole('button', { name: 'Switch model' });
  expect(modelButton.textContent).toBe('Model');
  expect(modelButton.title).toBe('Choose a model in the terminal');
  container.querySelector('summary[aria-label="More actions"]')?.parentElement?.setAttribute('open', '');
  for (const [label, command] of [['Switch model', '/model'], ['Set reasoning effort', '/effort']]) {
    fireEvent.click(screen.getByRole('button', { name: label }));
    await waitFor(() => expect(mocks.send).toHaveBeenCalledWith('native-picker', command, expect.any(String), { signal: expect.any(AbortSignal) }));
  }
  await waitFor(() => expect(onOpenTerminal).toHaveBeenCalledTimes(2));
  expect((textbox as HTMLTextAreaElement).value).toBe('Keep this draft');
  expect(screen.getByText('draft.txt')).toBeTruthy();
  expect(mocks.upload).not.toHaveBeenCalled();
  expect(mocks.sdkSend).not.toHaveBeenCalled();
});

test('the Codex composer loads the native catalog and applies the chosen model and effort together', async () => {
  const onOpenTerminal = vi.fn();
  mocks.listModels.mockResolvedValue({ ok: true, json: async () => ({ data: { models: [
    { value: 'model-one', label: 'First model', effort: { default: 'low', values: [{ value: 'low' }, { value: 'high' }] } },
    { value: 'model-two', label: 'Second model' },
  ] } }) });
  mocks.switchModel.mockReset().mockResolvedValueOnce({ ok: true, json: async () => ({ data: { model: 'model-one', effort: 'high' } }) })
    .mockResolvedValueOnce({ ok: false, status: 409, json: async () => ({ success: false, error: { code: 'TERMINAL_MODEL_UNAVAILABLE' } }) });
  render(<TerminalChatComposer provider="codex" sessionId="codex-model" onSent={vi.fn()} onOpenTerminal={onOpenTerminal} />);
  const textbox = await screen.findByRole('textbox');
  fireEvent.change(textbox, { target: { value: 'Keep this draft' } });
  const trigger = screen.getByRole('button', { name: 'Switch model' });
  fireEvent.click(trigger);
  fireEvent.click(await screen.findByRole('menuitemradio', { name: 'First model' }));
  expect(mocks.listModels).toHaveBeenCalledWith('codex-model', { signal: expect.any(AbortSignal) });
  expect(mocks.switchModel).not.toHaveBeenCalled();
  expect(screen.getAllByRole('menuitemradio')).toHaveLength(2);
  fireEvent.click(screen.getByRole('menuitemradio', { name: 'High' }));
  await waitFor(() => expect(trigger.textContent?.toLowerCase()).toBe('first model· high'));
  expect(mocks.switchModel).toHaveBeenCalledWith('codex-model', 'model-one', 'high', { signal: expect.any(AbortSignal) });

  fireEvent.click(trigger);
  fireEvent.click(await screen.findByRole('menuitemradio', { name: 'Second model' }));
  expect((await screen.findByRole('alert')).textContent).toContain('unavailable');
  expect(trigger.textContent?.toLowerCase()).toBe('first model· high');
  expect((textbox as HTMLTextAreaElement).value).toBe('Keep this draft');
  expect(onOpenTerminal).not.toHaveBeenCalled();
});

test('the model menu fits the viewport when the mobile trigger is near the left edge', async () => {
  vi.stubGlobal('innerWidth', 375);
  try {
    mocks.listModels.mockResolvedValue({ ok: true, json: async () => ({ data: { models: [] } }) });
    render(<TerminalChatComposer provider="codex" sessionId="mobile-model-menu" onSent={vi.fn()} />);
    const trigger = await screen.findByRole('button', { name: 'Switch model' });
    vi.spyOn(trigger, 'getBoundingClientRect').mockReturnValue(new DOMRect(90, 650, 45, 32));
    fireEvent.click(trigger);

    const menu = await screen.findByRole('menu', { name: 'Switch model' });
    const right = Number.parseFloat(menu.style.right);
    const width = Number.parseFloat(menu.style.maxWidth);
    expect(375 - right - width).toBeGreaterThanOrEqual(8);
    expect(width).toBe(320);
    await waitFor(() => expect(screen.queryByText('Loading models…')).toBeNull());
  } finally {
    vi.unstubAllGlobals();
  }
});

test('a terminal native reply preserves the written draft and its attachments', async () => {
  mocks.send.mockClear().mockResolvedValue(success());
  const onSent = vi.fn();
  const { container } = render(<TerminalChatComposer sessionId="native-card-reply" onSent={onSent} showNativeReply />);
  const textbox = await screen.findByRole('textbox');
  fireEvent.change(textbox, { target: { value: 'Draft for later' } });
  await selectFiles(container, [new File(['draft asset'], 'for-later.txt', { type: 'text/plain' })]);
  fireEvent.click(screen.getByRole('button', { name: 'Native reply' }));
  await waitFor(() => expect(onSent).toHaveBeenCalledOnce());
  expect(mocks.send).toHaveBeenCalledWith('native-card-reply', '[dsh-ui reply]\nConfirm',
    expect.any(String), expect.not.objectContaining({ attachments: expect.anything() }));
  expect((textbox as HTMLTextAreaElement).value).toBe('Draft for later');
  expect(screen.getByText('for-later.txt')).toBeTruthy();
  expect(mocks.upload).not.toHaveBeenCalled();
});

test('a gateway native reply preserves the written draft', async () => {
  mocks.sdkSend.mockClear();
  render(<TerminalChatComposer sessionId="gateway-card-reply" onSent={vi.fn()} enabled={false} showNativeReply />);
  const textbox = await screen.findByRole('textbox');
  fireEvent.change(textbox, { target: { value: 'Draft for later' } });
  fireEvent.click(screen.getByRole('button', { name: 'Native reply' }));
  await waitFor(() => expect(mocks.sdkSend).toHaveBeenCalledWith(expect.objectContaining({
    type: 'chat.send', sessionId: 'gateway-card-reply', content: '[dsh-ui reply]\nConfirm',
    options: expect.objectContaining({ attachments: [] }),
  })));
  expect((textbox as HTMLTextAreaElement).value).toBe('Draft for later');
});


test('confirmation links to the same terminal and keeps the unsent text', async () => {
  mocks.activity.mockResolvedValue({ ok: true, json: async () => ({ data: {
    state: 'action_required', startedAt: Date.now(), updatedAt: Date.now(), submittedAt: null,
  } }) });
  const open = vi.fn();
  render(<TerminalChatComposer sessionId="confirm" onSent={vi.fn()} onOpenTerminal={open} />);
  const composer = screen.getByRole('textbox');
  fireEvent.change(composer, { target: { value: 'keep this' } });
  const view = await screen.findByRole('button', { name: 'View terminal' });
  fireEvent.click(view);
  expect(open).toHaveBeenCalledOnce();
  expect(mocks.interrupt).not.toHaveBeenCalled();
  expect((composer as HTMLTextAreaElement).value).toBe('keep this');
});

test('a running terminal shows Stop even when the user has a draft', async () => {
  mocks.interrupt.mockResolvedValue({ ok: true });
  mocks.activity.mockResolvedValue({ ok: true, json: async () => ({ data: {
    state: 'running', startedAt: Date.now(), updatedAt: Date.now(), submittedAt: null,
  } }) });
  render(<TerminalChatComposer sessionId="running-stop" onSent={vi.fn()} />);
  const composer = screen.getByRole('textbox');
  fireEvent.change(composer, { target: { value: 'Keep this draft' } });
  const button = await screen.findByRole('button', { name: 'Stop' });
  expect(button.getAttribute('type')).toBe('button');
  expect(button.querySelector('svg')).toBeTruthy();
  fireEvent.click(button);
  await waitFor(() => expect(mocks.interrupt).toHaveBeenCalledWith('running-stop'));
  expect((composer as HTMLTextAreaElement).value).toBe('Keep this draft');
});


test('the terminal footer shows the observed model before the model menu is opened', async () => {
  mocks.activity.mockResolvedValue({ ok: true, json: async () => ({ data: {
    state: 'completed', startedAt: null, updatedAt: Date.now(), submittedAt: null,
    modelSelection: { model: 'gpt-6.2-sol', effort: 'low', observedAt: Date.now() },
  } }) });
  render(<TerminalChatComposer provider="codex" sessionId="observed-model" onSent={vi.fn()} />);
  expect(await screen.findByText('gpt-6.2-sol')).toBeTruthy();
  const effort = screen.getByText('· Low');
  expect(effort.classList.contains('hidden')).toBe(false);
  expect(screen.getByRole('button', { name: 'Send' }).querySelector('svg')).toBeTruthy();
});

test('Codex status opens in the composer without sending a terminal turn', async () => {
  mocks.send.mockClear();
  render(<TerminalChatComposer sessionId="native-status" provider="codex" onSent={vi.fn()} />);
  const textbox = screen.getByRole('textbox');
  fireEvent.change(textbox, { target: { value: '/status' } });
  fireEvent.keyDown(textbox, { key: 'Enter' });
  expect(await screen.findByRole('dialog', { name: 'Session status' })).toBeTruthy();
  expect(await screen.findByText('75%')).toBeTruthy();
  expect(mocks.send).not.toHaveBeenCalled();
});

test('Codex model command opens the live terminal model selector', async () => {
  mocks.send.mockClear();
  mocks.listModels.mockResolvedValue({ ok: true, json: async () => ({ data: { models: [] } }) });
  render(<TerminalChatComposer sessionId="native-model-command" provider="codex" onSent={vi.fn()} />);
  const textbox = screen.getByRole('textbox');
  fireEvent.change(textbox, { target: { value: '/model' } });
  fireEvent.keyDown(textbox, { key: 'Enter' });
  await waitFor(() => expect(mocks.listModels.mock.calls.some(([id]) => id === 'native-model-command')).toBe(true));
  expect(mocks.send).not.toHaveBeenCalled();
});
