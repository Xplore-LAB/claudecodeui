import { useEffect, useState } from 'react';
import type { Dispatch, RefObject, SetStateAction } from 'react';
import { Quote } from 'lucide-react';
import { useTranslation } from 'react-i18next';

import { formatTranscriptQuote } from '@/modules/chat/utils/chatFormatting';

type TranscriptQuoteButtonProps = {
  transcriptRef: RefObject<HTMLElement | null>;
  textareaRef: RefObject<HTMLTextAreaElement | null>;
  setInput: Dispatch<SetStateAction<string>>;
  maxLength?: number;
};

function messageBody(node: Node | null) {
  const element = node instanceof Element ? node : node?.parentElement;
  return element?.closest('[data-quotable-message]');
}

function selectedMessageText(transcript: HTMLElement | null) {
  const selection = window.getSelection();
  if (!transcript || !selection || selection.isCollapsed || selection.rangeCount !== 1) return '';
  const range = selection.getRangeAt(0);
  const source = messageBody(range.startContainer);
  if (!source || !transcript.contains(source) || source !== messageBody(range.endContainer)) return '';
  return selection.toString().trim();
}

/** Used by ChatInterface to append selected message text to its existing composer draft. */
export default function TranscriptQuoteButton({
  transcriptRef, textareaRef, setInput, maxLength,
}: TranscriptQuoteButtonProps) {
  const { t } = useTranslation('chat');
  // Keep the quote action visible while the user adjusts the platform's text selection.
  const [selectedText, setSelectedText] = useState('');

  useEffect(() => {
    function updateSelection() {
      setSelectedText(selectedMessageText(transcriptRef.current));
    }
    document.addEventListener('selectionchange', updateSelection);
    return () => document.removeEventListener('selectionchange', updateSelection);
  }, [transcriptRef]);

  function quoteSelection() {
    const text = selectedMessageText(transcriptRef.current);
    if (!text) return;
    const quote = formatTranscriptQuote(text);
    setInput((previous) => {
      const divider = previous ? '\n'.repeat(previous.endsWith('\n\n') ? 0 : previous.endsWith('\n') ? 1 : 2) : '';
      const room = maxLength === undefined ? quote.length : maxLength - previous.length - divider.length - 2;
      if (room < 3) return previous;
      const excerpt = quote.length <= room ? quote : `${quote.slice(0, room - 1)}…`;
      return `${previous}${divider}${excerpt}\n\n`;
    });

    window.getSelection()?.removeAllRanges();
    setSelectedText('');
    const textarea = textareaRef.current;
    textarea?.focus({ preventScroll: true });
    if (textarea) {
      window.requestAnimationFrame(() => {
        if (textareaRef.current === textarea) textarea.setSelectionRange(textarea.value.length, textarea.value.length);
      });
    }
  }

  if (!selectedText) return null;
  return (
    <div className="pointer-events-none absolute -top-11 right-3 z-30">
      <button
        type="button"
        className="pointer-events-auto flex min-h-10 items-center gap-1.5 rounded-full border border-border bg-card px-3 text-xs font-medium text-foreground shadow-sm hover:bg-accent focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring"
        onPointerDown={(event) => event.preventDefault()}
        onClick={quoteSelection}
      >
        <Quote aria-hidden="true" className="h-3.5 w-3.5" />
        {t('message.quoteSelection', { defaultValue: 'Quote selection' })}
      </button>
    </div>
  );
}
