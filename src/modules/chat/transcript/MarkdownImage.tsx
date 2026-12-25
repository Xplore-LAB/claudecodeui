import { useEffect, useState } from 'react';
import { useTranslation } from 'react-i18next';
import { ImageOff } from 'lucide-react';

import { api } from '@/shared/api';
import { useMarkdownWorkspaceProjectId } from '@/modules/chat/context/MarkdownWorkspaceContext';
import { ImageLightbox } from '@/modules/chat/transcript/ChatMessageImages';

type MarkdownImageProps = {
  node?: unknown;
  src?: string;
  alt?: string;
  title?: string;
};

// Sources the browser can load on its own. Anything else is a workspace file
// reference and has to go through the authenticated project files route.
const isBrowserLoadableSrc = (src: string): boolean => /^(https?:|data:|blob:)/i.test(src);

// Turn the markdown src into the path the file-tree route expects. Relative
// paths are resolved against the project root server-side; absolute paths are
// accepted as long as they stay inside it.
const toWorkspacePath = (src: string): string => {
  let workspacePath = src.trim();
  if (workspacePath.startsWith('./')) {
    workspacePath = workspacePath.slice(2);
  }
  try {
    workspacePath = decodeURIComponent(workspacePath);
  } catch {
    // Keep the raw value when it is not valid percent-encoding.
  }
  return workspacePath;
};

type ImageFailure = 'imageAccessDenied' | 'imageNotFound' | 'imageLoadFailed' | 'imageNeedsProject';
type LoadedImage = { key: string; url: string | null; failure: ImageFailure | null };

/**
 * Resolves a markdown image src to something an <img> can display. Web, data
 * and blob URLs pass through untouched; workspace paths are fetched as blobs
 * (a bare <img src> cannot carry the auth header) and exposed as object URLs.
 */
function useMarkdownImageSrc(src: string, projectId: string | null, attempt: number): {
  src: string | null;
  failure: ImageFailure | null;
} {
  const passthrough = isBrowserLoadableSrc(src);
  // Keyed by what was requested so a src change reads as "loading" until the
  // new fetch settles, without resetting state synchronously in the effect.
  const key = `${attempt}:${projectId ?? ''}:${src}`;
  // Only display the result of the current project, source and load attempt.
  const [loaded, setLoaded] = useState<LoadedImage | null>(null);

  useEffect(() => {
    if (!src || passthrough || !projectId) {
      return;
    }

    let objectUrl: string | null = null;
    const controller = new AbortController();

    const load = async () => {
      try {
        const response = await api.readFileBlob(projectId, toWorkspacePath(src), { signal: controller.signal });
        if (controller.signal.aborted) return;
        if (!response.ok) {
          const failure = response.status === 403 ? 'imageAccessDenied'
            : response.status === 404 ? 'imageNotFound' : 'imageLoadFailed';
          setLoaded({ key, url: null, failure });
          return;
        }
        const blob = await response.blob();
        if (controller.signal.aborted) return;
        objectUrl = URL.createObjectURL(blob);
        setLoaded({ key, url: objectUrl, failure: null });
      } catch {
        if (!controller.signal.aborted) setLoaded({ key, url: null, failure: 'imageLoadFailed' });
      }
    };

    void load();

    return () => {
      controller.abort();
      if (objectUrl) {
        URL.revokeObjectURL(objectUrl);
      }
    };
  }, [key, passthrough, projectId, src]);

  if (passthrough) {
    return { src, failure: null };
  }
  if (!projectId) {
    return { src: null, failure: 'imageNeedsProject' };
  }
  const current = loaded && loaded.key === key ? loaded : null;
  return { src: current?.url ?? null, failure: current?.failure ?? null };
}

/**
 * `img` renderer for chat markdown. Shows images the model references by
 * workspace path (screenshots it took, files it generated) inline, with the
 * same click-to-expand lightbox as user attachments. Used by the shared
 * Markdown component overrides.
 */
export function MarkdownImage({ node: _node, src, alt, title }: MarkdownImageProps) {
  const { t } = useTranslation();
  const projectId = useMarkdownWorkspaceProjectId();
  const source = src ?? '';
  // A manual retry re-reads a failed export without reloading the conversation.
  const [attempt, setAttempt] = useState(0);
  const { src: resolved, failure } = useMarkdownImageSrc(source, projectId, attempt);
  // Keep the full-size viewer open until the user dismisses it.
  const [expanded, setExpanded] = useState(false);

  if (!source) {
    return null;
  }

  const label = alt || title || source;

  if (failure) {
    return (
      <span
        className="my-1 inline-flex max-w-full flex-wrap items-center gap-x-2 gap-y-1 rounded-md border border-border/60 bg-muted px-2 py-1 text-xs text-muted-foreground"
        title={source}
      >
        <ImageOff className="h-3.5 w-3.5 shrink-0" aria-hidden="true" />
        <span className="max-w-full truncate font-medium">{label}</span>
        <span>{t(`chat:misc.${failure}`)}</span>
        {projectId && (
          <button type="button" className="py-1 font-medium text-primary underline"
            onClick={() => setAttempt(value => value + 1)}>
            {t('chat:misc.retryImage')}
          </button>
        )}
      </span>
    );
  }

  if (!resolved) {
    return <span className="my-2 block h-40 max-w-md animate-pulse rounded-xl border border-border/50 bg-muted" />;
  }

  return (
    <>
      <button
        type="button"
        onClick={() => setExpanded(true)}
        aria-label={t('chat:misc.expandImage', { name: label })}
        className="my-2 block max-w-full overflow-hidden rounded-xl border border-border/50 bg-muted/30 shadow-sm focus:outline-none focus:ring-2 focus:ring-primary/60"
      >
        <img
          src={resolved}
          alt={alt ?? ''}
          title={title}
          loading="lazy"
          className="block max-h-96 max-w-full cursor-zoom-in object-contain"
        />
      </button>
      {expanded && <ImageLightbox src={resolved} alt={label} onClose={() => setExpanded(false)} />}
    </>
  );
}
