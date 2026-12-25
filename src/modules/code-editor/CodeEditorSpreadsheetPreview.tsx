import { useEffect, useState } from 'react';
import type { Sheet } from 'read-excel-file/browser';
import { useTranslation } from 'react-i18next';

import { api } from '@/shared/api';

const MAX_FILE_BYTES = 10_000_000;
const MAX_COLUMNS = 50;
const ROWS_PER_PAGE = 100;

type WorkbookState =
  | { status: 'loading' | 'error' | 'tooLarge' }
  | { status: 'ready'; sheets: Sheet[] };

function columnLabel(index: number): string {
  let label = '';
  for (let value = index + 1; value > 0; value = Math.floor((value - 1) / 26)) {
    label = String.fromCharCode(65 + (value - 1) % 26) + label;
  }
  return label;
}

/** Used by the code editor's preview pane to display the cell values in an Excel workbook. */
export default function CodeEditorSpreadsheetPreview({
  projectId,
  filePath,
}: {
  projectId?: string;
  filePath: string;
}) {
  const { t } = useTranslation('codeEditor');
  // Holds the loaded sheets or the status shown while loading fails or is pending.
  const [workbook, setWorkbook] = useState<WorkbookState>({ status: 'loading' });
  // Tracks the worksheet selected independently of its position in the workbook.
  const [sheetIndex, setSheetIndex] = useState(0);
  // Limits the number of rows mounted while the reader navigates the worksheet.
  const [page, setPage] = useState(0);

  useEffect(() => {
    const controller = new AbortController();
    const update = (state: WorkbookState) => {
      if (!controller.signal.aborted) setWorkbook(state);
    };

    const load = async () => {
      try {
        if (!projectId) throw new Error('Missing project identifier');
        const response = await api.readFileBlob(projectId, filePath, { signal: controller.signal });
        if (!response.ok) throw new Error('Workbook request failed');
        if (Number(response.headers.get('content-length')) > MAX_FILE_BYTES) {
          update({ status: 'tooLarge' });
          controller.abort();
          return;
        }
        const blob = await response.blob();
        if (blob.size > MAX_FILE_BYTES) {
          update({ status: 'tooLarge' });
          return;
        }
        const { default: readWorkbook } = await import('read-excel-file/browser');
        if (controller.signal.aborted) return;
        const sheets = await readWorkbook(blob, { trim: false });
        update({ status: 'ready', sheets });
      } catch {
        update({ status: 'error' });
      }
    };

    void load();
    return () => controller.abort();
  }, [projectId, filePath]);

  if (workbook.status !== 'ready') {
    const message = {
      loading: t('filePreview.loading', 'Loading preview...'),
      error: t('filePreview.error', 'Unable to display this file.'),
      tooLarge: t('spreadsheet.tooLarge', 'This workbook exceeds the 10 MB preview limit.'),
    }[workbook.status];
    return <div role="status" className="grid flex-1 place-items-center p-4 text-center text-sm text-muted-foreground">{message}</div>;
  }

  const rows = workbook.sheets[sheetIndex]?.data ?? [];
  const first = page * ROWS_PER_PAGE;
  const last = Math.min(first + ROWS_PER_PAGE, rows.length);
  const columns = rows.reduce((width, row) => Math.max(width, row.length), 0);
  const visibleColumns = Array.from({ length: Math.min(columns, MAX_COLUMNS) }, (_, index) => index);
  const controlClass = 'rounded-md border border-border bg-background px-2 py-1 disabled:opacity-40';

  return (
    <div className="flex min-h-0 min-w-0 flex-1 flex-col text-sm">
      <div className="flex flex-wrap items-center gap-2 border-b border-border p-2">
        <label className="flex min-w-0 items-center gap-2">
          <span className="shrink-0">{t('spreadsheet.sheet', 'Worksheet')}</span>
          <select
            className={`${controlClass} min-w-0`}
            value={sheetIndex}
            onChange={(event) => {
              setSheetIndex(Number(event.target.value));
              setPage(0);
            }}
          >
            {workbook.sheets.map(({ sheet }, index) => <option key={sheet} value={index}>{sheet}</option>)}
          </select>
        </label>
        {columns > MAX_COLUMNS && (
          <span className="text-xs text-muted-foreground">
            {t('spreadsheet.columnLimit', 'Only the first {{count}} columns are shown.', { count: MAX_COLUMNS })}
          </span>
        )}
      </div>
      {rows.length ? (
        <>
          <div className="min-h-0 flex-1 overflow-auto" tabIndex={0} aria-label={workbook.sheets[sheetIndex]?.sheet}>
            <table className="min-w-full border-separate border-spacing-0 text-xs">
              <thead className="sticky top-0 z-10 bg-muted text-muted-foreground">
                <tr>
                  <th className="border-b border-r border-border px-2" />
                  {visibleColumns.map((index) => (
                    <th key={index} scope="col" className="border-b border-r border-border px-3 py-2 font-medium">
                      {columnLabel(index)}
                    </th>
                  ))}
                </tr>
              </thead>
              <tbody>
                {rows.slice(first, last).map((row, index) => (
                  <tr key={first + index} className="odd:bg-muted/25">
                    <th scope="row" className="border-b border-r border-border bg-muted px-2 py-1.5 text-right font-normal text-muted-foreground">
                      {first + index + 1}
                    </th>
                    {visibleColumns.map((column) => {
                      const value = row[column];
                      const text = value instanceof Date ? value.toISOString() : String(value ?? '');
                      return (
                        <td key={column} className="border-b border-r border-border px-3 py-1.5 align-top">
                          <div className="min-w-12 max-w-80 whitespace-pre-wrap break-words">{text}</div>
                        </td>
                      );
                    })}
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
          <div className="flex flex-wrap items-center gap-2 border-t border-border p-2 text-xs">
            <span className="mr-auto text-muted-foreground">
              {t('spreadsheet.rows', 'Rows {{first}}–{{last}} of {{total}}', { first: first + 1, last, total: rows.length })}
            </span>
            {rows.length > ROWS_PER_PAGE && (
              <>
                <button type="button" className={controlClass} disabled={first === 0} onClick={() => setPage(page - 1)}>
                  {t('spreadsheet.previous', 'Previous rows')}
                </button>
                <button type="button" className={controlClass} disabled={last === rows.length} onClick={() => setPage(page + 1)}>
                  {t('spreadsheet.next', 'Next rows')}
                </button>
              </>
            )}
          </div>
        </>
      ) : (
        <p className="p-4 text-center text-muted-foreground">{t('spreadsheet.empty', 'This worksheet is empty.')}</p>
      )}
    </div>
  );
}
