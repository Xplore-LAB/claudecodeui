import { useEffect, useId, useState } from 'react';
// Type-only: erased at build time, so it does not pull mermaid into the main chunk.
import type mermaid from 'mermaid';
import { useTranslation } from 'react-i18next';

import { useTheme } from '@/shared/context/ThemeContext';
import { downloadGeneratedFile } from '@/shared/utils';

// Mermaid is ~1.5MB minified, so it is loaded on demand the first time a
// diagram is rendered and shared by every instance afterwards.
let mermaidPromise: Promise<typeof mermaid> | null = null;
const loadMermaid = () => {
  mermaidPromise ??= import('mermaid').then((module) => module.default);
  return mermaidPromise;
};

type MermaidDiagramProps = {
  /** Raw mermaid source, i.e. the body of a ```mermaid fenced block. */
  code: string;
  exportable?: boolean;
};

/**
 * Renders a ```mermaid code block as an SVG diagram, GitHub-preview style.
 *
 * Used by the chat module to render mermaid blocks in assistant messages, and
 * by MarkdownCodeBlock inside code-editor for markdown previews.
 *
 * While mermaid is loading — or when the source doesn't parse (e.g. a block
 * that is still streaming in) — the raw source is shown instead, so the
 * content is never blank or replaced by an error box.
 */
export default function MermaidDiagram({ code, exportable = false }: MermaidDiagramProps) {
  const { t } = useTranslation('chat');
  const { isDarkMode } = useTheme();
  const reactId = useId();
  // Associate the rendered SVG with its source so an edit cannot export stale output.
  const [diagram, setDiagram] = useState<{ code: string; svg: string } | null>(null);
  const svg = diagram?.code === code ? diagram.svg : null;

  useEffect(() => {
    let cancelled = false;
    const renderId = `mermaid-${reactId.replace(/[^a-zA-Z0-9]/g, '')}`;

    loadMermaid()
      .then((mermaid) => {
        mermaid.initialize({
          startOnLoad: false,
          ...(exportable ? { htmlLabels: false } : {}),
          securityLevel: 'strict',
          theme: isDarkMode ? 'dark' : 'default',
          suppressErrorRendering: true,
        });
        return mermaid.render(renderId, code.trim());
      })
      .then((result) => {
        if (!cancelled) {
          setDiagram({ code, svg: result.svg });
        }
      })
      .catch(() => {
        if (!cancelled) {
          setDiagram(null);
        }
        // suppressErrorRendering still leaves the scratch element behind on
        // parse failures in some mermaid versions; clean it up.
        document.getElementById(`d${renderId}`)?.remove();
      });

    return () => {
      cancelled = true;
    };
  }, [code, exportable, isDarkMode, reactId]);

  return (
    <>
      {svg ? (
        <div
          className="my-3 flex justify-center overflow-x-auto rounded-xl border border-border bg-white p-4 dark:bg-zinc-900 [&_svg]:h-auto [&_svg]:max-w-full"
          dangerouslySetInnerHTML={{ __html: svg }}
        />
      ) : (
        <pre className="my-3 overflow-x-auto rounded-xl border border-border bg-muted/50 p-4 font-mono text-[0.8125rem] leading-relaxed text-muted-foreground dark:bg-zinc-900">
          {code.trim()}
        </pre>
      )}
      {exportable && (
        <div className="flex flex-wrap gap-2 text-sm">
          <button type="button" className="min-h-10 rounded-md border px-3 hover:bg-muted"
            onClick={() => downloadGeneratedFile(new Blob([code], { type: 'text/plain;charset=utf-8' }), 'diagram.mmd')}>
            {t('intelligentUi.exportMermaid', { defaultValue: 'Export Mermaid' })}
          </button>
          {svg && <button type="button" className="min-h-10 rounded-md border px-3 hover:bg-muted"
            onClick={() => downloadGeneratedFile(new Blob([svg], { type: 'image/svg+xml;charset=utf-8' }), 'diagram.svg')}>
            {t('intelligentUi.exportSvg', { defaultValue: 'Export SVG' })}
          </button>}
        </div>
      )}
    </>
  );
}
