import { useEffect, useState } from 'react';
import { useTranslation } from 'react-i18next';

import { api } from '@/shared/api';

const ASSET_ORIGIN = 'https://workspace.invalid';
const MAX_ASSET_BYTES = 2_000_000;
const MAX_ASSETS = 40;
const FRAME_SANDBOX = 'allow-scripts allow-forms';
const PREVIEW_POLICY = [
  "default-src 'none'",
  "script-src 'unsafe-inline' data:",
  "style-src 'unsafe-inline' data:",
  'img-src data:',
  "base-uri 'none'",
  "form-action 'none'",
].join('; ');

type Preview = { html: string; missing: number };

function assetPath(reference: string, filePath: string): string | null {
  const ref = reference.trim();
  if (!ref || /^(?:[a-z][\w+.-]*:|[/\\]{2}|#)/i.test(ref)) return null;
  const encodedPath = filePath.replace(/\\/g, '/').split('/').map(encodeURIComponent).join('/');
  const url = new URL(ref, ASSET_ORIGIN + '/' + encodedPath.replace(/^\//, ''));
  if (url.origin !== ASSET_ORIGIN) return null;
  const path = decodeURIComponent(url.pathname);
  return /^\/[A-Za-z]:\//.test(path) ? path.slice(1) : path;
}

async function preparePreview(content: string, projectId: string | undefined, filePath: string, signal: AbortSignal): Promise<Preview> {
  const { parse, parseFragment, serialize } = await import('parse5');
  const document = parse(content);
  const html = document.childNodes.find((node) => node.nodeName === 'html');
  if (!html || !('childNodes' in html)) throw new Error('Missing HTML element');
  const head = html.childNodes.find((node) => node.nodeName === 'head');
  if (!head || !('childNodes' in head)) throw new Error('Missing HTML head');

  // Install the policy before any content supplied by the workspace file.
  const metadata = parseFragment(`<meta http-equiv="Content-Security-Policy" content="${PREVIEW_POLICY}"><meta name="referrer" content="no-referrer">`);
  head.childNodes.unshift(...metadata.childNodes);

  const pending: Promise<void>[] = [];
  let missing = 0;
  const visit = (parent: typeof document.childNodes) => {
    for (const node of parent) {
      if ('childNodes' in node) visit(node.childNodes);
      if (!('attrs' in node)) continue;
      const attr = (name: string) => node.attrs.find((attribute) => attribute.name === name);
      const script = node.tagName === 'script';
      const stylesheet = node.tagName === 'link' && attr('rel')?.value.toLowerCase() === 'stylesheet';
      const image = node.tagName === 'img';
      if (!script && !stylesheet && !image) continue;
      const source = attr(stylesheet ? 'href' : 'src');
      if (!source || source.value.startsWith('data:')) continue;

      const reference = source.value;
      // Disable the original URL while replacing it with authorized bytes.
      source.value = 'data:,';
      if (node.tagName === 'img') node.attrs = node.attrs.filter(({ name }) => name !== 'srcset');
      if (!projectId || pending.length >= MAX_ASSETS) {
        missing++;
        continue;
      }

      pending.push((async () => {
        try {
          const path = assetPath(reference, filePath);
          if (!path) throw new Error('External asset');
          const response = await api.readFileBlob(projectId, path, { signal });
          if (!response.ok || Number(response.headers.get('content-length')) > MAX_ASSET_BYTES) {
            throw new Error('Asset unavailable');
          }
          const blob = await response.blob();
          if (blob.size > MAX_ASSET_BYTES) throw new Error('Asset too large');
          if (image) {
            if (!blob.type.startsWith('image/')) throw new Error('Unsupported image type');
            source.value = await new Promise<string>((resolve, reject) => {
              const reader = new FileReader();
              reader.onload = () => resolve(String(reader.result));
              reader.onerror = () => reject(reader.error);
              reader.readAsDataURL(blob);
            });
          } else {
            const mime = script ? 'text/javascript' : 'text/css';
            source.value = `data:${mime};charset=utf-8,${encodeURIComponent(await blob.text())}`;
          }
        } catch {
          missing++;
        }
      })());
    }
  };

  visit(document.childNodes);
  await Promise.all(pending);
  return { html: serialize(document), missing };
}

/** Used by the code editor to render HTML and its local assets in an isolated frame. */
export default function CodeEditorHtmlPreview({ title, content, projectId, filePath }: {
  title: string;
  content: string;
  projectId?: string;
  filePath: string;
}) {
  const { t } = useTranslation('codeEditor');
  // Retains the prepared frame for the current source version, or records a preparation failure.
  const [result, setResult] = useState<{ source: string; preview: Preview | null }>();
  const current = result?.source === content ? result : undefined;

  useEffect(() => {
    const controller = new AbortController();
    const finish = (preview: Preview | null) => {
      if (!controller.signal.aborted) setResult({ source: content, preview });
    };
    void preparePreview(content, projectId, filePath, controller.signal).then(finish, () => finish(null));
    return () => controller.abort();
  }, [content, projectId, filePath]);

  if (!current?.preview) {
    return (
      <div role="status" className="grid flex-1 place-items-center p-4 text-sm text-muted-foreground">
        {current ? t('filePreview.error', 'Unable to display this file.') : t('filePreview.loading', 'Loading preview…')}
      </div>
    );
  }

  const { html, missing } = current.preview;
  const openInNewTab = () => {
    const tab = window.open('', '_blank');
    if (!tab) return;
    tab.opener = null;
    tab.document.title = title;
    const frame = tab.document.createElement('iframe');
    frame.title = title;
    frame.setAttribute('sandbox', FRAME_SANDBOX);
    frame.style.cssText = 'position:fixed;inset:0;width:100%;height:100%;border:0;background:white';
    frame.srcdoc = html;
    tab.document.body.appendChild(frame);
  };

  return (
    <>
      <div className="flex items-center justify-end gap-3 border-b border-border px-3 py-1.5 text-xs text-muted-foreground">
        {missing > 0 && <span role="status" className="mr-auto">{t('filePreview.htmlAssetsUnavailable', 'Some page assets could not be loaded.')}</span>}
        <button type="button" className="hover:underline" onClick={openInNewTab}>
          {t('filePreview.openInNewTab', 'Open in new tab')}
        </button>
      </div>
      <iframe title={title} sandbox={FRAME_SANDBOX} srcDoc={html} className="min-h-0 w-full flex-1 border-0 bg-white" />
    </>
  );
}
