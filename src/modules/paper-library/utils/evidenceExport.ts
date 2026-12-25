import { saveWorkspaceFileOnAndroid, uploadWorkspaceExport } from '@/shared/api';
import { downloadGeneratedFile } from '@/shared/utils';
import type { PaperEvidenceNote } from '@/shared/types';

/** Builds an app- and Markdown-compatible source link from a stored note. */
export function evidenceHref(note: Pick<PaperEvidenceNote, 'page' | 'quote' | 'region' | 'source'>): string | undefined {
  if (!note.source) return undefined;
  const locator = new URLSearchParams({ page: String(note.page) });
  if (note.quote) locator.set('quote', note.quote.slice(0, 1000));
  if (note.region) locator.set('rect', note.region);
  return note.source.path.split('/').map(encodeURIComponent).join('/') + '#' + locator;
}

/** Delivers PDF and Markdown exports via the appropriate workspace or browser save path. */
export async function deliverPaperExport(blob: Blob, filename: string, projectId?: string) {
  if (!projectId || !/CloudCLIAndroid\//.test(navigator.userAgent)) {
    downloadGeneratedFile(blob, filename);
    return;
  }
  const unique = crypto.getRandomValues(new Uint32Array(2)).join('-');
  const stem = filename.replace(/[\\/\u0000-\u001f]/g, '_');
  const normalized = stem.replace(/(\.[a-z]+)$/i, `-${unique}$1`);
  const path = await uploadWorkspaceExport(projectId, new File([blob], normalized, { type: blob.type }));
  if (saveWorkspaceFileOnAndroid(projectId, path) !== 'started') throw new Error('Android save picker unavailable');
}
