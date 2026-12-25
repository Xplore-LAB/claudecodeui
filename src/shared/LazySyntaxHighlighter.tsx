import { lazy, Suspense } from 'react';
import type { SyntaxHighlighterProps } from 'react-syntax-highlighter';

const SyntaxHighlighter = lazy(() =>
  import('@/shared/syntaxHighlighter').then(({ SyntaxHighlighter: Component }) => ({ default: Component })),
);

/** Defers the language grammars until the first code block is actually rendered. */
export function LazySyntaxHighlighter(props: SyntaxHighlighterProps) {
  return (
    <Suspense fallback={<pre style={props.customStyle}>{props.children}</pre>}>
      <SyntaxHighlighter {...props} />
    </Suspense>
  );
}
