import { useEffect, useState } from 'react';
import { useTranslation } from 'react-i18next';

import { deliverPaperExport, evidenceHref } from '@/modules/paper-library/utils/evidenceExport';
import { withEditions, withNotes, withReviews } from '@/modules/paper-library/evidenceStore';
import { WorkspacePdfLink } from '@/modules/paper-library/WorkspacePdfLink';
import type { PaperEvidenceNote, PaperEvidenceSource } from '@/shared/types';
import { createUuid } from '@/shared/utils';

const FIELDS = ['input', 'granularity', 'mechanism', 'prior', 'validation', 'limitation'] as const;
const STATUSES = ['supported', 'unreported', 'missing'] as const;
type Entry = PaperEvidenceNote & { source: PaperEvidenceSource; reference?: string };
type Cell = {
  paper: string;
  field: typeof FIELDS[number];
  status: typeof STATUSES[number];
  value: string;
  evidence: string[];
};
type Review = { id: string; projectId: string; question: string; entries: Entry[]; cells?: Cell[]; parentId?: string };
type ReviewResponse = { request: string; cells: unknown[] };

function buildReviewPrompt(review: Review, previous?: Review) {
  const editions = [...new Set(review.entries.map((note) => note.edition))];
  const evidence = review.entries.map((note, index) => ({
    id: `E${index + 1}`, paper: `P${editions.indexOf(note.edition) + 1}`, title: note.title, citation: note.reference,
    pdf: note.source.path, page: note.page, quote: note.quote?.slice(0, 450), region: note.region,
    reviewedNote: note.comment.slice(0, 300),
  }));
  return [
    `请做一份带原文证据的研究比较矩阵。综述问题：${review.question}`,
    '每篇使用同一组字段：input 输入信号，granularity 抽象粒度，mechanism 归组机制，prior 预先提供的信息，validation 验证对象，limitation 局限。',
    '每个格子有三种状态：supported（所给证据明确支持，需要对应的证据 ID）、unreported（核对全文相关节后确认原文未报告，引用对应检查位置）、missing（当前材料不足）。笔记未提及只能标为 missing。',
    '用本次阅读笔记与工作区原文核对。只使用对应同一篇论文的证据 ID。不要引用其他输入或修改原文。',
    ...(previous ? [
      '这是上一轮矩阵的后续版本。保留既有可支持判断，标明新证据改变的格子。旧矩阵证据编号只用于回看，这次仅用下方的新编号。',
      summarizeReview(previous),
    ] : []),
    JSON.stringify(evidence),
    '最后追加一个 paper-review-matrix 代码块，提交以下格式的纯 JSON，逐篇逐字段填写简短内容。',
    '~~~paper-review-matrix',
    JSON.stringify({ request: review.id, cells: [{ paper: 'P1', field: 'input', status: 'supported', value: '简短结果', evidence: ['E1'] }] }),
    '~~~',
  ].join('\n');
}

function summarizeReview(review: Review) {
  const papers = [...new Map(review.entries.map((entry) => [entry.edition, entry.title])).values()];
  return JSON.stringify({
    papers,
    cells: review.cells?.map(({ paper, field, status, value }) => ({ paper, field, status, value: value.slice(0, 180) })),
  });
}

function buildResearchFollowup(review: Review, focus: string) {
  return [
    '请使用项目的 industrial-literature-agent 技能，对下面这份综述做一轮 ReAct 式补证。',
    `原综述问题：${review.question}`,
    focus ? `本轮用户关注：${focus}` : '优先选一个影响结论最大的缺证项，以及一个可能推翻现有判断的反例。',
    '使用已核实原文或 CiteCargo（paper-tool）补取正文，遵守项目下载和文献存放规则。对每项说明本轮问题、实查原文、改动建议或仍缺的证据。',
    '返回可点击的本工作区 PDF 链接，带物理页码和经过核对的短原文（#page=…&quote=…），图表可附已核验区域。说明原文是否实读、什么是否得到支持。把新增证据与原矩阵的具体论文和字段对应起来。',
    '保留当前矩阵。新增材料会在用户核对并保存为原文笔记后进入下一版。',
    summarizeReview(review),
  ].join('\n');
}

function parseResponse(source: string): ReviewResponse | null {
  if (source.length > 40000) return null;
  try {
    const value = JSON.parse(source);
    return typeof value?.request === 'string' && /^[0-9a-f-]{36}$/i.test(value.request) && Array.isArray(value?.cells) && value.cells.length <= 72
      ? value : null;
  } catch {
    return null;
  }
}

function normalizeCells(review: Review, cells: unknown[]): Cell[] {
  const editions = [...new Set(review.entries.map((note) => note.edition))];
  const values = new Map<string, Cell>();
  for (const candidate of cells) {
    if (!candidate || typeof candidate !== 'object') continue;
    const cell = candidate as Partial<Cell>;
    const paper = typeof cell.paper === 'string' ? cell.paper : '';
    const field = cell.field;
    const status = cell.status;
    const index = Number(paper.slice(1)) - 1;
    if (paper !== `P${index + 1}` || !editions[index] || !field || !FIELDS.includes(field)
      || !status || !STATUSES.includes(status)) continue;
    const ids = Array.isArray(cell.evidence) ? [...new Set(cell.evidence.filter((id) =>
      typeof id === 'string' && /^E[1-9][0-9]*$/.test(id) && review.entries[Number(id.slice(1)) - 1]?.edition === editions[index]))] : [];
    const value = typeof cell.value === 'string' ? cell.value.trim().slice(0, 800) : '';
    values.set(`${paper}:${field}`, {
      paper, field, status: ids.length && value ? status : 'missing',
      value: ids.length && status !== 'missing' ? value : '',
      evidence: ids,
    });
  }
  return editions.flatMap((_, index) => FIELDS.map((field) => {
    const paper = `P${index + 1}`;
    return values.get(`${paper}:${field}`) ?? { paper, field, status: 'missing', value: '', evidence: [] };
  }));
}

/** Used by PaperReader to select reviewed, project-scoped notes and hand a comparison to chat. */
export function PaperReviewLauncher({ source, edition, appendDraft }: {
  source: PaperEvidenceSource; edition: string; appendDraft: (prompt: string) => boolean;
}) {
  const { t } = useTranslation();
  // The checkboxes and saved runs are loaded only when the panel is opened.
  const [state, setState] = useState<{ entries: Entry[]; reviews: Review[] }>();
  // Report storage/transport errors without losing the selections.
  const [error, setError] = useState(false);
  // Prevent duplicate submissions during an asynchronous write.
  const [busy, setBusy] = useState(false);
  // New comparisons may reuse the preceding evidence and keep its saved response intact.
  const [revision, setRevision] = useState<Review>();

  async function load() {
    const [notes, reviews, references] = await Promise.all([
      withNotes<PaperEvidenceNote[]>('readonly', (store) => store.getAll()),
      withReviews<Review[]>('readonly', (store) => store.getAll()),
      withEditions<{ edition: string; reference: string }[]>('readonly', (store) => store.getAll()),
    ]);
    const entries = notes.flatMap((note): Entry[] => {
      if (note.review === 'pending') return [];
      const origin = note.source ?? (note.edition === edition ? source : undefined);
      return origin?.projectId === source.projectId
        ? [{ ...note, source: origin, reference: references.find((entry) => entry.edition === note.edition)?.reference }] : [];
    });
    setState({ entries, reviews: reviews.filter((review) => review.projectId === source.projectId && review.cells) });
  }

  return (
    <details className="shrink-0 rounded border border-border bg-background px-3 py-1"
      onToggle={(event) => { if (event.currentTarget.open) void load().catch(() => setError(true)); }}>
      <summary className="cursor-pointer text-sm font-medium">{t('papers.reviewMatrix')}</summary>
      <div className="max-h-64 space-y-2 overflow-auto py-2 text-sm">
        {state && <form key={revision?.id ?? 'new'} onSubmit={(event) => {
          event.preventDefault();
          if (busy) return;
          const form = new FormData(event.currentTarget);
          const question = String(form.get('question') ?? '').trim();
          const ids = new Set(form.getAll('evidence'));
          const entries = state.entries.filter((entry) => ids.has(entry.id));
          if (!question || entries.length > 16 || new Set(entries.map((entry) => entry.edition)).size < 2) {
            setError(true);
            return;
          }
          setError(false);
          setBusy(true);
          const review: Review = { id: createUuid(), projectId: source.projectId, question, entries, parentId: revision?.id };
          void withReviews('readwrite', (store) => store.add(review)).then(() => {
            if (!appendDraft(buildReviewPrompt(review, revision))) setError(true);
          }).catch(() => setError(true)).finally(() => setBusy(false));
        }} className="space-y-2">
          {revision && <div className="flex flex-wrap items-center gap-2">
            <span>{t('papers.reviewRevision')}</span>
            <button type="button" className="underline" onClick={() => setRevision(undefined)}>{t('buttons.cancel')}</button>
          </div>}
          <input name="question" defaultValue={revision?.question} required maxLength={400} className="w-full rounded border border-border bg-background px-2 py-1"
            aria-label={t('papers.reviewQuestion')} placeholder={t('papers.reviewQuestion')} />
          {state.entries.map((note) => (
            <label key={note.id} className="grid grid-cols-[auto_1fr] items-start gap-2">
              <input type="checkbox" name="evidence" value={note.id} defaultChecked={revision?.entries.some((entry) => entry.id === note.id)} className="mt-1" />
              <span className="line-clamp-2 break-words">{note.title} · {t('papers.notePage', { page: note.page })} · {note.quote || note.comment}</span>
            </label>
          ))}
          <button type="submit" className="rounded border border-border px-2 py-1" disabled={busy || state.entries.length < 2}>{t('papers.reviewToChat')}</button>
        </form>}
        {error && <p role="alert">{t('papers.reviewError')}</p>}
        {state?.reviews.map((review) => <details key={review.id} className="border-t border-border pt-1">
          <summary>{review.question}</summary>
          {review.parentId && <p className="text-muted-foreground">{t('papers.reviewRevision')}</p>}
          <Matrix review={review} cells={review.cells ?? []} />
          <form className="mt-2 flex flex-wrap gap-2" onSubmit={(event) => {
            event.preventDefault();
            const focus = String(new FormData(event.currentTarget).get('focus') ?? '').trim();
            setError(!appendDraft(buildResearchFollowup(review, focus)));
          }}>
            <input name="focus" maxLength={400} className="min-w-32 flex-1 rounded border border-border bg-background px-2 py-1"
              aria-label={t('papers.reviewFollowupFocus')} placeholder={t('papers.reviewFollowupFocus')} />
            <button type="submit" className="rounded border border-border px-2 py-1">{t('papers.reviewFollowup')}</button>
            <button type="button" className="rounded border border-border px-2 py-1" onClick={(event) => {
              setRevision(review);
              event.currentTarget.closest('details')?.parentElement?.querySelector('form')?.scrollIntoView({ block: 'nearest' });
            }}>{t('papers.reviewRevise')}</button>
          </form>
        </details>)}
      </div>
    </details>
  );
}

function Matrix({ review, cells }: { review: Review; cells: Cell[] }) {
  const { t } = useTranslation();
  // Keep a failed download visible without discarding the matrix.
  const [exportError, setExportError] = useState(false);
  const papers = [...new Map(review.entries.map((note) => [note.edition, note])).values()];
  function exportMatrix() {
    const markdownText = (text: string) => text.replace(/[\r\n]+/g, ' ').replace(/[|]/g, '\\|');
    const titles = [t('papers.reviewMatrix'), ...FIELDS.map((field) => t(`papers.review_${field}`))];
    const row = (values: string[]) => '| ' + values.map(markdownText).join(' | ') + ' |';
    const lines = [`# ${review.question}`, '', row(titles), row(titles.map(() => '---'))];
    papers.forEach((paper, index) => {
      const fields = FIELDS.map((field) => {
        const cell = cells.find((entry) => entry.paper === `P${index + 1}` && entry.field === field);
        const citations = cell?.evidence.flatMap((id) => {
          const note = review.entries[Number(id.slice(1)) - 1];
          const href = note && evidenceHref(note);
          return href ? [`[${id}, ${t('papers.notePage', { page: note.page })}](${href})`] : [];
        }) ?? [];
        return [t(`papers.review_${cell?.status ?? 'missing'}`), cell?.value, ...citations].filter(Boolean).join(' · ');
      });
      lines.push(row([paper.title, ...fields]));
    });
    lines.push('', '## PDF', ...papers.map((paper) => `- ${paper.title} · ${paper.reference || paper.edition}`));
    setExportError(false);
    void deliverPaperExport(new Blob([lines.join('\n')], { type: 'text/markdown;charset=utf-8' }), 'literature-review-matrix.md', review.projectId)
      .catch(() => setExportError(true));
  }

  return <div className="max-w-full overflow-auto">
    <button type="button" className="mb-2 rounded border border-border px-2 py-1 text-sm" onClick={exportMatrix}>{t('papers.exportReview')}</button>
    {exportError && <p role="alert">{t('papers.storageError')}</p>}
    <table className="w-full border-collapse text-left text-sm">
      <thead><tr><th className="border border-border p-2">{t('papers.reviewMatrix')}</th>
        {FIELDS.map((field) => <th key={field} className="border border-border p-2">{t(`papers.review_${field}`)}</th>)}
      </tr></thead>
      <tbody>{papers.map((paper, index) => <tr key={index}>
        <th className="min-w-24 border border-border p-2 align-top">{paper.title}{paper.reference && <span className="block text-xs font-normal">{paper.reference}</span>}</th>
        {FIELDS.map((field) => {
          const cell = cells.find((entry) => entry.paper === `P${index + 1}` && entry.field === field);
          return <td key={field} className="min-w-28 space-y-1 border border-border p-2 align-top">
            <span className="block text-muted-foreground">{t(`papers.review_${cell?.status ?? 'missing'}`)}</span>
            {cell?.value && <span className="block break-words">{cell.value}</span>}
            {cell?.evidence.map((id) => {
              const note = review.entries[Number(id.slice(1)) - 1];
              if (!note) return null;
              const anchor = new URLSearchParams({ page: String(note.page) });
              if (note.quote) anchor.set('quote', note.quote);
              if (note.region) anchor.set('rect', note.region);
              return <WorkspacePdfLink key={id} href={note.source.path + '#' + anchor} path={note.source.path}
                projectId={review.projectId} fragment={String(anchor)}>{t('papers.notePage', { page: note.page })} · {id}</WorkspacePdfLink>;
            })}
          </td>;
        })}
      </tr>)}</tbody>
    </table>
  </div>;
}

/** Used by assistant chat to display a review matrix with evidence constrained to its saved request. */
export function PaperReviewResult({ projectId, source }: { projectId: string; source: string }) {
  const { t } = useTranslation();
  const response = parseResponse(source);
  // Only a stored request can supply the evidence referenced by the response.
  const [review, setReview] = useState<Review>();
  // A revision uses the prior saved output for a read-only comparison.
  const [previous, setPrevious] = useState<Review>();
  // Persist a matrix only after the user selects save.
  const [state, setState] = useState<'ready' | 'saving' | 'saved' | 'error'>('ready');
  const id = response?.request;
  useEffect(() => {
    if (!id) return;
    let active = true;
    void withReviews<Review | undefined>('readonly', (store) => store.get(id)).then((record) => {
      if (!active || record?.projectId !== projectId) return;
      setReview(record);
      if (record.parentId) {
        return withReviews<Review | undefined>('readonly', (store) => store.get(record.parentId!)).then((parent) => {
          if (active && parent?.projectId === projectId) setPrevious(parent);
        });
      }
    }).catch(() => { if (active) setState('error'); });
    return () => { active = false; };
  }, [id, projectId]);
  if (!review || !response) return state === 'error' ? <p role="alert">{t('papers.storageError')}</p> : null;
  const cells = normalizeCells(review, response.cells);
  return <section className="my-2 space-y-2 rounded border border-border p-2">
    <strong>{review.question}</strong>
    {previous?.cells && <details>
      <summary>{t('papers.reviewPrevious')}</summary>
      <Matrix review={previous} cells={previous.cells} />
    </details>}
    <Matrix review={review} cells={cells} />
    <button type="button" className="rounded border border-border px-2 py-1 text-sm"
      disabled={state === 'saved' || state === 'saving'} onClick={() => {
        setState('saving');
        void withReviews('readwrite', (store) => store.put({ ...review, cells }))
          .then(() => setState('saved')).catch(() => setState('error'));
      }}>{t(state === 'saved' ? 'papers.reviewSaved' : 'papers.reviewSave')}</button>
    {state === 'error' && <p role="alert">{t('papers.storageError')}</p>}
  </section>;
}
