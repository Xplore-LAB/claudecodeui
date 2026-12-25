import { Loader2, Sparkles, Undo2 } from 'lucide-react';
import { useEffect, useRef, useState } from 'react';
import { useTranslation } from 'react-i18next';

import { PromptInputButton } from '@/modules/chat/composer/PromptInput';
import { api } from '@/shared/api';

type DraftRefinementButtonProps = {
  draft: string;
  disabled: boolean;
  replaceDraft: (expected: string, text: string) => boolean;
};

/** Offers draft editing and one-step undo in ChatComposer. */
export function DraftRefinementButton({ draft, disabled, replaceDraft }: DraftRefinementButtonProps) {
  const { i18n } = useTranslation();
  const chinese = (i18n?.resolvedLanguage ?? i18n?.language ?? '').startsWith('zh');
  const request = useRef<AbortController | null>(null);
  // Keeps the toolbar responsive while only one rewrite request is active.
  const [busy, setBusy] = useState(false);
  // Recover the exact previous draft while the editor still shows the result.
  const [undo, setUndo] = useState<{ original: string; refined: string } | null>(null);
  // Explain unsuccessful or unchanged results next to the control.
  const [feedback, setFeedback] = useState<{ draft: string; message: string } | null>(null);
  const notice = feedback?.draft === draft ? feedback.message : '';
  const setNotice = (message: string) => setFeedback({ draft, message });

  useEffect(() => () => request.current?.abort(), [draft, disabled]);

  const canUndo = undo !== null && draft === undo.refined;
  const label = busy
    ? (chinese ? '正在优化提示词' : 'Refining draft')
    : canUndo ? (chinese ? '撤销优化' : 'Undo refinement') : (chinese ? '优化提示词' : 'Refine draft');
  const shortLabel = canUndo ? (chinese ? '撤销' : 'Undo') : (chinese ? '优化' : 'Refine');

  async function refine() {
    if (request.current || !draft.trim() || disabled) return;
    setNotice('');
    if (canUndo && undo) {
      if (replaceDraft(undo.refined, undo.original)) setUndo(null);
      return;
    }

    const controller = new AbortController();
    request.current = controller;
    setBusy(true);
    try {
      const response = await api.user.refineDraft(draft, { signal: controller.signal });
      if (controller.signal.aborted) return;
      if (response.status === 413) {
        setNotice(chinese ? '草稿太长' : 'Draft is too long');
        return;
      }
      if (!response.ok) throw new Error('Draft refinement failed');
      const result = await response.json() as { text?: unknown };
      if (controller.signal.aborted) return;
      if (typeof result.text !== 'string' || !result.text.trim()) throw new Error('Empty draft refinement');
      if (result.text === draft.trim()) {
        setNotice(chinese ? '无需调整' : 'Already clear');
      } else if (replaceDraft(draft, result.text)) {
        setUndo({ original: draft, refined: result.text });
      } else {
        setNotice(chinese ? '草稿已变更' : 'Draft changed');
      }
    } catch {
      if (!controller.signal.aborted) setNotice(chinese ? '优化失败' : 'Refinement failed');
    } finally {
      request.current = null;
      setBusy(false);
    }
  }

  return <>
    <PromptInputButton className="shrink-0 text-primary lg:w-auto lg:px-2" disabled={disabled || busy || !draft.trim()}
      aria-label={label} aria-busy={busy} tooltip={{ content: label }} onClick={() => void refine()}>
      {busy ? <Loader2 className="animate-spin" /> : canUndo ? <Undo2 /> : <Sparkles />}
      <span className="hidden text-xs lg:inline">{shortLabel}</span>
    </PromptInputButton>
    {notice && <span role="status" className="whitespace-nowrap text-xs text-muted-foreground">{notice}</span>}
  </>;
}
