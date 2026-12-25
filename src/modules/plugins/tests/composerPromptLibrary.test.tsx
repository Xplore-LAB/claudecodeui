import { fireEvent, render, screen, within } from '@testing-library/react';
import { beforeEach, expect, test, vi } from 'vitest';

import { ComposerPromptLibrary } from '@/modules/plugins/ComposerPromptLibrary';
import { DshGoComposerActions } from '@/modules/plugins/DshGoComposerActions';

const { requests, skills } = vi.hoisted(() => ({ requests: vi.fn(), skills: vi.fn() }));
vi.mock('@/shared/api', () => ({ authenticatedFetch: requests, api: { providers: { skills } } }));
vi.mock('react-i18next', () => ({
  useTranslation: () => ({ i18n: { language: 'zh-CN' }, t: (key: string) => key }),
}));

beforeEach(() => {
  requests.mockReset();
  skills.mockReset();
  requests.mockImplementation(async () => new Response(JSON.stringify({
    allowedComposerActions: ['dsh-go-example-quick/translate'],
    plugins: [
      { pkg: 'dsh-go-example-quick', title: 'Quick', contributes: { 'composer.actions': [
        { id: 'summarize', label: '总结', ready: true, effect: [{ type: 'insert', text: '旧总结' }] },
        { id: 'translate', label: '译成英文', ready: true },
      ] } },
      { pkg: 'personal', title: 'Personal', contributes: { 'composer.actions': [
        { id: 'custom', label: '我的模板', ready: true, effect: [{ type: 'insert', text: '用户自己的提示词' }] },
      ] } },
    ],
  })));
});

test('curated shortcuts insert editable prompts and keep custom plugin actions', async () => {
  const insertText = vi.fn(() => true);
  render(<DshGoComposerActions provider="codex" hidden={false} sessionId="demo" insertText={insertText} />);

  await screen.findByRole('button', { name: '我的模板' });
  expect(screen.queryByRole('button', { name: '总结' })).toBeNull();
  expect(screen.queryByRole('button', { name: '译成英文' })).toBeNull();
  fireEvent.click(screen.getByRole('button', { name: '检索资料' }));
  expect(insertText).toHaveBeenCalledWith(expect.stringContaining('原始来源链接'), '\n\n');
  expect(requests).toHaveBeenCalledOnce();
});

test('the library finds a prompt by alias and shows its source before insertion', () => {
  const insertText = vi.fn(() => true);
  render(<DshGoComposerActions provider="codex" hidden={false} insertText={insertText} />);
  fireEvent.click(screen.getByRole('button', { name: '提示词库' }));
  const dialog = screen.getByRole('dialog', { name: '提示词库' });
  const search = within(dialog).getByRole('searchbox', { name: '搜索提示词' });

  fireEvent.change(search, { target: { value: '不存在的提示词' } });
  expect(within(dialog).getByRole('status').textContent).toContain('没有匹配');
  fireEvent.change(search, { target: { value: '中译英' } });
  const results = within(dialog).getByRole('group', { name: '搜索结果' });
  expect(within(results).getAllByRole('button', { pressed: true }).map(button => button.textContent)).toEqual(['上条转英文']);
  expect(within(dialog).getByRole('link', { name: /李继刚/ }).getAttribute('href'))
    .toContain('https://github.com/lijigang/write-prompt/blob/main/');
  expect(within(dialog).getByRole('button', { name: '中文原文', pressed: true })).toBeTruthy();
  expect(within(dialog).getByText('节选')).toBeTruthy();
  expect(within(dialog).getByText(/将用户输入按信达雅三层标准翻译为中文/)).toBeTruthy();
  expect(insertText).not.toHaveBeenCalled();

  fireEvent.click(within(dialog).getByRole('button', { name: 'CloudCLI 改编版' }));
  expect(within(dialog).getByText('改编自')).toBeTruthy();
  fireEvent.click(within(dialog).getByRole('button', { name: '插入改编版' }));
  expect(insertText).toHaveBeenCalledExactlyOnceWith(expect.stringContaining('你上一条有实质内容的回复正文'), '\n\n');
  expect(screen.queryByRole('dialog', { name: '提示词库' })).toBeNull();
});

test('categories and author search find writing prompts based on the conversation', () => {
  const insertText = vi.fn(() => true);
  render(<DshGoComposerActions provider="codex" hidden={false} insertText={insertText} />);
  fireEvent.click(screen.getByRole('button', { name: '提示词库' }));
  const dialog = screen.getByRole('dialog', { name: '提示词库' });
  const categories = within(dialog).getByRole('group', { name: '提示词分类' });
  fireEvent.click(within(categories).getByRole('button', { name: '写作' }));
  const results = within(dialog).getByRole('group', { name: '搜索结果' });
  expect(within(results).getByRole('button', { name: '对话成稿' })).toBeTruthy();
  expect(within(results).queryByRole('button', { name: '上条转英文' })).toBeNull();

  fireEvent.change(within(dialog).getByRole('searchbox'), { target: { value: 'Simon Willison' } });
  expect(within(results).getAllByRole('button').map(button => button.textContent)).toEqual(['编辑反馈']);
  fireEvent.click(within(dialog).getByRole('button', { name: 'CloudCLI 改编版' }));
  fireEvent.click(within(dialog).getByRole('button', { name: '插入改编版' }));
  expect(insertText).toHaveBeenCalledExactlyOnceWith(expect.stringContaining('当前对话里最新的草稿'), '\n\n');
});

test('the science category finds research workflows by topic and author', () => {
  const insertText = vi.fn(() => true);
  render(<DshGoComposerActions provider="codex" hidden={false} insertText={insertText} />);
  fireEvent.click(screen.getByRole('button', { name: '提示词库' }));
  const dialog = screen.getByRole('dialog', { name: '提示词库' });
  const categories = within(dialog).getByRole('group', { name: '提示词分类' });
  fireEvent.click(within(categories).getByRole('button', { name: '科研' }));
  const results = within(dialog).getByRole('group', { name: '搜索结果' });
  expect(within(results).getByRole('button', { name: '设计对照实验' })).toBeTruthy();
  expect(within(results).getByRole('button', { name: '起草论文引言' })).toBeTruthy();
  expect(within(results).queryByRole('button', { name: '润色表达' })).toBeNull();

  const search = within(dialog).getByRole('searchbox');
  fireEvent.change(search, { target: { value: '数据泄漏' } });
  expect(within(results).getAllByRole('button').map(button => button.textContent)).toEqual(['设计对照实验']);
  fireEvent.change(search, { target: { value: 'Google Research' } });
  expect(within(results).getAllByRole('button').map(button => button.textContent)).toEqual(['起草论文引言']);
  expect(within(dialog).getByRole('button', { name: '原文中译', pressed: true })).toBeTruthy();
  expect(within(dialog).getByText(/论文标题：\{\{ title \}\}/)).toBeTruthy();
  expect(within(dialog).getByRole('link', { name: /Google Research/ }).getAttribute('href'))
    .toBe('https://aclanthology.org/2025.aisd-main.4.pdf#page=12');
  fireEvent.click(within(dialog).getByRole('button', { name: 'CloudCLI 改编版' }));

  fireEvent.change(search, { target: { value: 'Karpathy' } });
  expect(within(results).getAllByRole('button').map(button => button.textContent)).toEqual(['小步试验']);
  expect(within(dialog).getByRole('link', { name: /Andrej Karpathy/ }).getAttribute('href'))
    .toBe('https://github.com/karpathy/autoresearch/blob/master/program.md#L17-L27');
  expect(within(dialog).getByRole('button', { name: '原文中译', pressed: true })).toBeTruthy();
  expect(within(dialog).getByText('节选')).toBeTruthy();
  expect(insertText).not.toHaveBeenCalled();

  fireEvent.click(within(dialog).getByRole('button', { name: 'CloudCLI 改编版' }));
  fireEvent.click(within(dialog).getByRole('button', { name: '插入改编版' }));
  expect(insertText).toHaveBeenCalledExactlyOnceWith(expect.stringContaining('明确预算内运行'), '\n\n');
});

test('a source translation inserts the translated prompt with its original placeholders', () => {
  const insertText = vi.fn(() => true);
  render(<DshGoComposerActions provider="codex" hidden={false} insertText={insertText} />);
  fireEvent.click(screen.getByRole('button', { name: '提示词库' }));
  const dialog = screen.getByRole('dialog', { name: '提示词库' });
  expect(within(dialog).getByRole('button', { name: '原文中译', pressed: true })).toBeTruthy();
  expect(within(dialog).getByText('原文来源')).toBeTruthy();
  expect(within(dialog).queryByText('节选')).toBeNull();
  expect(insertText).not.toHaveBeenCalled();

  fireEvent.click(within(dialog).getByRole('button', { name: '插入中译' }));
  expect(insertText).toHaveBeenCalledExactlyOnceWith(expect.stringContaining('笔记：[粘贴]'), '\n\n');
  expect(screen.queryByRole('dialog', { name: '提示词库' })).toBeNull();
});

test('the session sidebar lists and searches custom agent prompts next to the prompt library', () => {
  const insertText = vi.fn(() => true);
  render(<ComposerPromptLibrary provider="codex" locale="zh-CN" placement="sidebar" insertText={insertText} />);

  expect(screen.getByRole('button', { name: '提示词库' })).toBeTruthy();
  fireEvent.click(screen.getByRole('button', { name: '我的智能体' }));
  const dialog = screen.getByRole('dialog', { name: '我的智能体' });
  expect(within(dialog).getByRole('button', { name: 'Zotero 文献智能体', pressed: true })).toBeTruthy();
  expect(within(dialog).getByRole('button', { name: '科研工具调度员' })).toBeTruthy();
  expect(insertText).not.toHaveBeenCalled();

  fireEvent.change(within(dialog).getByRole('searchbox', { name: '搜索智能体' }), { target: { value: '语义化' } });
  expect(within(dialog).getByRole('button', { name: '工业过程文献综述智能体', pressed: true })).toBeTruthy();
  expect(within(dialog).queryByRole('button', { name: 'Zotero 文献智能体' })).toBeNull();
  fireEvent.click(within(dialog).getByRole('button', { name: '插入草稿' }));
  expect(insertText).toHaveBeenCalledExactlyOnceWith(expect.stringContaining('$industrial-literature-agent'), '\n\n');
  expect(screen.queryByRole('dialog')).toBeNull();
});

test('agent prompt stays open when no target draft is available', () => {
  render(<ComposerPromptLibrary provider="codex" locale="zh-CN" placement="rail" insertText={() => false} />);
  fireEvent.click(screen.getByRole('button', { name: '我的智能体' }));
  const dialog = screen.getByRole('dialog', { name: '我的智能体' });
  fireEvent.click(within(dialog).getByRole('button', { name: '插入草稿' }));
  expect(within(dialog).getByRole('alert').textContent).toContain('请先打开一个会话');
  expect(within(dialog).getByRole('button', { name: 'Zotero 文献智能体', pressed: true })).toBeTruthy();
});

test('the skills library loads the current workspace and provider only when opened', async () => {
  skills.mockResolvedValue(Response.json({ data: { skills: [
    { name: 'test-research', command: '$test-research', description: '查阅工业数据', scope: 'repo' },
    { name: 'test-research', command: '$test-research', description: '个人版本', scope: 'user' },
    { name: 'test-papers', command: '$test-papers', description: '检索论文', scope: 'user' },
  ] } }));
  const insertText = vi.fn(() => true);
  render(<ComposerPromptLibrary provider="codex" workspacePath="/work/project" locale="zh-CN" placement="sidebar" insertText={insertText} />);
  expect(skills).not.toHaveBeenCalled();
  fireEvent.click(screen.getByRole('button', { name: '技能' }));
  const dialog = screen.getByRole('dialog', { name: '技能' });
  await within(dialog).findByText('Codex · 2 项技能');
  expect(skills).toHaveBeenCalledExactlyOnceWith('codex', expect.objectContaining({ workspacePath: '/work/project' }));
  expect(within(dialog).getByText('工作区')).toBeTruthy();
  fireEvent.change(within(dialog).getByRole('searchbox', { name: '搜索技能' }), { target: { value: '论文' } });
  expect(within(dialog).getByRole('button', { name: '$test-papers', pressed: true })).toBeTruthy();
  expect(insertText).not.toHaveBeenCalled();
  fireEvent.click(within(dialog).getByRole('button', { name: '插入草稿' }));
  expect(insertText).toHaveBeenCalledExactlyOnceWith('$test-papers ', '\n\n');
  expect(screen.queryByRole('dialog')).toBeNull();
});

test('skill origin filters use verified installations rather than user scope alone', async () => {
  skills.mockResolvedValue(Response.json({ data: { skills: [
    { name: 'zotero-research-assistant', command: '$zotero-research-assistant', scope: 'user',
      sourcePath: '/home/test/.codex/skills/zotero-research-assistant/SKILL.md' },
    { name: 'researchwrite', command: '$researchwrite', scope: 'user',
      sourcePath: '/home/test/.codex/skills/nature-proposal-writer/SKILL.md' },
    { name: 'lark-doc', command: '$lark-doc', scope: 'user', sourcePath: '/home/test/.agents/skills/lark-doc/SKILL.md' },
    { name: 'skill-creator', command: '$skill-creator', scope: 'system' },
    { name: 'airsep-research', command: '$airsep-research', scope: 'repo',
      sourcePath: '/work/elsewhere/.agents/skills/airsep-research/SKILL.md' },
  ] } }));
  render(<ComposerPromptLibrary provider="codex" locale="zh-CN" placement="sidebar" insertText={() => true} />);
  fireEvent.click(screen.getByRole('button', { name: '技能' }));
  const dialog = screen.getByRole('dialog', { name: '技能' });
  const filters = await within(dialog).findByRole('group', { name: '技能来源' });
  const list = within(dialog).getByRole('group', { name: '可用技能' });

  fireEvent.click(within(filters).getByRole('button', { name: '我们制作 1' }));
  expect(within(list).getAllByRole('button').map((item) => item.getAttribute('aria-label')))
    .toEqual(['$zotero-research-assistant']);
  fireEvent.click(within(filters).getByRole('button', { name: '外部来源 2' }));
  expect(within(dialog).getByText('外部来源 · Nature Skills')).toBeTruthy();
  fireEvent.change(within(dialog).getByRole('searchbox'), { target: { value: 'Lark CLI' } });
  expect(within(list).getAllByRole('button').map((item) => item.getAttribute('aria-label')))
    .toEqual(['$lark-doc']);
  fireEvent.change(within(dialog).getByRole('searchbox'), { target: { value: '' } });
  fireEvent.click(within(filters).getByRole('button', { name: '系统内置 1' }));
  expect(within(list).getByRole('button', { name: '$skill-creator' })).toBeTruthy();
  fireEvent.click(within(filters).getByRole('button', { name: '来源待核实 1' }));
  expect(within(list).getByRole('button', { name: '$airsep-research' })).toBeTruthy();
});

test('Chinese skill summaries are visible and searchable without changing invocation', async () => {
  skills.mockResolvedValue(Response.json({ data: { skills: [
    { name: 'literature-review', command: '$literature-review', scope: 'user', description: 'Find and synthesize research papers.' },
    { name: 'existing-notes', command: '$existing-notes', scope: 'user', description: '整理会话笔记。保留出处。' },
  ] } }));
  const insertText = vi.fn(() => true);
  render(<ComposerPromptLibrary provider="codex" locale="zh-CN" placement="sidebar" insertText={insertText} />);
  fireEvent.click(screen.getByRole('button', { name: '技能' }));
  const dialog = screen.getByRole('dialog', { name: '技能' });
  const list = await within(dialog).findByRole('group', { name: '可用技能' });
  expect(within(list).getByText(/开展文献综述与筛选/)).toBeTruthy();
  expect(within(list).getByText('整理会话笔记。')).toBeTruthy();
  expect(within(dialog).getByText('查看原文说明')).toBeTruthy();
  fireEvent.change(within(dialog).getByRole('searchbox'), { target: { value: '文献综述' } });
  expect(within(list).getAllByRole('button')).toHaveLength(1);
  expect(within(list).getByRole('button', { name: '$literature-review' })).toBeTruthy();
  fireEvent.click(within(dialog).getByRole('button', { name: '插入草稿' }));
  expect(insertText).toHaveBeenCalledExactlyOnceWith('$literature-review ', '\n\n');
});
