import React, { createContext, memo, useContext, useMemo, useState } from 'react';
import ReactMarkdown, { defaultUrlTransform } from 'react-markdown';
import remarkBreaks from 'remark-breaks';
import remarkGfm from 'remark-gfm';
import remarkMath from 'remark-math';
import rehypeKatex from 'rehype-katex';
import { oneDark, oneLight } from 'react-syntax-highlighter/dist/esm/styles/prism';
import { useTranslation } from 'react-i18next';

import { MermaidDiagram } from '@/modules/code-editor';
import { IntelligentReplyDraftContext } from '@/modules/chat/context/IntelligentReplyDraftContext';
import { useMarkdownWorkspaceProjectId } from '@/modules/chat/context/MarkdownWorkspaceContext';
import { TranscriptRenderContext } from '@/modules/chat/context/TranscriptRenderContext';
import { NativeDshReply } from '@/modules/chat/transcript/NativeDshReply';
import { DshReplyView } from '@/modules/chat/transcript/DshReplyView';
import { IntelligentReplyView } from '@/modules/chat/transcript/IntelligentReplyView';
import { PaperAgentNote, PaperReviewResult, WorkspacePdfLink } from '@/modules/paper-library';
import { RemoteBrowserDialog } from '@/modules/remote-browser';
import { MarkdownImage } from '@/modules/chat/transcript/MarkdownImage';
import { WechatArticleLink } from '@/modules/chat/transcript/WechatArticleLink';
import { normalizeInlineCodeFences } from '@/modules/chat/utils/chatFormatting';
import { normalizeLatexDelimiters } from '@/modules/chat/utils/latexDelimiters';
import { copyTextToClipboard } from '@/shared/utils';
import { SERVER_BROWSER_HANDOFF_HREF } from '@/shared/constants';
import { LazySyntaxHighlighter } from '@/shared/LazySyntaxHighlighter';
import { WorkspaceFileDownloadButton } from '@/shared/ui/WorkspaceFileDownloadButton';
import { usePaletteOps } from '@/modules/command-palette';
import { buildSyntaxTheme } from '@/modules/chat/utils/syntaxHighlightTheme';
import type { PrismStyleSheet } from '@/modules/chat/utils/syntaxHighlightTheme';

type MarkdownProps = {
  children: React.ReactNode;
  className?: string;
  /** Render single newlines as hard line breaks (for user-typed messages). */
  breaks?: boolean;
  allowIntelligentUi?: boolean;
  streamIntelligentUi?: boolean;
  allowSingleDollarMath?: boolean;
};

const workspaceLinkUrl = (value: string, key: string) => {
  // Only unwrap absolute local paths without a URL authority. The normal
  // protocol filter still handles every other Markdown destination.
  const path = key === 'href' || key === 'src'
    ? value.replace(/^(?:sandbox:|file:\/\/)(?=\/(?![\/\\]))/i, '')
    : value;
  return defaultUrlTransform(path);
};

// A transcript may contain an absolute browser URL for a server-side PDF.
// Only re-route the same CloudCLI origin and let the file API enforce scope.
function sameOriginPdfPath(href: string | undefined): string | undefined {
  if (!href || !/^https?:\/\//i.test(href)) return undefined;
  try {
    const url = new URL(href);
    if (url.origin === window.location.origin && !url.username && !url.password
      && url.pathname.startsWith('/home/') && /\.pdf$/i.test(url.pathname) && !url.search) {
      return url.pathname + url.hash;
    }
  } catch {
    // Leave invalid or external links to the normal Markdown renderer.
  }
  return undefined;
}

const isExternalHref = (href?: string): boolean =>
  !!href && (/^(https?:|mailto:|tel:|data:)/i.test(href) || href.startsWith('#') || href.startsWith('//'));

const WECHAT_ARTICLE_URL = /^https:\/\/mp\.weixin\.qq\.com\/s(?:\/[\w-]{1,128})?(?:[?#].*)?$/i;

// Read the trailing `:line` / `:line:col` suffix so the editor can reveal it.
// Both this and stripLineSuffix are anchored at the end, so callers pass an
// already-trimmed reference.
const lineFromRef = (value: string): number | null => {
  const match = value.match(/(?::(\d+)(?::\d+)?|#L(\d+)(?:-L\d+)?)$/i);
  return match ? Number(match[1] ?? match[2]) : null;
};

// Strip a trailing `:line` / `:line:col` suffix (e.g. `src/foo.ts:130`).
const stripLineSuffix = (value: string): string => value.replace(/(?::\d+(?::\d+)?|#L\d+(?:-L\d+)?)$/i, '');

// A usable file path contains a separator or a filename with an extension.
const looksLikeFilePath = (value?: string): value is string => {
  if (!value) {
    return false;
  }
  const cleaned = stripLineSuffix(value.trim());
  if (!cleaned || cleaned === '#') {
    return false;
  }
  return /[\\/]/.test(cleaned) || /\.[a-z0-9]+$/i.test(cleaned);
};

// Extract plain text from link children so a reference rendered only as link
// text (e.g. `[src/foo.ts]()` with an empty href) can still be opened.
const childrenToText = (children: React.ReactNode): string => {
  if (typeof children === 'string' || typeof children === 'number') {
    return String(children);
  }
  if (Array.isArray(children)) {
    return children.map(childrenToText).join('');
  }
  if (React.isValidElement(children)) {
    return childrenToText((children.props as { children?: React.ReactNode }).children);
  }
  return '';
};

// The only delimiter `remark-math` recognizes with `singleDollarTextMath` off.
// `\(…\)` and `\[…\]` are already rewritten to `$$` by normalizeLatexDelimiters,
// so this one probe covers both notations.
const MATH_DELIMITER = /\$\$/;

const EMPTY_PLUGINS: never[] = [];

type CodeBlockProps = {
  'data-dsh-closed'?: 'yes' | 'no';
  node?: any;
  className?: string;
  children?: React.ReactNode;
  /** Set by the custom `pre` renderer: this code element is a fenced/indented block. */
  forceBlock?: boolean;
};

// `node` is destructured out so react-markdown's hast node never reaches the DOM.
const CodeBlock = ({ node: _node, className, children, forceBlock, ...props }: CodeBlockProps) => {
  const { t } = useTranslation('chat');
  const Highlighter = useContext(TranscriptRenderContext).highlighter ?? LazySyntaxHighlighter;
  const [copied, setCopied] = useState(false);
  // Fenced blocks carry a trailing newline in the tree; trim it so the
  // highlighter doesn't render an empty final line.
  const raw = (Array.isArray(children) ? children.join('') : String(children ?? '')).replace(/\n$/, '');
  // react-markdown v9+ dropped the `inline` prop: block code is whatever the
  // `pre` renderer hands us (forceBlock). Multiline is kept as a safety net.
  const shouldInline = !forceBlock && !/[\r\n]/.test(raw);

  if (shouldInline) {
    return (
      <code
        className={`whitespace-pre-wrap break-words rounded-md border border-border/70 bg-muted px-1.5 py-0.5 font-mono text-[0.875em] text-foreground ${className || ''
          }`}
        {...props}
      >
        {children}
      </code>
    );
  }

  const match = /language-(\w+)/.exec(className || '');
  const language = match ? match[1] : 'text';
  const languageLabel = language.charAt(0).toUpperCase() + language.slice(1);

  if (language === 'mermaid') {
    return <MermaidDiagram code={raw} exportable />;
  }

  return (
    <div className="group my-3 overflow-hidden rounded-xl border border-border bg-muted/50 shadow-sm dark:bg-zinc-900">
      {/* Label row shares the block's background — no divider, ChatGPT-style */}
      <div className="flex items-center justify-between px-4 pt-2">
        <span className="select-none text-xs text-muted-foreground">{languageLabel}</span>
        <button
          type="button"
          onClick={() =>
            copyTextToClipboard(raw).then((success) => {
              if (success) {
                setCopied(true);
                setTimeout(() => setCopied(false), 2000);
              }
            })
          }
          className={`rounded-md p-1 transition-opacity focus-visible:opacity-100 ${copied
            ? 'text-green-600 opacity-100 dark:text-green-500'
            : 'text-muted-foreground opacity-0 hover:text-foreground group-hover:opacity-100'
            }`}
          title={copied ? t('codeBlock.copied') : t('codeBlock.copyCode')}
          aria-label={copied ? t('codeBlock.copied') : t('codeBlock.copyCode')}
        >
          {copied ? (
            <svg className="h-4 w-4" viewBox="0 0 20 20" fill="currentColor">
              <path
                fillRule="evenodd"
                d="M16.707 5.293a1 1 0 010 1.414l-8 8a1 1 0 01-1.414 0l-4-4a1 1 0 011.414-1.414L8 12.586l7.293-7.293a1 1 0 011.414 0z"
                clipRule="evenodd"
              />
            </svg>
          ) : (
            <svg
              className="h-4 w-4"
              viewBox="0 0 24 24"
              fill="none"
              stroke="currentColor"
              strokeWidth="2"
              strokeLinecap="round"
              strokeLinejoin="round"
            >
              <rect x="9" y="9" width="13" height="13" rx="2" ry="2"></rect>
              <path d="M5 15H4a2 2 0 01-2-2V4a2 2 0 012-2h9a2 2 0 012 2v1"></path>
            </svg>
          )}
        </button>
      </div>

      <Highlighter
        language={language}
        style={syntaxTheme.style}
        customStyle={{
          margin: 0,
          borderRadius: 0,
          fontSize: '0.8125rem',
          lineHeight: 1.6,
          padding: '0.5rem 1rem 1rem',
          // The container owns the background so the label row and code read as one panel.
          background: 'transparent',
        }}
        codeTagProps={{
          style: {
            fontFamily:
              'ui-monospace, SFMono-Regular, Menlo, Monaco, Consolas, "Liberation Mono", "Courier New", monospace',
            background: 'transparent',
          },
        }}
      >
        {raw}
      </Highlighter>
    </div>
  );
};

/**
 * One style object for both themes: switching between the two Prism objects
 * re-tokenized every mounted code block, so the theme-dependent values are CSS
 * variables and the toggle is a style recalculation instead.
 */
const syntaxTheme = buildSyntaxTheme(oneLight as PrismStyleSheet, oneDark as PrismStyleSheet);

// The `:root`/`.dark` declarations backing syntaxTheme.style. Injected once
// because the values are derived from the Prism theme objects at runtime and so
// cannot live in index.css. ThemeContext toggles `.dark` on <html>, which is
// what repaints the tokens.
const SYNTAX_THEME_STYLE_ELEMENT_ID = 'cc-syntax-theme';
if (!document.getElementById(SYNTAX_THEME_STYLE_ELEMENT_ID)) {
  const styleElement = document.createElement('style');
  styleElement.id = SYNTAX_THEME_STYLE_ELEMENT_ID;
  styleElement.textContent = syntaxTheme.css;
  document.head.appendChild(styleElement);
}

const markdownComponents = {
  code: CodeBlock,
  // Workspace image paths are fetched through the authenticated files route;
  // a bare <img src> would resolve against the web origin and 404.
  img: MarkdownImage,
  // Fenced/indented code arrives as <pre><code>. Re-render the child CodeBlock
  // with `forceBlock` so it always gets the block treatment (react-markdown v9+
  // no longer passes an `inline` flag), and skip the outer <pre> so Tailwind
  // Typography doesn't wrap the highlighter in a second dark shell.
  pre: ({ children }: { children?: React.ReactNode }) => {
    const child = Array.isArray(children) ? children.find(React.isValidElement) : children;
    if (React.isValidElement(child) && child.type === CodeBlock) {
      return <CodeBlock {...(child.props as CodeBlockProps)} forceBlock />;
    }
    return <>{children}</>;
  },
  blockquote: ({ children }: { children?: React.ReactNode }) => (
    <blockquote className="my-3 border-l-2 border-primary/50 pl-4 italic text-muted-foreground">
      {children}
    </blockquote>
  ),
  hr: () => <hr className="my-4 border-t border-border" />,
  p: ({ children }: { children?: React.ReactNode }) => <div className="mb-2 last:mb-0">{children}</div>,
  ul: ({ children }: { children?: React.ReactNode }) => (
    <ul className="mb-2 list-outside list-disc space-y-1 pl-5 marker:text-current last:mb-0">{children}</ul>
  ),
  ol: ({ children }: { children?: React.ReactNode }) => (
    <ol className="mb-2 list-outside list-decimal space-y-1 pl-5 marker:text-current last:mb-0">{children}</ol>
  ),
  li: ({ children }: { children?: React.ReactNode }) => <li className="[&>div:last-child]:mb-0 [&>div]:mb-1">{children}</li>,
  table: ({ children }: { children?: React.ReactNode }) => (
    <div className="my-3 max-w-full overflow-x-auto overscroll-x-contain rounded-lg border border-border">
      {/* my-0 cancels Tailwind Typography's table margin, which would show as blank bands inside the border */}
      <table className="my-0 min-w-full border-collapse text-[13px] leading-relaxed sm:text-sm">
        {children}
      </table>
    </div>
  ),
  thead: ({ children }: { children?: React.ReactNode }) => <thead className="bg-muted/60">{children}</thead>,
  tr: ({ children }: { children?: React.ReactNode }) => (
    <tr className="[&:last-child>td]:border-b-0">{children}</tr>
  ),
  th: ({ children }: { children?: React.ReactNode }) => (
    <th className="min-w-28 border-b border-border px-2 py-1.5 text-left font-semibold text-foreground first:min-w-[4.5rem] sm:min-w-0 sm:px-3 sm:py-2 sm:first:min-w-0">{children}</th>
  ),
  td: ({ children }: { children?: React.ReactNode }) => (
    <td className="border-b border-border/60 px-2 py-1.5 align-top sm:px-3 sm:py-2">{children}</td>
  ),
};

/**
 * Used by chat's MessageComponent, ToolErrorDisplay and MarkdownContent to
 * render model-authored markdown with this module's shared prose styling,
 * code highlighting and table rules.
 */
type FenceNode = {
  type: string;
  lang?: string;
  children?: FenceNode[];
  position?: { start: { offset?: number }; end: { offset?: number } };
  data?: { hProperties?: Record<string, unknown> };
};

/** Preserve whether the source actually closed the fence; Markdown also parses truncated fences. */
function remarkDshFenceState() {
  return (root: FenceNode, file: { value: unknown }) => {
    const source = String(file.value ?? '');
    const pending = [root];
    while (pending.length) {
      const node = pending.pop()!;
      if (node.children) pending.push(...node.children);
      if (node.type !== 'code' || (node.lang !== 'dsh-ui' && node.lang !== 'paper-agent-note' && node.lang !== 'paper-review-matrix')) continue;
      const lines = source.slice(node.position?.start.offset, node.position?.end.offset).trimEnd().split(/\r?\n/);
      const opener = lines[0].match(/^(?:`{3,}|~{3,})/)?.[0];
      const closer = lines[lines.length - 1]?.match(/^\s*(?:>\s*)*(`{3,}|~{3,})\s*$/)?.[1];
      const closed = lines.length > 1 && opener && closer && opener[0] === closer[0] && closer.length >= opener.length;
      node.data = { ...node.data, hProperties: { ...node.data?.hProperties, 'data-dsh-closed': closed ? 'yes' : 'no' } };
    }
  };
}

const IntelligentMarkdownContext = createContext({ allowIntelligentUi: false, streamIntelligentUi: false });

// Stable component identity lets a live card retain its iframe on completion.
function MarkdownPre(props: { children?: React.ReactNode }) {
  const { allowIntelligentUi, streamIntelligentUi } = useContext(IntelligentMarkdownContext);
  const child = props.children;
  const projectId = useMarkdownWorkspaceProjectId();
  if (allowIntelligentUi && projectId && React.isValidElement<CodeBlockProps>(child)
    && child.props['data-dsh-closed'] === 'yes'
    && typeof child.props.children === 'string') {
    if (child.props.className === 'language-paper-agent-note') return <PaperAgentNote projectId={projectId} source={child.props.children} />;
    if (child.props.className === 'language-paper-review-matrix') return <PaperReviewResult projectId={projectId} source={child.props.children} />;
  }
  if (React.isValidElement<CodeBlockProps>(child)
    && (child.props.className === 'language-cloudcli-ui' || child.props.className === 'language-dsh-ui')
    && typeof child.props.children === 'string') {
    const source = child.props.children;
    const fallback = <pre className="overflow-x-auto"><code>{source}</code></pre>;
    if (!allowIntelligentUi) return fallback;
    if (child.props.className === 'language-dsh-ui') {
      const closed = child.props['data-dsh-closed'] !== 'no';
      const streaming = !closed && Boolean(streamIntelligentUi);
      return <NativeDshReply source={source} closed={closed} streaming={streaming}>
        {closed || streaming ? <DshReplyView source={source} fallback={fallback} streaming={streaming} /> : fallback}
      </NativeDshReply>;
    }
    return <IntelligentReplyView source={source} fallback={fallback} streaming={streamIntelligentUi} />;
  }
  return markdownComponents.pre(props);
}

function MarkdownBodyRenderer({ children, breaks = false, allowIntelligentUi = false, streamIntelligentUi = false, allowSingleDollarMath = false }: Omit<MarkdownProps, 'className'>) {
  const content = useMemo(
    // The LaTeX pass runs second because it reads the code spans the fence pass
    // normalizes, and must leave the LaTeX inside them literal.
    () => normalizeLatexDelimiters(normalizeInlineCodeFences(String(children ?? '')), allowSingleDollarMath),
    [children, allowSingleDollarMath],
  );
  // Math support costs a remark tree pass plus a full KaTeX walk on every
  // render, and almost no assistant message contains math. Only wire the two
  // plugins up when the text has a delimiter they could act on.
  const hasMath = useMemo(() => MATH_DELIMITER.test(content), [content]);
  const remarkPlugins = useMemo(
    () => {
      const plugins: unknown[] = [remarkGfm];
      if (allowIntelligentUi) plugins.push(remarkDshFenceState);
      if (hasMath) {
        plugins.push([remarkMath, { singleDollarTextMath: false }]);
      }
      if (breaks) {
        plugins.push(remarkBreaks);
      }
      return plugins as any;
    },
    [breaks, hasMath, allowIntelligentUi],
  );
  const rehypePlugins = useMemo(() => (hasMath ? [rehypeKatex] : EMPTY_PLUGINS), [hasMath]);
  const appendDraft = useContext(IntelligentReplyDraftContext);
  const { openFileInEditor, openDirectory } = usePaletteOps();
  const projectId = useMarkdownWorkspaceProjectId();

  const components = useMemo(
    () => ({
      ...markdownComponents,
      pre: MarkdownPre,
      a: ({ href: originalHref, children: linkChildren }: { href?: string; children?: React.ReactNode }) => {
        const href = sameOriginPdfPath(originalHref) ?? originalHref;
        if (allowIntelligentUi && href === SERVER_BROWSER_HANDOFF_HREF) {
          return <RemoteBrowserDialog trigger={
            <a href={href} className="text-blue-600 underline dark:text-blue-400"
              onClick={(event) => event.preventDefault()}>
              {linkChildren}
            </a>
          } />;
        }
        if (href && WECHAT_ARTICLE_URL.test(href)) {
          return <WechatArticleLink key={href} url={href}>{linkChildren}</WechatArticleLink>;
        }
        // Prefer the href when it is a real path; otherwise fall back to the
        // link text, since models often emit `[src/foo.ts]()` with an empty href.
        const pdfReference = href && !isExternalHref(href)
          ? href.match(/^([^#]+\.pdf)(?:#(.*))?$/i)
          : null;
        if (projectId && href && pdfReference?.[2]) {
          let path = pdfReference[1];
          try { path = decodeURIComponent(path); } catch { /* Preserve a literal escape. */ }
          return <>
            <WorkspacePdfLink href={href} projectId={projectId} path={path}
              fragment={pdfReference[2]} appendDraft={appendDraft ?? undefined}>{linkChildren}</WorkspacePdfLink>{' '}
            <WorkspaceFileDownloadButton key={path} projectId={projectId} filePath={path} />
          </>;
        }
        const linkText = childrenToText(linkChildren);
        const fileRef = looksLikeFilePath(href) ? href : looksLikeFilePath(linkText) ? linkText : undefined;

        if (fileRef && !isExternalHref(href)) {
          // Preview and download share the same path. The link-text fallback
          // may contain a literal percent escape in the filename.
          const reference = fileRef.trim();
          let filePath = stripLineSuffix(reference);
          if (fileRef === href) {
            try {
              filePath = decodeURIComponent(filePath);
            } catch {
              // Malformed escapes may be literal filename characters.
            }
          }
          const isDirectory = filePath.endsWith('/');
          const link = (
            <a
              href={href || fileRef}
              className="cursor-pointer text-blue-600 hover:underline dark:text-blue-400"
              onClick={(event) => {
                event.preventDefault();
                if (isDirectory) {
                  openDirectory(filePath);
                  return;
                }
                openFileInEditor(filePath, lineFromRef(reference));
              }}
            >
              {linkChildren}
            </a>
          );
          if (!projectId || isDirectory) return link;
          return (
            <>
              {link}{' '}
              <WorkspaceFileDownloadButton key={filePath} projectId={projectId} filePath={filePath} />
            </>
          );
        }

        return (
          <a
            href={href}
            className="text-blue-600 hover:underline dark:text-blue-400"
            target="_blank"
            rel="noopener noreferrer"
          >
            {linkChildren}
          </a>
        );
      },
    }),
    [allowIntelligentUi, appendDraft, openFileInEditor, openDirectory, projectId],
  );

  return (
    <IntelligentMarkdownContext.Provider value={{ allowIntelligentUi, streamIntelligentUi }}>
      <ReactMarkdown urlTransform={workspaceLinkUrl} remarkPlugins={remarkPlugins} rehypePlugins={rehypePlugins} components={components as any}>
        {content}
      </ReactMarkdown>
    </IntelligentMarkdownContext.Provider>
  );
}

/**
 * Markdown blocks without the prose wrapper. Used by StreamingMarkdown so a
 * streamed reply's settled and pending halves render as siblings inside ONE
 * prose container — Tailwind Typography's `> :first-child`/`> :last-child`
 * margin rules are per-container, so two containers would zero the gap at the
 * seam and make it pop back when the boundary moves.
 *
 * Memoized so a re-render does not re-run remark, rehype, KaTeX and Prism over
 * text that has not changed.
 */
export const MarkdownBody = memo(MarkdownBodyRenderer);

/** Markdown in its own prose container. The form every non-streaming caller uses. */
export const Markdown = memo(function Markdown({ children, className, breaks }: Omit<MarkdownProps, 'allowIntelligentUi' | 'streamIntelligentUi'>) {
  return (
    <div className={className}>
      <MarkdownBody breaks={breaks}>{children}</MarkdownBody>
    </div>
  );
});
