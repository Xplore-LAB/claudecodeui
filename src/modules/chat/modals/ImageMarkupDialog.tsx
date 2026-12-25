import { useId, useRef, useState } from 'react';
import type { PointerEvent } from 'react';
import { useTranslation } from 'react-i18next';

import { Button } from '@/shared/ui/Button';
import { Dialog, DialogContent } from '@/shared/ui/Dialog';

type Tool = 'pen' | 'ellipse' | 'rectangle';
type Point = { x: number; y: number };
type Mark = { tool: Tool; color: string; points: Point[] };

function drawMark(ctx: CanvasRenderingContext2D, mark: Mark, width: number) {
  const first = mark.points[0];
  const last = mark.points[mark.points.length - 1];
  const dx = last.x - first.x;
  const dy = last.y - first.y;
  ctx.strokeStyle = mark.color;
  ctx.fillStyle = mark.color;
  ctx.lineWidth = width;
  ctx.lineCap = 'round';
  ctx.lineJoin = 'round';
  ctx.beginPath();
  if (mark.tool === 'ellipse' && dx && dy) {
    ctx.ellipse(first.x + dx / 2, first.y + dy / 2, Math.abs(dx / 2), Math.abs(dy / 2), 0, 0, Math.PI * 2);
  } else if (mark.tool === 'rectangle' && dx && dy) {
    ctx.rect(first.x, first.y, dx, dy);
  } else if (mark.tool === 'pen' && mark.points.length > 1) {
    ctx.moveTo(first.x, first.y);
    mark.points.slice(1).forEach((point) => ctx.lineTo(point.x, point.y));
  } else {
    ctx.arc(first.x, first.y, width / 2, 0, Math.PI * 2);
    ctx.fill();
    return;
  }
  ctx.stroke();
}

/** Used by chat attachment chips to render and export markup into the image sent to the provider. */
export function ImageMarkupDialog({ file, src, onClose, onApply }: {
  file: File;
  src: string;
  onClose: () => void;
  onApply: (file: File) => void;
}) {
  const { t } = useTranslation('chat');
  const titleId = useId();
  const canvas = useRef<HTMLCanvasElement>(null);
  const image = useRef<HTMLImageElement>(null);
  const active = useRef<{ pointerId: number; mark: Mark } | null>(null);
  // Toolbar selections are applied to the next gesture.
  const [tool, setTool] = useState<Tool>('pen');
  // Color is stored with each gesture so changes leave earlier marks intact.
  const [color, setColor] = useState('#ff3333');
  // Completed gestures are kept individually for undo and repainting.
  const [marks, setMarks] = useState<Mark[]>([]);
  // Drawing starts only once the local image has decoded.
  const [ready, setReady] = useState(false);
  // Disable controls while encoding the replacement file.
  const [saving, setSaving] = useState(false);
  // Surface decode or encoding errors without removing the draft attachment.
  const [error, setError] = useState('');

  function paint(completed = marks) {
    const surface = canvas.current;
    const source = image.current;
    const ctx = surface?.getContext('2d');
    if (!surface || !source || !ctx) return;
    ctx.clearRect(0, 0, surface.width, surface.height);
    ctx.drawImage(source, 0, 0, surface.width, surface.height);
    const width = Math.max(3, Math.min(surface.width, surface.height) / 125);
    completed.forEach((mark) => drawMark(ctx, mark, width));
    if (active.current) drawMark(ctx, active.current.mark, width);
  }

  function point(event: PointerEvent<HTMLCanvasElement>): Point {
    const target = event.currentTarget;
    const rect = target.getBoundingClientRect();
    return {
      x: Math.max(0, Math.min(1, (event.clientX - rect.left) / rect.width)) * target.width,
      y: Math.max(0, Math.min(1, (event.clientY - rect.top) / rect.height)) * target.height,
    };
  }

  function extend(event: PointerEvent<HTMLCanvasElement>) {
    const gesture = active.current;
    if (!gesture || gesture.pointerId !== event.pointerId) return;
    const next = point(event);
    if (gesture.mark.tool === 'pen') {
      const previous = gesture.mark.points.at(-1)!;
      if (previous.x !== next.x || previous.y !== next.y) gesture.mark.points.push(next);
    } else {
      gesture.mark.points[1] = next;
    }
    paint();
  }

  function finish(event: PointerEvent<HTMLCanvasElement>, commit: boolean) {
    const gesture = active.current;
    if (!gesture || gesture.pointerId !== event.pointerId) return;
    if (commit) extend(event);
    active.current = null;
    const next = commit ? [...marks, gesture.mark] : marks;
    setMarks(next);
    paint(next);
  }

  async function apply() {
    if (!canvas.current || active.current || saving || !marks.length) return;
    const surface = canvas.current;
    setSaving(true);
    setError('');
    try {
      const mimeType = file.type === 'image/jpeg' ? 'image/jpeg' : 'image/png';
      const blob = await new Promise<Blob | null>((resolve) => surface.toBlob(resolve, mimeType, 0.92));
      if (!blob) throw new Error('Image encoding failed');
      const extension = blob.type === 'image/jpeg' ? 'jpg' : 'png';
      onApply(new File([blob], `${file.name.replace(/(?:-marked)?\.[^.]+$/, '')}-marked.${extension}`, { type: blob.type }));
    } catch {
      setError(t('attachmentMarkup.saveError'));
    } finally {
      setSaving(false);
    }
  }

  return (
    <Dialog open onOpenChange={(open) => { if (!open && !saving) onClose(); }}>
      <DialogContent aria-labelledby={titleId} className="max-h-[95dvh] w-[calc(100%-1rem)] max-w-3xl overflow-y-auto p-3 sm:p-4">
        <h2 id={titleId} className="mb-2 text-base font-semibold">{t('attachmentMarkup.title')}</h2>
        <img ref={image} src={src} alt="" hidden onError={() => setError(t('attachmentMarkup.loadError'))}
          onLoad={(event) => {
            const source = event.currentTarget;
            const surface = canvas.current;
            if (!surface) return;
            const scale = Math.min(1, 2560 / Math.max(source.naturalWidth, source.naturalHeight));
            surface.width = Math.max(1, Math.round(source.naturalWidth * scale));
            surface.height = Math.max(1, Math.round(source.naturalHeight * scale));
            surface.style.width = `min(100%, ${surface.width}px, ${56 * surface.width / surface.height}dvh)`;
            paint();
            setReady(true);
          }} />
        <div className="flex justify-center rounded-lg bg-muted/60">
          <canvas ref={canvas} aria-label={file.name} hidden={!ready}
            className="h-auto shrink-0 cursor-crosshair touch-none"
            onPointerDown={(event) => {
              if (active.current || saving || !ready || event.button !== 0) return;
              event.currentTarget.setPointerCapture(event.pointerId);
              active.current = { pointerId: event.pointerId, mark: { tool, color, points: [point(event)] } };
              paint();
            }}
            onPointerMove={extend}
            onPointerUp={(event) => finish(event, true)}
            onPointerCancel={(event) => finish(event, false)}
            onLostPointerCapture={(event) => finish(event, false)} />
        </div>
        <div className="mt-3 flex flex-wrap items-center gap-2">
          {(['pen', 'ellipse', 'rectangle'] as const).map((option) => (
            <Button key={option} type="button" size="sm" variant={tool === option ? 'default' : 'outline'}
              aria-pressed={tool === option} disabled={saving} onClick={() => setTool(option)}>
              {t(`attachmentMarkup.${option}`)}
            </Button>
          ))}
          <input type="color" aria-label={t('attachmentMarkup.color')} value={color}
            disabled={saving} onChange={(event) => setColor(event.target.value)} className="h-9 w-9 cursor-pointer" />
          <Button type="button" size="sm" variant="ghost" disabled={!marks.length || saving} onClick={() => {
            const next = marks.slice(0, -1);
            setMarks(next);
            paint(next);
          }}>{t('attachmentMarkup.undo')}</Button>
        </div>
        {error && <p role="alert" className="mt-2 text-sm text-destructive">{error}</p>}
        <div className="mt-3 flex justify-end gap-2">
          <Button type="button" size="sm" variant="ghost" disabled={saving} onClick={onClose}>{t('attachmentMarkup.cancel')}</Button>
          <Button type="button" size="sm" disabled={!marks.length || saving} onClick={() => void apply()}>{t('attachmentMarkup.apply')}</Button>
        </div>
      </DialogContent>
    </Dialog>
  );
}
