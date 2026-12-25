/** Finds a unique quote using the rendered PDF text layer and returns its screen rectangles. */
export function findPdfQuote(layer: Element, quote: string): DOMRect[] {
  let text = '';
  const positions: { node: Text; offset: number }[] = [];
  for (const span of layer.querySelectorAll('span[role="presentation"]')) {
    const walker = document.createTreeWalker(span, NodeFilter.SHOW_TEXT);
    let node: Node | null;
    if (text && !text.endsWith(' ')) {
      text += ' ';
      const last = positions[positions.length - 1];
      positions.push({ node: last.node, offset: last.offset });
    }
    while ((node = walker.nextNode())) {
      const value = (node as Text).data;
      for (let offset = 0; offset < value.length; offset++) {
        const char = /\s/.test(value[offset]) ? ' ' : value[offset];
        if (char === ' ' && (!text || text.endsWith(' '))) continue;
        text += char;
        positions.push({ node: node as Text, offset });
      }
    }
  }

  const normalized = quote.trim().replace(/\s+/g, ' ');
  if (!normalized) return [];
  const matches: number[] = [];
  for (let start = text.indexOf(normalized); start >= 0; start = text.indexOf(normalized, start + 1)) {
    const first = text[start - 1] ?? '';
    const last = text[start + normalized.length] ?? '';
    if (/[a-z0-9]/i.test(normalized[0]) && /[a-z0-9]/i.test(first)) continue;
    if (/[a-z0-9]/i.test(normalized.at(-1) ?? '') && /[a-z0-9]/i.test(last)) continue;
    matches.push(start);
    if (matches.length > 1) return [];
  }
  if (matches.length !== 1) return [];
  const start = positions[matches[0]];
  const end = positions[matches[0] + normalized.length - 1];
  const range = document.createRange();
  range.setStart(start.node, start.offset);
  range.setEnd(end.node, end.offset + 1);
  return Array.from(range.getClientRects()).filter(({ width, height }) => width > 0 && height > 0);
}
