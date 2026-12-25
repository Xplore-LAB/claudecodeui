import { useEffect, useState } from 'react';
import { Link } from 'react-router-dom';

import { CpolarSitesButton } from '@/modules/cpolar-sites';
import { api, readApiJson } from '@/shared/api';

// This installation's registered research workspace. The existing File Tree API
// enforces authentication and its workspace path policy before reading the file.
const RESEARCH_PROJECT_ID = 'c744b6f0-1844-4361-932c-1c626541fb40';
const REVIEW_FILE_PATH = 'experiments/asu-operation-inference/web/oxygen-review/index.html';

/** Used by App's protected /oxygen-analysis route; plant data stays behind File Tree authentication. */
export function OxygenAnalysisPage() {
  // Retain only the authenticated HTML response and load failure for this page.
  const [documentState, setDocumentState] = useState<{ html: string; error: string }>({ html: '', error: '' });

  useEffect(() => {
    let active = true;
    api.readFile(RESEARCH_PROJECT_ID, REVIEW_FILE_PATH)
      .then(response => readApiJson<{ content: string }>(response))
      .then(({ content }) => {
        if (typeof content !== 'string' || !content.includes('id="case-data"')) {
          throw new Error('分析页面尚未生成，请先重建案例网页。');
        }
        if (active) setDocumentState({ html: content, error: '' });
      })
      .catch((error: unknown) => {
        if (active) setDocumentState({ html: '', error: error instanceof Error ? error.message : '无法读取分析页面。' });
      });
    return () => { active = false; };
  }, []);

  return (
    <div className="flex h-dvh min-h-0 flex-col bg-background">
      <div className="flex shrink-0 flex-wrap items-center justify-between gap-2 border-b border-border px-4 py-2 text-xs text-muted-foreground">
        <span>氧负荷分析 · 当前升负荷案例</span>
        <nav aria-label="站点导航" className="flex items-center gap-3 text-teal-700 dark:text-teal-300">
          <CpolarSitesButton compact />
          <Link to="/" className="hover:underline">返回 CloudCLI</Link>
        </nav>
      </div>
      {documentState.error ? (
        <div role="alert" className="m-auto max-w-xl p-6 text-sm">
          <p className="font-medium">分析页面暂时无法加载</p>
          <p className="mt-2 text-muted-foreground">{documentState.error}</p>
          <button type="button" onClick={() => window.location.reload()} className="mt-4 rounded-md border border-border px-3 py-2">重新加载</button>
        </div>
      ) : documentState.html ? (
        <iframe
          title="氧负荷案例交互分析"
          className="min-h-0 w-full flex-1 border-0"
          srcDoc={documentState.html}
          // Only the locally generated, authenticated document is loaded here.
          // It embeds all data, uses no network, and needs downloads/local notes.
          sandbox="allow-scripts allow-same-origin allow-downloads"
          referrerPolicy="no-referrer"
        />
      ) : <p role="status" className="m-auto p-6 text-sm text-muted-foreground">正在加载案例数据…</p>}
    </div>
  );
}
