import { ChevronDown, Loader2, Sparkles, Undo2 } from 'lucide-react';
import { useEffect, useRef, useState } from 'react';
import { useTranslation } from 'react-i18next';

import { PromptInputButton } from '@/modules/chat/composer/PromptInput';
import { RESEARCH_HINTS, suggestDraftFocus } from '@/modules/chat/utils/draftResearch';
import type { DraftFocus } from '@/modules/chat/utils/draftResearch';
import { api } from '@/shared/api';
import type { ChatMessage } from '@/shared/types';
import { Button } from '@/shared/ui';
import { ComposerDialog } from '@/modules/chat/composer/ComposerDialog';

type DraftRefinementButtonProps = {
  draft: string;
  disabled: boolean;
  projectId?: string;
  messages?: ChatMessage[];
  replaceDraft: (expected: string, text: string) => boolean;
};

type Preview = {
  original: string;
  text: string;
  questions: string[];
  focus: DraftFocus;
  source?: string;
  includeSource: boolean;
};

/** Offers draft editing and one-step undo in ChatComposer. */
export function DraftRefinementButton({ draft, disabled, projectId, messages, replaceDraft }: DraftRefinementButtonProps) {
  const { i18n } = useTranslation();
  const chinese = (i18n?.resolvedLanguage ?? i18n?.language ?? '').startsWith('zh');
  const request = useRef<AbortController | null>(null);
  const options = useRef<HTMLDetailsElement>(null);
  // Keeps the toolbar responsive while only one rewrite request is active.
  const [busy, setBusy] = useState(false);
  // Recover the exact previous draft while the editor still shows the result.
  const [undo, setUndo] = useState<{ original: string; refined: string } | null>(null);
  // Explain unsuccessful or unchanged results next to the control.
  const [notice, setNotice] = useState('');
  // Stage the organized task and its questions until the user applies or dismisses them.
  const [preview, setPreview] = useState<Preview | null>(null);

  useEffect(() => () => request.current?.abort(), []);

  const canUndo = undo !== null && draft === undo.refined;
  const label = busy
    ? (chinese ? '正在优化提示词' : 'Refining draft')
    : canUndo ? (chinese ? '撤销优化' : 'Undo refinement') : (chinese ? '优化提示词' : 'Organize task');
  const shortLabel = canUndo ? (chinese ? '撤销' : 'Undo') : (chinese ? '优化' : 'Refine');
  const useChineseText = preview && /\p{Script=Han}/u.test(preview.original);
  const hint = preview ? RESEARCH_HINTS[preview.focus][useChineseText ? 'cnText' : 'enText'] : '';
  const reference = preview?.includeSource && preview.source && hint
    ? (useChineseText ? '项目资料见 ' : 'See project file ') + '`' + preview.source + '`' : '';
  const finalText = [preview?.text, hint && !preview?.text.includes(hint) ? hint : '', reference].filter(Boolean).join('\n\n');

  function apply(original: string, text: string) {
    if (replaceDraft(original, text)) setUndo({ original, refined: text });
    else setNotice(chinese ? '草稿已变更' : 'Draft changed');
  }

  async function refine(mode: 'organize' | 'polish') {
    if (request.current || !draft.trim() || disabled) return;
    setNotice('');
    if (mode === 'organize' && canUndo && undo) {
      if (replaceDraft(undo.refined, undo.original)) setUndo(null);
      return;
    }

    const controller = new AbortController();
    request.current = controller;
    setBusy(true);
    try {
      const options = { signal: controller.signal };
      const response = mode === 'organize' && projectId
        ? await api.user.refineDraft(draft, mode, options, projectId)
        : await api.user.refineDraft(draft, mode, options);
      if (controller.signal.aborted) return;
      if (response.status === 413) {
        setNotice(chinese ? '草稿太长' : 'Draft is too long');
        return;
      }
      if (!response.ok) throw new Error('Draft refinement failed');
      const result = await response.json() as { text?: unknown; questions?: string[]; focus?: unknown; source?: string };
      if (controller.signal.aborted) return;
      if (typeof result.text !== 'string' || !result.text.trim()) throw new Error('Empty draft refinement');
      const questions = result.questions ?? [];
      if (mode === 'organize') {
        setPreview({
          original: draft, text: result.text, questions, source: result.source, includeSource: false,
          focus: suggestDraftFocus(draft, result.focus, messages),
        });
      } else if (result.text === draft.trim()) {
        setNotice(chinese ? '无需调整' : 'Already clear');
      } else {
        apply(draft, result.text);
      }
    } catch {
      if (!controller.signal.aborted) setNotice(chinese ? '优化失败' : 'Refinement failed');
    } finally {
      request.current = null;
      if (!controller.signal.aborted) setBusy(false);
    }
  }

  return <>
    <PromptInputButton className="shrink-0 text-primary lg:w-auto lg:px-2" disabled={disabled || busy || !draft.trim()}
      aria-label={label} aria-busy={busy} tooltip={{ content: label }} onClick={() => void refine('organize')}>
      {busy ? <Loader2 className="animate-spin" /> : canUndo ? <Undo2 /> : <Sparkles />}
      <span className="hidden text-xs lg:inline">{shortLabel}</span>
    </PromptInputButton>
    {!disabled && !busy && draft.trim() && (
      <details ref={options} className="relative shrink-0">
        <summary aria-label={chinese ? '优化选项' : 'Refinement options'}
          className="grid h-9 w-6 cursor-pointer list-none place-items-center rounded-lg text-muted-foreground hover:bg-accent [&::-webkit-details-marker]:hidden">
          <ChevronDown className="size-3.5" aria-hidden />
        </summary>
        <div className="absolute bottom-full left-0 z-30 mb-2 whitespace-nowrap rounded-lg border bg-popover p-1 shadow-lg">
          <Button variant="ghost" type="button" size="sm" onClick={() => {
            if (options.current) options.current.open = false;
            void refine('polish');
          }}>{chinese ? '轻度润色' : 'Light polish'}</Button>
        </div>
      </details>
    )}
    {preview && (
      <ComposerDialog open onOpenChange={open => { if (!open) setPreview(null); }}
        title={chinese ? '整理任务预览' : 'Organized task preview'}
        footer={<>
          <Button variant="outline" type="button" onClick={() => setPreview(null)}>
            {chinese ? '保留原文' : 'Keep original'}
          </Button>
          <Button type="button" disabled={disabled || draft !== preview.original || finalText === draft.trim()} onClick={() => {
            apply(preview.original, finalText);
            setPreview(null);
          }}>{chinese ? '应用改写' : 'Apply rewrite'}</Button>
        </>}>
        <label className="flex items-center justify-between gap-2 text-sm">
          {chinese ? '任务类型' : 'Task type'}
          <select className="min-w-0 rounded-md border border-border bg-background py-1.5 pl-2 pr-10 text-sm"
            value={preview.focus} onChange={event => setPreview({
              ...preview, focus: event.target.value as DraftFocus, includeSource: false,
            })}>
            {Object.entries(RESEARCH_HINTS).map(([key, item]) => (
              <option key={key} value={key}>{chinese ? item.zh : item.en}</option>
            ))}
          </select>
        </label>
        {hint && preview.source && (
          <label className="flex items-start gap-2 text-sm">
            <input className="mt-1" type="checkbox" checked={preview.includeSource}
              onChange={event => setPreview({ ...preview, includeSource: event.target.checked })} />
            <span className="min-w-0">{chinese ? '附上本项目入口（仅路径）' : 'Include project reference (path only)'}
              <code className="mt-1 block break-all text-xs text-muted-foreground">{preview.source}</code>
            </span>
          </label>
        )}
        <p className="whitespace-pre-wrap break-words rounded-lg bg-muted/65 px-3 py-2.5 text-sm leading-relaxed" dir="auto">{finalText}</p>
        {preview.text !== preview.original.trim() && (
          <details className="text-xs text-muted-foreground">
            <summary className="cursor-pointer">{chinese ? '对照原文' : 'Compare original'}</summary>
            <p className="mt-2 whitespace-pre-wrap break-words">{preview.original}</p>
          </details>
        )}
        {preview.questions.length > 0 && (
          <div className="space-y-1.5 text-sm">
            <p className="font-medium">{chinese ? '可补充的信息' : 'Details you could clarify'}</p>
            <ul className="list-disc space-y-1 ps-5 leading-relaxed text-muted-foreground">
              {preview.questions.map((question, index) => <li key={index}>{question}</li>)}
            </ul>
          </div>
        )}
        {draft !== preview.original && <p role="status" className="text-sm text-muted-foreground">
          {chinese ? '草稿已变更，请重新优化。' : 'The draft changed. Run refinement again.'}
        </p>}
      </ComposerDialog>
    )}
    {notice && <span role="status" className="whitespace-nowrap text-xs text-muted-foreground">{notice}</span>}
  </>;
}
