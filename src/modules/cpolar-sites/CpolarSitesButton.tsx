import { useId, useState } from 'react';
import type { ReactNode } from 'react';
import { ArrowLeft, ArrowRight, ChevronRight, ExternalLink, Globe, LayoutDashboard, RotateCw, Search, X } from 'lucide-react';
import { useHref } from 'react-router-dom';

import { Dialog, DialogContent, DialogTrigger } from '@/shared/ui';

type Site = {
  name: string;
  description: string;
  path: string;
  internal?: true;
  origin?: string;
  framePolicy?: 'same-origin' | 'deny';
  // Previous names and addresses resolve to this entry in search.
  aliases?: readonly string[];
};

// Per-installation hosts are set by the production build. Tests use the reserved example domain.
const sites: Record<string, string> = import.meta.env.VITE_CLOUDCLI_SITE_HOSTS ?? {
  workspace: 'workspace.example.invalid', tools: 'tools.example.invalid', docs: 'docs.example.invalid',
  comfy: 'comfy.example.invalid', process: 'process.example.invalid', sensor: 'sensor.example.invalid',
};
const CPOLAR_HOST = sites.workspace;
const CPOLAR_ORIGIN = `https://${CPOLAR_HOST}`;

// User-facing pages on the shared domain and dedicated cpolar tunnels.
const LAB_STUDIO: Site = {
  name: 'Lab Studio', description: '我的工作台 · 本机应用、研究项目和服务管理', path: '/',
  aliases: ['工作中枢'],
};

const SITE_GROUPS: { title: string; sites: Site[] }[] = [
  {
    title: '工作台与工具',
    sites: [
      LAB_STUDIO,
      { name: 'KEV GUI · 决策工作台', description: '决策对话、案例和研究资料库', path: '/', origin: `https://${sites.tools}` },
      { name: 'KEV 接口文档', description: 'KEV 服务的 Swagger 文档', path: '/docs', origin: `https://${sites.docs}` },
      { name: 'Spark 服务器管理', description: '注册个人服务器、管理文件和申请资源', path: '/servers/', framePolicy: 'deny' },
      { name: 'API 资源管理', description: '模型供应商、资源配置和实验网关', path: '/#resources' },
      { name: 'ComfyUI', description: '图片、视频与多模态生成工作流', path: '/comfyui/',
        aliases: ['H3 ComfyUI', `https://${sites.comfy}/`] },
      { name: 'NL2SQL 接口文档', description: '自然语言查库的接口与调试页面', path: '/nl2sql/docs' },
    ],
  },
  {
    title: '工业与科研',
    sites: [
      { name: '氧负荷分析', description: '查看本机升负荷案例的交互分析', path: '/oxygen-analysis', internal: true },
      {
        name: 'DCS 流程图 OCR 看板',
        description: '浏览已配置的 OTS 流程图，搜索位号、设备名和截图文字，定位到原图。',
        path: '/asu/process-panel/',
        framePolicy: 'same-origin',
      },
      { name: '空分三维 · 装置 A', description: '装置流程和三维联动展示', path: '/asu/', framePolicy: 'same-origin' },
      { name: '空分三维 · 通用流程', description: '深冷空分全流程三维展示', path: '/asu/generic.html', framePolicy: 'same-origin',
        aliases: ['空分三维 · 工艺演示', `https://${sites.process}/`] },
      { name: '钢铁三维', description: '钢铁厂和生产流程三维展示', path: '/steel/', framePolicy: 'same-origin' },
      { name: '工业异常识别', description: '工业数据曲线与异常原因演示', path: '/nitrogen/' },
      { name: 'CAC2026 录制监控', description: '查看录制进度和运行状态', path: '/cac-monitor/' },
      { name: '工业数据集', description: '浏览公开的工业数据示例', path: '/hub/industrial-datasets.html' },
      { name: '烟叶含水率传感器', description: '查看传感器数据和含水率', path: '/', origin: `https://${sites.sensor}` },
    ],
  },
  {
    title: '训练、任务与资料',
    sites: [
      { name: 'MiMo Studio', description: '总览数据、后训练与评测工作台', path: '/mimo/' },
      { name: 'MiMo · 模型训练', description: '配置和启动模型训练', path: '/mimo/train', aliases: ['训练工作台', '/training/'] },
      { name: '智能体任务', description: '查看和管理 MiMo 智能体任务', path: '/tasks/' },
      { name: '实验档案', description: '查阅 MiMo 历史实验与记录', path: '/dashboard/' },
      { name: 'MiMo 使用帮助', description: '查看训练工作台的使用说明', path: '/training-demo/' },
      { name: 'LLM 秋招资料', description: '大模型面试资料与练习', path: '/llm-qiuzhao/' },
    ],
  },
];

function SiteCard({ site, showPath, onOpen }: { site: Site; showPath: boolean; onOpen: () => void }) {
  const routeHref = useHref(site.path);
  return (
    <button type="button" onClick={onOpen}
      className="group flex h-full min-h-12 w-full min-w-0 items-center gap-3 rounded-md px-2.5 py-2 text-left transition-colors hover:bg-accent/60 active:bg-accent focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-ring">
      <span className="min-w-0 flex-1">
        <span className="block break-words text-sm font-medium">{site.name}</span>
        <span className="block text-xs leading-snug text-muted-foreground">{site.description}</span>
        {showPath && <span className="mt-1 block break-all font-mono text-xs text-muted-foreground">
          {site.internal ? routeHref : site.path}
        </span>}
      </span>
      <ArrowRight aria-hidden="true" className="h-4 w-4 shrink-0 text-muted-foreground group-hover:text-foreground" />
    </button>
  );
}

function CpolarSiteFrame({ site, titleId, onBack, onClose }: {
  site: Site; titleId: string; onBack?: () => void; onClose: () => void;
}) {
  const routeHref = useHref(site.path);
  const url = site.internal ? routeHref : new URL(site.path, site.origin ?? CPOLAR_ORIGIN).href;
  const parentOrigin = window.location.origin;
  const sameOrigin = parentOrigin === (site.origin ?? CPOLAR_ORIGIN);
  const blocked = site.framePolicy === 'deny'
    || (site.framePolicy === 'same-origin' && !sameOrigin);
  // Recreate the frame on demand so the reload button also works across origins.
  const [revision, setRevision] = useState(0);
  const toolbarButton = 'flex h-9 w-9 shrink-0 items-center justify-center rounded-md text-muted-foreground hover:bg-accent hover:text-foreground focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring';
  return (
    <>
      <header className="flex shrink-0 items-center gap-2 border-b border-border px-2.5 py-2 sm:px-4">
        {onBack && <button type="button" autoFocus aria-label="返回站点列表" title="返回站点列表" className={toolbarButton} onClick={onBack}>
          <ArrowLeft aria-hidden="true" className="h-4 w-4" />
        </button>}
        <h2 id={titleId} className="min-w-0 flex-1 truncate text-sm font-semibold sm:text-base">{site.name}</h2>
        {site === LAB_STUDIO && <a href={url} target="_blank" rel="noopener noreferrer"
          aria-label="在新标签页打开工作台" title="在新标签页打开工作台" className={toolbarButton}>
          <ExternalLink aria-hidden="true" className="h-4 w-4" />
        </a>}
        <button type="button" aria-label="重新加载站点" title="重新加载站点" className={toolbarButton}
          disabled={blocked} onClick={() => setRevision((value) => value + 1)}>
          <RotateCw aria-hidden="true" className="h-4 w-4" />
        </button>
        <button type="button" autoFocus={!onBack} aria-label="关闭站点" title="关闭站点" className={toolbarButton} onClick={onClose}>
          <X aria-hidden="true" className="h-4 w-4" />
        </button>
      </header>
      {blocked ? <div role="status" className="min-h-0 flex-1 p-6 text-sm text-muted-foreground">
        {site.framePolicy === 'same-origin' ? '此站点仅允许在同域页面内嵌。使用 cpolar 公网地址打开 CloudCLI 后，可在这里查看。'
          : '此站点的安全设置限制了在当前 CloudCLI 页面内嵌。'}
      </div> : <iframe key={revision} src={url} title={site.name} tabIndex={0}
        // Lab Studio opens the Kev workbench in a separate tab. Keep other sites unchanged.
        sandbox={`allow-scripts allow-same-origin allow-forms allow-downloads allow-modals${site === LAB_STUDIO ? ' allow-popups' : ''}`}
        allowFullScreen className="min-h-0 w-full flex-1 border-0 bg-background" />}
    </>
  );
}

function SiteFolder({ name, title, description, open, onToggle, children }: {
  name: string; title?: string; description?: string; open: boolean; onToggle: () => void; children: ReactNode;
}) {
  const contentId = useId();
  const nameId = `${contentId}-name`;
  const descriptionId = description ? `${contentId}-description` : undefined;
  return (
    <div className="min-w-0">
      <button type="button" title={title} aria-expanded={open} aria-controls={contentId} onClick={onToggle}
        aria-labelledby={nameId} aria-describedby={descriptionId}
        className="group flex min-h-11 w-full items-center gap-2 rounded-md px-2.5 py-1.5 text-left text-sm font-semibold hover:bg-accent/50 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring">
        <ChevronRight aria-hidden="true" className="h-4 w-4 shrink-0 text-muted-foreground transition-transform group-aria-expanded:rotate-90" />
        <span className="min-w-0">
          <span id={nameId} className="block break-all">{name}</span>
          {description && <span id={descriptionId} className="mt-0.5 block text-xs font-normal leading-relaxed text-muted-foreground">
            {description}
          </span>}
        </span>
      </button>
      <div id={contentId} hidden={!open}>
        {open && children}
      </div>
    </div>
  );
}

type SiteDomain = { description: string; categories: Map<string, Site[]> };

function groupSitesByDomain(search: string) {
  const domains = new Map<string, SiteDomain>();
  const destinations = new Set<string>();
  for (const { title, sites } of SITE_GROUPS) {
    for (const site of sites) {
      const url = new URL(site.path, site.origin ?? CPOLAR_ORIGIN);
      const destination = site.internal ? `internal:${site.path}` : url.href;
      if (destinations.has(destination)) continue;
      destinations.add(destination);

      const host = site.internal ? '' : url.hostname;
      const searchText = [title, site.name, site.description, site.path, host || 'CloudCLI 本地', ...(site.aliases ?? [])];
      if (!searchText.join(' ').toLowerCase().includes(search)) continue;

      let domain = domains.get(host);
      if (!domain) {
        domain = {
          description: host === CPOLAR_HOST ? '本机工作台、工业科研应用、训练与任务入口。' : site.description,
          categories: new Map(),
        };
        domains.set(host, domain);
      }
      const entries = domain.categories.get(title) ?? [];
      entries.push(site);
      domain.categories.set(title, entries);
    }
  }
  return domains;
}

function SiteCards({ sites, showPaths, onSelect }: { sites: Site[]; showPaths: boolean; onSelect: (site: Site) => void }) {
  return (
    <ul className="divide-y divide-border/60 border-y border-border/60">
      {sites.map((site) => (
        <li key={site.path} className="min-w-0"><SiteCard site={site} showPath={showPaths} onOpen={() => onSelect(site)} /></li>
      ))}
    </ul>
  );
}

function CpolarSitesDirectory({ titleId, query, onQuery, onSelect, onClose, toggledFolders, onToggleFolder }: {
  titleId: string; query: string; onQuery: (query: string) => void; onSelect: (site: Site) => void; onClose: () => void;
  toggledFolders: ReadonlySet<string>; onToggleFolder: (folder: string) => void;
}) {
  const search = query.trim().toLowerCase();
  const defaultOpen = Boolean(search);
  const domains = groupSitesByDomain(search);
  const mode = defaultOpen ? 'search' : 'browse';

  return (
    <>
      <header className="shrink-0 space-y-2 border-b border-border px-3 pb-2 pt-1.5 sm:px-4">
        <div className="flex items-center justify-between gap-2">
          <h2 id={titleId} className="font-semibold">cpolar 站点</h2>
          <button
            type="button"
            aria-label="关闭站点列表"
            onClick={onClose}
            className="flex h-11 w-11 items-center justify-center rounded-md text-muted-foreground hover:bg-accent hover:text-foreground focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring"
          >
            <X aria-hidden="true" className="h-4 w-4" />
          </button>
        </div>
        <label className="flex items-center gap-2 rounded-lg border border-input bg-card px-3 focus-within:ring-2 focus-within:ring-ring">
          <Search aria-hidden="true" className="h-4 w-4 shrink-0 text-muted-foreground" />
          <span className="sr-only">搜索站点</span>
          <input
            type="search"
            value={query}
            onChange={(event) => onQuery(event.target.value)}
            placeholder="搜索名称、域名或路径"
            className="h-10 min-w-0 flex-1 bg-transparent text-base outline-none placeholder:text-muted-foreground sm:text-sm"
          />
        </label>
      </header>
      <div className="min-h-0 flex-1 divide-y divide-border/60 overflow-y-auto overscroll-contain px-3 pb-2 sm:px-4">
        {[...domains].map(([host, { description, categories }]) => {
          const domainKey = `${mode}:${host}`;
          return <SiteFolder key={host} name={host ? host.replace(/\.(?:vip\.cpolar\.cn|example\.invalid)$/, '') : 'CloudCLI 本地'}
            description={description} title={host || undefined} open={defaultOpen !== toggledFolders.has(domainKey)}
            onToggle={() => onToggleFolder(domainKey)}>
            {categories.size === 1 ? <SiteCards sites={[...categories.values()][0]} showPaths={Boolean(search)} onSelect={onSelect} /> : (
              <div className="ml-3 border-l border-border/60 pl-2">
                {[...categories].map(([title, sites]) => {
                  const categoryKey = `${domainKey}:${title}`;
                  return <SiteFolder key={title} name={title} open={defaultOpen !== toggledFolders.has(categoryKey)}
                    onToggle={() => onToggleFolder(categoryKey)}>
                    <SiteCards sites={sites} showPaths={Boolean(search)} onSelect={onSelect} />
                  </SiteFolder>;
                })}
              </div>
            )}
          </SiteFolder>;
        })}
        {domains.size === 0 && <p role="status" className="py-8 text-center text-sm text-muted-foreground">没有匹配的站点</p>}
      </div>
    </>
  );
}

const FRAME_LAYOUT = 'flex h-[94dvh] w-[calc(100vw-0.5rem)] max-w-[96vw] flex-col overflow-hidden';

/** Used by the sidebar header and collapsed rail to open Lab Studio without leaving the current session. */
export function LabStudioButton({ label, compact = false }: { label: string; compact?: boolean }) {
  // Mount the workspace only on demand so it never polls while the user is chatting.
  const [open, setOpen] = useState(false);
  const titleId = useId();
  return (
    <Dialog open={open} onOpenChange={setOpen}>
      <DialogTrigger aria-haspopup="dialog" aria-expanded={open} title={`${label} · Lab Studio`} aria-label={label}
        className={`sidebar-lab-studio flex shrink-0 items-center justify-center rounded-lg text-foreground transition-colors hover:bg-accent focus-visible:ring-2 focus-visible:ring-ring ${compact
          ? 'h-8 w-8' : 'h-8 gap-1 bg-primary/5 px-1.5 text-[13px] font-medium'}`}>
        <LayoutDashboard aria-hidden="true" size={16} strokeWidth={1.8} />
        {!compact && <span>{label}</span>}
      </DialogTrigger>
      <DialogContent aria-labelledby={titleId} wrapperClassName="z-[60]" className={FRAME_LAYOUT}>
        <CpolarSiteFrame site={LAB_STUDIO} titleId={titleId} onClose={() => setOpen(false)} />
      </DialogContent>
    </Dialog>
  );
}

/** Used by the sidebar and oxygen analysis to open the directory over the current screen. */
export function CpolarSitesButton({ compact = false }: { compact?: boolean }) {
  // Keep the overlay independent of navigation in the underlying CloudCLI session.
  const [open, setOpen] = useState(false);
  // Selecting a site replaces the directory inside the same overlay.
  const [site, setSite] = useState<Site>();
  // Return to the same search results after using a site.
  const [query, setQuery] = useState('');
  // Keep manual expansion choices when moving between a site and the directory.
  const [toggledFolders, setToggledFolders] = useState<ReadonlySet<string>>(() => new Set());
  function toggleFolder(key: string) {
    setToggledFolders((current) => {
      const next = new Set(current);
      if (next.has(key)) next.delete(key);
      else next.add(key);
      return next;
    });
  }
  function changeQuery(nextQuery: string) {
    setQuery(nextQuery);
    setToggledFolders((current) => new Set([...current].filter((key) => !key.startsWith('search:'))));
  }
  function changeOpen(next: boolean) {
    setOpen(next);
    // Reset on the next open so the directory does not flash over the site during exit.
    if (next) {
      setSite(undefined);
      setQuery('');
      setToggledFolders(new Set());
    }
  }
  const titleId = useId();

  return (
    <Dialog open={open} onOpenChange={changeOpen}>
      <DialogTrigger
        aria-haspopup="dialog"
        aria-expanded={open}
        aria-label="cpolar 站点"
        title="cpolar 站点"
        className={compact
          ? 'flex h-8 w-8 items-center justify-center rounded-lg text-muted-foreground transition-colors hover:bg-accent hover:text-foreground'
          : 'mb-2 flex h-10 w-full items-center gap-3 rounded-lg px-2 text-sm text-foreground transition-colors hover:bg-accent'}
      >
        <Globe aria-hidden="true" className="h-[18px] w-[18px]" strokeWidth={1.7} />
        {!compact && <span>cpolar 站点</span>}
      </DialogTrigger>
      <DialogContent
        aria-labelledby={titleId}
        wrapperClassName="z-[60]"
        className={site
          ? FRAME_LAYOUT
          : 'flex max-h-[min(84dvh,42rem)] w-[calc(100vw-1rem)] max-w-2xl flex-col overflow-hidden'}
      >
        {site
          ? <CpolarSiteFrame site={site} titleId={titleId} onBack={() => setSite(undefined)} onClose={() => changeOpen(false)} />
          : <CpolarSitesDirectory titleId={titleId} query={query} onQuery={changeQuery} onSelect={setSite}
            onClose={() => changeOpen(false)} toggledFolders={toggledFolders} onToggleFolder={toggleFolder} />}
      </DialogContent>
    </Dialog>
  );
}
