import { useEffect, useState } from 'react';
import { useTranslation } from 'react-i18next';

import { api } from '@/shared/api';
import type { CodeEditorFile } from '@/shared/types';

const MAX_FILE_BYTES = 10_000_000;

type WordPreviewState =
  | { status: 'loading' | 'error' | 'tooLarge' }
  | { status: 'ready'; html: string };

/** Used by the code editor preview pane to display the contents of a Word document. */
export default function CodeEditorWordPreview({ projectId, file }: {
  projectId?: string;
  file: CodeEditorFile;
}) {
  const { t } = useTranslation('codeEditor');
  // Tracks the converted document or the status for the active file.
  const [preview, setPreview] = useState<WordPreviewState>({ status: 'loading' });

  useEffect(() => {
    const controller = new AbortController();
    const update = (state: WordPreviewState) => {
      if (!controller.signal.aborted) setPreview(state);
    };

    const loadDocument = async () => {
      try {
        if (!projectId) throw new Error('Missing project identifier');
        const response = await api.readFileBlob(projectId, file.path, { signal: controller.signal });
        if (!response.ok) throw new Error('Word document request failed');
        if (Number(response.headers.get('x-cloudcli-file-size') ?? response.headers.get('content-length')) > MAX_FILE_BYTES) {
          update({ status: 'tooLarge' });
          controller.abort();
          return;
        }

        const arrayBuffer = await response.arrayBuffer();
        if (arrayBuffer.byteLength > MAX_FILE_BYTES) {
          update({ status: 'tooLarge' });
          return;
        }
        const [{ convertToHtml }, { default: DOMPurify }] = await Promise.all([
          import('mammoth'),
          import('dompurify'),
        ]);
        if (controller.signal.aborted) return;

        const { value } = await convertToHtml({ arrayBuffer }, { externalFileAccess: false });
        const html = DOMPurify.sanitize(value, {
          USE_PROFILES: { html: true },
          FORBID_TAGS: ['style'],
          FORBID_ATTR: ['href', 'srcset', 'style'],
        });
        update({ status: 'ready', html });
      } catch {
        update({ status: 'error' });
      }
    };

    void loadDocument();
    return () => controller.abort();
  }, [projectId, file.path]);

  if (preview.status !== 'ready') {
    const message = {
      loading: t('filePreview.loading', 'Loading preview...'),
      error: t('filePreview.error', 'Unable to display this file.'),
      tooLarge: t('word.tooLarge', 'This document exceeds the 10 MB preview limit.'),
    }[preview.status];
    return <div role="status" className="grid flex-1 place-items-center p-4 text-center text-sm text-muted-foreground">{message}</div>;
  }

  return (
    <iframe
      title={file.name}
      sandbox=""
      className="min-h-0 w-full flex-1 border-0"
      srcDoc={`<!doctype html>
<meta charset="utf-8">
<meta http-equiv="Content-Security-Policy" content="default-src 'none'; style-src 'unsafe-inline'; img-src data:; base-uri 'none'; form-action 'none'">
<meta name="viewport" content="width=device-width, initial-scale=1">
<style>
  :root { color-scheme: light dark; font: 16px/1.65 system-ui, sans-serif; }
  article { max-width: 52rem; margin: auto; padding: 1rem; overflow-wrap: anywhere; }
  p { margin: 0 0 .7em; }
  img { max-width: 100%; height: auto; }
  table { border-collapse: collapse; }
  td, th { border: 1px solid GrayText; padding: .3em .55em; }
</style>
<article>${preview.html}</article>`}
    />
  );
}
