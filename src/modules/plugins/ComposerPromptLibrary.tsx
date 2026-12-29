import { Bot, Layers, PenTool, Search, X } from 'lucide-react';
import { useId, useState } from 'react';
import type { ReactNode } from 'react';

import { AgentPromptPicker } from '@/modules/plugins/AgentPromptPicker';
import { COMPOSER_PROMPT_CATEGORIES, COMPOSER_PROMPT_PRESETS } from '@/modules/plugins/composerPromptPresets';
import { SkillPromptPicker } from '@/modules/skills';
import type { LLMProvider } from '@/shared/types';
import { Dialog, DialogContent, DialogTitle } from '@/shared/ui';
import { cn } from '@/shared/utils';

const SHORTCUT_STYLE = 'h-8 shrink-0 whitespace-nowrap rounded-full border border-border bg-muted/50 px-1.5 text-xs font-medium hover:bg-accent focus-visible:outline focus-visible:outline-2 sm:h-9 sm:px-3.5 sm:text-sm';
const PINNED_PROMPTS = COMPOSER_PROMPT_PRESETS
  .filter((preset) => preset.pinned !== false)
  .sort((a, b) => a.pinned - b.pinned);

type ComposerPromptLibraryProps = {
  locale: string;
  provider: LLMProvider;
  draft?: string;
  workspacePath?: string;
  insertText: (text: string, separator?: string) => boolean;
  children?: ReactNode;
  placement?: 'composer' | 'sidebar' | 'rail';
};

type PromptPreviewProps = {
  prompt: (typeof COMPOSER_PROMPT_PRESETS)[number];
  language: 'zh' | 'en';
  inserted: boolean;
  onInsert: (text: string) => void;
};

function PromptPreview({ prompt, language, inserted, onInsert }: PromptPreviewProps) {
  // Start with the source whenever the reader opens a different prompt.
  const [showAdaptation, setShowAdaptation] = useState(false);
  const english = language === 'en';
  // Our own prompts have one complete version, with no external excerpt or translation.
  if (prompt.source.kind === 'builtin') {
    return (
      <div className="min-w-0 rounded-lg border border-border p-3">
        <p className="text-sm font-medium">{prompt.source.label}</p>
        <p lang={language} className="mt-2 whitespace-pre-wrap break-words text-sm leading-relaxed text-muted-foreground">
          {prompt[language].text}
        </p>
        <button type="button" disabled={inserted} onClick={() => onInsert(prompt[language].text)}
          className="mt-3 block min-h-9 w-full rounded-md bg-primary px-3 text-sm font-medium text-primary-foreground hover:bg-primary/90 disabled:opacity-60">
          {inserted ? (english ? 'Already in draft' : '已在草稿中') : (english ? 'Insert into draft' : '插入草稿')}
        </button>
      </div>
    );
  }
  const sourceIsChinese = prompt.source.kind === 'original-excerpt';
  const excerpt = prompt.source.kind !== 'translation';
  const sourceLabel = sourceIsChinese
    ? (english ? 'Chinese original' : '中文原文')
    : (english ? 'Chinese translation' : '原文中译');
  const previewText = showAdaptation ? prompt[language].text : prompt.source.zhText;
  const insertLabel = showAdaptation
    ? (english ? 'Insert adaptation' : '插入改编版')
    : excerpt ? (english ? 'Insert excerpt' : '插入节选') : (english ? 'Insert translation' : '插入中译');

  return (
    <div className="min-w-0 rounded-lg border border-border p-3">
      <div className="mb-2 flex flex-wrap gap-1.5" role="group" aria-label={english ? 'Prompt versions' : '提示词版本'}>
        <button type="button" aria-pressed={!showAdaptation} onClick={() => setShowAdaptation(false)}
          className={cn(SHORTCUT_STYLE, !showAdaptation && 'border-primary/25 bg-accent text-accent-foreground')}>
          {sourceLabel}
        </button>
        <button type="button" aria-pressed={showAdaptation} onClick={() => setShowAdaptation(true)}
          className={cn(SHORTCUT_STYLE, showAdaptation && 'border-primary/25 bg-accent text-accent-foreground')}>
          {english ? 'CloudCLI adaptation' : 'CloudCLI 改编版'}
        </button>
      </div>
      {showAdaptation && <p className="text-sm font-medium">{prompt[language].description}</p>}
      {!showAdaptation && excerpt && (
        <p className="text-xs font-medium text-muted-foreground">{english ? 'Excerpt' : '节选'}</p>
      )}
      <p lang={showAdaptation ? language : 'zh-CN'} className="mt-2 whitespace-pre-wrap break-words text-sm leading-relaxed text-muted-foreground">
        {previewText}
      </p>
      <p className="mt-3 break-words text-xs text-muted-foreground">
        <span className="mr-1.5">{showAdaptation ? (english ? 'Adapted from' : '改编自') : (english ? 'Source' : '原文来源')}</span>
        <a href={prompt.source.url} target="_blank" rel="noopener noreferrer"
          className="text-primary underline underline-offset-2">
          {prompt.source.label}
        </a>
      </p>
      <button type="button" className="mt-3 block min-h-9 w-full rounded-md bg-primary px-3 text-sm font-medium text-primary-foreground hover:bg-primary/90"
        onClick={() => onInsert(previewText)}>
        {insertLabel}
      </button>
    </div>
  );
}

/** Used by DshGoComposerActions to insert prompts, agents, or skills into the chat composer. */
export function ComposerPromptLibrary({ locale, provider, workspacePath, draft = '', insertText, children, placement = 'composer' }: ComposerPromptLibraryProps) {
  const language = locale.toLowerCase().startsWith('en') ? 'en' : 'zh';
  const english = language === 'en';
  const promptsTitle = english ? 'Prompt library' : '提示词库';
  const agentsTitle = english ? 'My agents' : '我的智能体';
  const skillsTitle = english ? 'Skills' : '技能';
  const titleId = useId();
  // Tracks which library the user opened, including the closed state.
  const [library, setLibrary] = useState<'prompts' | 'agents' | 'skills' | null>(null);
  // Preserve the selected prompt and show feedback if the composer is unavailable.
  const [insertFailed, setInsertFailed] = useState(false);
  // Match typed words against labels and aliases in both supported languages.
  const [query, setQuery] = useState('');
  // The active category narrows search and browsing inside the library.
  const [category, setCategory] = useState<(typeof COMPOSER_PROMPT_CATEGORIES)[number]['id']>('all');
  // Show the source and full prompt for the result selected by the user.
  const [selection, setSelection] = useState<string | null>(null);

  const words = query.trim().toLowerCase().split(/\s+/).filter(Boolean);
  const matches = COMPOSER_PROMPT_PRESETS.filter((preset) => {
    if (category !== 'all' && preset.category !== category) return false;
    const searchText = `${preset.aliases} ${preset.zh.label} ${preset.zh.description} ${preset.en.label} ${preset.en.description} ${preset.source.label}`.toLowerCase();
    return words.every((word) => searchText.includes(word));
  });
  const selected = matches.find((preset) => preset.id === selection) ?? matches[0];
  // Derive this from the active draft so removing the prompt or switching sessions re-enables it.
  const isInserted = (preset: PromptPreviewProps['prompt']) =>
    preset.source.kind === 'builtin' && (draft.includes(preset.zh.text) || draft.includes(preset.en.text));

  function closeLibrary() {
    setLibrary(null);
    setQuery('');
    setCategory('all');
    setSelection(null);
    setInsertFailed(false);
  }

  function insertPrompt(text: string) {
    if (insertText(text, '\n\n')) closeLibrary();
    else setInsertFailed(true);
  }

  const titles = { prompts: promptsTitle, agents: agentsTitle, skills: skillsTitle };
  const title = library ? titles[library] : promptsTitle;
  const triggerStyle = placement === 'rail'
    ? 'flex h-8 w-8 items-center justify-center rounded-lg text-muted-foreground hover:bg-accent hover:text-foreground'
    : cn(SHORTCUT_STYLE, 'flex min-w-8 items-center justify-center gap-1.5 bg-background text-muted-foreground hover:text-foreground',
      placement === 'sidebar' && 'h-9 min-w-0 flex-1 rounded-lg px-2');

  const triggerLabelStyle = placement === 'composer' ? 'hidden min-[420px]:inline' : '';
  return (
    <Dialog open={library !== null} onOpenChange={(open) => { if (!open) closeLibrary(); }}>
      <div className={cn('flex min-w-0 items-center gap-1.5', {
        'composer-shortcuts-row mx-auto w-full max-w-4xl px-3 pb-1': placement === 'composer',
        'mb-3 w-full': placement === 'sidebar',
        'flex-col gap-1': placement === 'rail',
      })}>
        {placement === 'composer' && (
        <div className="flex min-w-0 flex-1 items-center gap-1.5 overflow-x-auto" role="group" aria-label={english ? 'Quick prompts' : '常用提示词'}>
          {PINNED_PROMPTS.map((preset) => (
            <button key={preset.id} type="button" disabled={isInserted(preset)}
              className={cn(SHORTCUT_STYLE, preset.id === 'paper-figure' && 'inline-flex items-center gap-1 border-primary/25 bg-primary/5 text-primary disabled:opacity-60')}
              title={isInserted(preset) ? (english ? 'Already in draft' : '已在草稿中') : preset[language].description}
              onClick={() => insertText(preset[language].text, '\n\n')}>
              {preset.id === 'paper-figure' && <PenTool className="h-3.5 w-3.5" aria-hidden="true" />}
              {preset[language].label}
            </button>
          ))}
          {children}
        </div>
        )}
        <button type="button" aria-haspopup="dialog" aria-expanded={library === 'prompts'} aria-label={promptsTitle}
          title={promptsTitle} className={triggerStyle} onClick={() => setLibrary('prompts')}>
          <Search className="h-3.5 w-3.5" aria-hidden="true" />
          {placement !== 'rail' && <span className={triggerLabelStyle}>{english ? 'Prompts' : '提示词'}</span>}
        </button>
        <button type="button" aria-haspopup="dialog" aria-expanded={library === 'agents'} aria-label={agentsTitle}
          title={agentsTitle} className={triggerStyle} onClick={() => setLibrary('agents')}>
          <Bot className="h-3.5 w-3.5" aria-hidden="true" />
          {placement !== 'rail' && <span className={triggerLabelStyle}>{agentsTitle}</span>}
        </button>
        <button type="button" aria-haspopup="dialog" aria-expanded={library === 'skills'} aria-label={skillsTitle}
          title={skillsTitle} className={triggerStyle} onClick={() => setLibrary('skills')}>
          <Layers className="h-3.5 w-3.5" aria-hidden="true" />
          {placement !== 'rail' && <span className={triggerLabelStyle}>{skillsTitle}</span>}
        </button>
      </div>
      <DialogContent aria-labelledby={titleId} wrapperClassName={placement === 'composer' ? undefined : 'z-[60]'}
        className="max-h-[82dvh] w-[calc(100%-1.5rem)] max-w-2xl overflow-y-auto p-4 sm:p-5">
        <div className="mb-3 flex items-center justify-between gap-2">
          <DialogTitle id={titleId} className="not-sr-only text-base font-semibold">{title}</DialogTitle>
          <button type="button" aria-label={english ? 'Close library' : '关闭面板'}
            onClick={closeLibrary}
            className="grid h-8 w-8 shrink-0 place-items-center rounded-md text-muted-foreground hover:bg-muted hover:text-foreground">
            <X className="h-4 w-4" aria-hidden="true" />
          </button>
        </div>
        {insertFailed && <p role="alert" className="mb-3 text-sm text-destructive">
          {english ? 'Open a chat or start a draft in a project before inserting.' : '请先打开一个会话，或在项目内新建会话，再插入。'}
        </p>}
        {library === 'agents' && <AgentPromptPicker language={language} onInsert={insertPrompt} />}
        {library === 'skills' && (
          <SkillPromptPicker key={JSON.stringify([provider, workspacePath])} language={language}
            provider={provider} workspacePath={workspacePath} onInsert={insertPrompt} />
        )}
        {library === 'prompts' && <>
        <input
          type="search"
          aria-label={english ? 'Search prompts' : '搜索提示词'}
          placeholder={english ? 'Search prompts or authors' : '搜索提示词或作者'}
          value={query}
          onChange={(event) => setQuery(event.target.value)}
          className="mb-3 h-10 w-full rounded-lg border border-border bg-background px-3 text-base placeholder:text-muted-foreground focus-visible:outline focus-visible:outline-2 focus-visible:outline-ring"
        />
        <div className="mb-3 flex flex-wrap items-center gap-1.5" role="group" aria-label={english ? 'Prompt categories' : '提示词分类'}>
          {COMPOSER_PROMPT_CATEGORIES.map((option) => (
            <button key={option.id} type="button" aria-pressed={category === option.id}
              onClick={() => { setCategory(option.id); setSelection(null); }}
              className={cn('min-h-8 rounded-full border border-border px-2 text-xs focus-visible:outline focus-visible:outline-2',
                category === option.id ? 'border-primary/25 bg-accent font-medium text-accent-foreground' : 'text-muted-foreground hover:bg-muted')}>
              {option[language]}
            </button>
          ))}
        </div>
        {selected ? (
          <div className="grid min-w-0 gap-3 sm:grid-cols-[minmax(0,10rem)_minmax(0,1fr)]">
            <div className="max-h-36 space-y-1 overflow-y-auto sm:max-h-80" role="group" aria-label={english ? 'Matching prompts' : '搜索结果'}>
              {matches.map((preset) => (
                <button key={preset.id} type="button" aria-pressed={preset.id === selected.id}
                  onClick={() => setSelection(preset.id)}
                  className={cn('block w-full rounded-md px-3 py-2 text-left text-sm hover:bg-muted focus-visible:outline focus-visible:outline-2',
                    preset.id === selected.id && 'bg-accent font-medium text-accent-foreground')}>
                  {preset[language].label}
                </button>
              ))}
            </div>
            <PromptPreview key={selected.id} prompt={selected} language={language} inserted={isInserted(selected)}
              onInsert={insertPrompt} />
          </div>
        ) : (
          <p role="status" className="text-sm text-muted-foreground">{english ? 'No matching prompts' : '没有匹配的提示词'}</p>
        )}
        </>}
      </DialogContent>
    </Dialog>
  );
}
