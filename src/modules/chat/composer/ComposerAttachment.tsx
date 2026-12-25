import { useEffect, useState } from 'react';
import { FileIcon, PencilIcon, XIcon } from 'lucide-react';
import { useTranslation } from 'react-i18next';

import { ImageMarkupDialog } from '@/modules/chat/modals/ImageMarkupDialog';
import { ImageLightbox } from '@/modules/chat/transcript/ChatMessageImages';

type ComposerAttachmentProps = {
  file?: File;
  name?: string;
  onRemove: () => void;
  onReplace?: (file: File) => void;
  error?: string;
  disabled?: boolean;
};

/** Used by both chat transports to show pending attachments and offer image markup before sending. */
export default function ComposerAttachment({ file, name = file?.name ?? '', onRemove, onReplace, error, disabled }: ComposerAttachmentProps) {
  const { t } = useTranslation('chat');
  const isImage = Boolean(file?.type.startsWith('image/'));
  const canMark = Boolean(isImage && onReplace && file?.type !== 'image/gif');
  // Keep the preview URL tied to the exact File currently shown by this chip.
  const [preview, setPreview] = useState<{ file: File; url: string }>();
  // Open a single overlay from the chip, preserving the attachment on cancel.
  const [overlay, setOverlay] = useState<'preview' | 'markup'>();
  const src = preview && preview.file === file ? preview.url : undefined;

  useEffect(() => {
    if (!isImage || !file) return;
    const url = URL.createObjectURL(file);
    setPreview({ file, url });
    return () => URL.revokeObjectURL(url);
  }, [file, isImage]);

  const actionClass = 'grid h-8 w-8 shrink-0 place-items-center rounded-md text-muted-foreground hover:bg-muted hover:text-foreground disabled:opacity-50';
  return (
    <div className="flex h-11 w-max min-w-0 max-w-full items-center gap-1 rounded-lg border border-border/60 bg-background px-1.5">
      {src ? (
        <button type="button" onClick={() => setOverlay('preview')} disabled={disabled}
          aria-label={t('attachmentMarkup.preview', { name })}
          className="h-8 w-8 shrink-0 cursor-zoom-in overflow-hidden rounded bg-muted">
          <img src={src} alt={name} className="h-full w-full object-cover" />
        </button>
      ) : (
        <FileIcon className="mx-1 h-4 w-4 shrink-0 text-muted-foreground" aria-hidden />
      )}
      <span className={`max-w-36 truncate text-xs font-medium sm:max-w-48 ${error ? 'text-destructive' : ''}`}
        title={error ? `${name}: ${error}` : name}>{name}</span>
      {canMark && (
        <button type="button" className={actionClass} disabled={disabled || !src}
          aria-label={t('attachmentMarkup.edit', { name })} title={t('attachmentMarkup.title')} onClick={() => setOverlay('markup')}>
          <PencilIcon className="h-4 w-4" aria-hidden />
        </button>
      )}
      <button type="button" className={actionClass} disabled={disabled} onClick={onRemove}
        aria-label={t('attachmentMarkup.remove', { name })}>
        <XIcon className="h-4 w-4" aria-hidden />
      </button>
      {error && <span className="sr-only" role="alert">{error}</span>}
      {overlay === 'preview' && src && <ImageLightbox src={src} alt={name} onClose={() => setOverlay(undefined)} />}
      {overlay === 'markup' && src && file && onReplace && (
        <ImageMarkupDialog file={file} src={src} onClose={() => setOverlay(undefined)} onApply={(replacement) => {
          onReplace(replacement);
          setOverlay(undefined);
        }} />
      )}
    </div>
  );
}
