import { useMemo } from 'react';
import type { Components } from 'react-markdown';
import ReactMarkdown, { defaultUrlTransform } from 'react-markdown';
import rehypeKatex from 'rehype-katex';
import remarkGfm from 'remark-gfm';
import remarkMath from 'remark-math';

import { usePaletteOps } from '@/modules/command-palette';
import MarkdownCodeBlock from '@/modules/code-editor/markdown/MarkdownCodeBlock';

type MarkdownPreviewProps = {
  content: string;
  documentPath?: string;
};

const LINE_SUFFIX = /:(\d+)(?::\d+)?$/;
const BARE_FILE_LINE = /^[^/\\:?#]+\.[a-z0-9]+:\d+(?::\d+)?$/i;
const WINDOWS_ABSOLUTE_PATH = /^[a-z]:[/\\]/i;

function resolveFileLink(href: string, documentPath: string) {
  const pathWithLine = href.split(/[?#]/, 1)[0];
  const hasScheme = /^[a-z][a-z0-9+.-]*:/i.test(pathWithLine);
  if (!pathWithLine || pathWithLine.startsWith('//')
    || (hasScheme && !BARE_FILE_LINE.test(pathWithLine) && !WINDOWS_ABSOLUTE_PATH.test(pathWithLine))) {
    return null;
  }

  const line = pathWithLine.match(LINE_SUFFIX);
  let path = pathWithLine.replace(LINE_SUFFIX, '');
  try {
    path = decodeURIComponent(path);
  } catch {
    // A malformed escape can be part of a literal filename.
  }
  path = path.replace(/\\/g, '/');
  const directory = documentPath.replace(/\\/g, '/').replace(/[^/]*$/, '');
  const combined = path.startsWith('/') || WINDOWS_ABSOLUTE_PATH.test(path) ? path : directory + path;
  const root = combined.match(/^(?:[a-z]:\/|\/)/i)?.[0] ?? '';
  const segments: string[] = [];
  // Resolve dot segments before the file tree or editor tries to match the path.
  for (const segment of combined.slice(root.length).split('/')) {
    if (segment === '..' && segments.length && segments.at(-1) !== '..') {
      segments.pop();
    } else if (segment && segment !== '.' && (segment !== '..' || !root)) {
      segments.push(segment);
    }
  }
  return {
    path: root + segments.join('/'),
    line: line ? Number(line[1]) : null,
    isDirectory: path.endsWith('/') || /(?:^|\/)\.\.?$/.test(path),
  };
}

const markdownPreviewComponents: Components = {
  code: MarkdownCodeBlock,
  // MarkdownCodeBlock renders its own highlighted <pre>; passthrough prevents a
  // second Typography-styled <pre> shell from framing it.
  pre: ({ children }) => <>{children}</>,
  blockquote: ({ children }) => (
    <blockquote className="my-2 border-l-4 border-gray-300 pl-4 italic text-gray-600 dark:border-gray-600 dark:text-gray-400">
      {children}
    </blockquote>
  ),
  table: ({ children }) => (
    <div className="my-2 overflow-x-auto">
      <table className="min-w-full border-collapse border border-gray-200 dark:border-gray-700">{children}</table>
    </div>
  ),
  thead: ({ children }) => <thead className="bg-gray-50 dark:bg-gray-800">{children}</thead>,
  th: ({ children }) => (
    <th className="border border-gray-200 px-3 py-2 text-left text-sm font-semibold dark:border-gray-700">{children}</th>
  ),
  td: ({ children }) => (
    <td className="border border-gray-200 px-3 py-2 align-top text-sm dark:border-gray-700">{children}</td>
  ),
};

/** Used by the prd-editor module, and by CodeEditorSurface inside code-editor, to render markdown source as formatted preview output. */
export default function MarkdownPreview({ content, documentPath }: MarkdownPreviewProps) {
  const remarkPlugins = useMemo(() => [remarkGfm, [remarkMath, { singleDollarTextMath: false }]] as any, []);
  const rehypePlugins = useMemo(() => [rehypeKatex], []);
  const { openFileInEditor, openDirectory } = usePaletteOps();
  const components = useMemo<Components>(() => ({
    ...markdownPreviewComponents,
    a: ({ href, title, children }) => {
      const file = href && documentPath ? resolveFileLink(href, documentPath) : null;
      const opensInNewTab = href && !href.startsWith('#') && !file;
      return (
        <a
          href={href}
          title={title}
          className="text-blue-600 hover:underline dark:text-blue-400"
          target={opensInNewTab ? '_blank' : undefined}
          rel={opensInNewTab ? 'noopener noreferrer' : undefined}
          onClick={file ? (event) => {
            event.preventDefault();
            if (file.isDirectory) {
              openDirectory(file.path);
            } else {
              openFileInEditor(file.path, file.line);
            }
          } : undefined}
        >
          {children}
        </a>
      );
    },
  }), [documentPath, openDirectory, openFileInEditor]);

  return (
    <ReactMarkdown
      remarkPlugins={remarkPlugins}
      rehypePlugins={rehypePlugins}
      components={components}
      urlTransform={(url, key) => {
        // Paths such as guide.md:12 and C:/docs/guide.md contain a colon,
        // which the default URL transform treats as a custom protocol.
        if (key === 'href' && documentPath && (BARE_FILE_LINE.test(url) || WINDOWS_ABSOLUTE_PATH.test(url))) {
          return url;
        }
        return defaultUrlTransform(url);
      }}
    >
      {content}
    </ReactMarkdown>
  );
}
