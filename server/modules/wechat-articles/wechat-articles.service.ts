import { execFile } from 'node:child_process';
import { promisify } from 'node:util';

import { parse } from 'parse5';
import type { DefaultTreeAdapterTypes } from 'parse5';

type HtmlNode = DefaultTreeAdapterTypes.ChildNode | DefaultTreeAdapterTypes.Document;
type Element = DefaultTreeAdapterTypes.Element;

const WECHAT_HOST = 'mp.weixin.qq.com';
const IMAGE_HOSTS = new Set(['mmbiz.qpic.cn', 'mmbiz.qlogo.cn']);
const ARTICLE_TAGS = new Set([
  'a', 'b', 'blockquote', 'caption', 'code', 'dd', 'del', 'div', 'dl', 'dt', 'em',
  'figcaption', 'figure', 'h1', 'h2', 'h3', 'h4', 'h5', 'h6', 'i', 'li', 'ol',
  'p', 'pre', 'section', 'small', 'span', 'strong', 'sub', 'sup', 'table', 'tbody',
  'td', 'th', 'thead', 'tr', 'u', 'ul',
]);
const DISCARD_TAGS = new Set([
  'audio', 'button', 'embed', 'form', 'iframe', 'math', 'noscript', 'object', 'script',
  'style', 'svg', 'template', 'video',
]);
const MAX_PAGE_BYTES = 12 * 1024 * 1024;
const MAX_CONTENT_BYTES = 512 * 1024;
const ARTICLE_USER_AGENT = 'Mozilla/5.0 (X11; Linux aarch64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/146.0.0.0 Safari/537.36';
const runFile = promisify(execFile);

/** Used by the preview route to validate and strip tracking from public article URLs. */
export function normalizeWechatArticleUrl(input: unknown): URL | undefined {
  if (typeof input !== 'string' || input.length > 2048 || !URL.canParse(input)) return;
  const url = new URL(input);
  if (url.origin !== `https://${WECHAT_HOST}` || url.username || url.password) return;
  if (/^\/s\/[\w-]{1,128}$/.test(url.pathname)) {
    return new URL(url.pathname, url.origin);
  }
  if (url.pathname !== '/s') return;

  const article = new URL('/s', url.origin);
  const fields = { __biz: /^[\w+/=-]{1,128}$/, mid: /^\d{1,20}$/, idx: /^\d{1,4}$/, sn: /^[a-f\d]{1,64}$/i };
  for (const [name, pattern] of Object.entries(fields)) {
    const values = url.searchParams.getAll(name);
    if (values.length !== 1 || !pattern.test(values[0])) return;
    article.searchParams.set(name, values[0]);
  }
  return article;
}

function children(node: HtmlNode): DefaultTreeAdapterTypes.ChildNode[] {
  return 'childNodes' in node ? node.childNodes : [];
}

function attr(node: Element, name: string): string | undefined {
  return node.attrs.find((entry) => entry.name === name)?.value;
}

function findById(node: HtmlNode, id: string): Element | undefined {
  if ('tagName' in node && attr(node, 'id') === id) return node;
  for (const child of children(node)) {
    const match = findById(child, id);
    if (match) return match;
  }
}

function textContent(node: HtmlNode): string {
  return 'value' in node ? node.value : children(node).map(textContent).join('');
}

function escapeHtml(value: string): string {
  return value.replaceAll('&', '&amp;').replaceAll('<', '&lt;')
    .replaceAll('>', '&gt;').replaceAll('"', '&quot;');
}

function safeLink(raw: string | undefined, base: URL): URL | undefined {
  if (!raw || raw.startsWith('#') || !URL.canParse(raw, base.href)) return;
  const url = new URL(raw, base.href);
  if (url.protocol === 'https:' && !url.username && !url.password) return url;
}

function renderSafeNodes(node: HtmlNode, base: URL): string {
  if ('value' in node) return escapeHtml(node.value);
  if (!('tagName' in node)) return '';
  if (DISCARD_TAGS.has(node.tagName) || attr(node, 'hidden') !== undefined) return '';
  if (node.tagName === 'br' || node.tagName === 'hr') return `<${node.tagName}>`;
  if (node.tagName === 'img') {
    const image = safeLink(attr(node, 'data-src') || attr(node, 'src'), base);
    if (!image || image.port || !IMAGE_HOSTS.has(image.hostname)) return '';
    const alt = escapeHtml(attr(node, 'alt') || '');
    const width = Math.round(Number(attr(node, 'data-w') || attr(node, 'width')));
    const height = Math.round(Number(attr(node, 'data-ratio')) * width || Number(attr(node, 'height')));
    // Reserve the original image space while its lazy CDN request completes.
    const size = width > 0 && width <= 10_000 && height > 0 && height <= 20_000
      ? ` width="${width}" height="${height}"`
      : '';
    return `<img src="${escapeHtml(image.href)}" alt="${alt}"${size} loading="lazy" decoding="async" referrerpolicy="no-referrer">`;
  }

  const content = children(node).map((child) => renderSafeNodes(child, base)).join('');
  if (!ARTICLE_TAGS.has(node.tagName)) return content;
  if (node.tagName === 'a') {
    const link = safeLink(attr(node, 'href'), base);
    return link
      ? `<a href="${escapeHtml(link.href)}" target="_blank" rel="noopener noreferrer">${content}</a>`
      : content;
  }
  return `<${node.tagName}>${content}</${node.tagName}>`;
}

async function downloadArticle(url: URL): Promise<string> {
  const proxy = process.env.CLOUDCLI_WECHAT_ARTICLE_PROXY;
  const env = proxy ? { ...process.env, https_proxy: proxy, HTTPS_PROXY: proxy } : process.env;
  // The destination has been reduced to a public WeChat article URL. Curl
  // does not follow redirects or load a user curlrc, cookies, or credentials.
  const { stdout } = await runFile('curl', [
    '--disable', '--fail', '--silent', '--show-error', '--proto', '=https',
    '--connect-timeout', '6', '--max-time', '15', '--max-filesize', String(MAX_PAGE_BYTES),
    '--user-agent', ARTICLE_USER_AGENT, '--noproxy', proxy ? '' : '*', '--', url.href,
  ], { encoding: 'utf8', env, maxBuffer: MAX_PAGE_BYTES, timeout: 17_000 });
  return stdout;
}

/** Loads the public article's original text and illustrations for the chat reader. */
export async function loadWechatArticle(
  url: URL,
  download: (canonicalUrl: URL) => Promise<string> = downloadArticle,
) {
  const canonicalUrl = normalizeWechatArticleUrl(url.href);
  if (!canonicalUrl) throw new Error('Invalid WeChat article URL.');
  const document = parse(await download(canonicalUrl), { scriptingEnabled: false });
  const heading = findById(document, 'activity-name');
  const body = findById(document, 'js_content');
  const title = heading ? textContent(heading).trim() : '';
  if (!title || !body) throw new Error('WeChat did not return an article.');

  const html = children(body).map((child) => renderSafeNodes(child, canonicalUrl)).join('');
  if (!html.trim() || Buffer.byteLength(html, 'utf8') > MAX_CONTENT_BYTES) {
    throw new Error('The article content is empty or exceeds the preview limit.');
  }
  const account = findById(document, 'js_name');
  return { title, author: account ? textContent(account).trim() : '', html };
}
