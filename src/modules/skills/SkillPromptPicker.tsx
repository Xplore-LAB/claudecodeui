import { useEffect, useState } from 'react';

import { api } from '@/shared/api';
import type { LLMProvider, ProviderSkill, SkillsScope } from '@/shared/types';
import { cn } from '@/shared/utils';

const SCOPE_LABELS: Record<SkillsScope, { en: string; zh: string }> = {
  repo: { en: 'Workspace', zh: '工作区' },
  project: { en: 'Workspace', zh: '工作区' },
  user: { en: 'Personal', zh: '个人' },
  plugin: { en: 'Plugin', zh: '插件' },
  admin: { en: 'Managed', zh: '管理员' },
  system: { en: 'Built-in', zh: '内置' },
};

const PROVIDER_LABELS: Record<LLMProvider, string> = {
  claude: 'Claude Code', codex: 'Codex', cursor: 'Cursor', opencode: 'OpenCode', acp: 'ACP',
};

const CHINESE_SKILL_SUMMARIES: Readonly<Record<string, string>> = Object.freeze({
  'academic-figure': '用 Python 或 R 改进数据驱动的科研图表，兼顾表达、质量和可复现性。',
  'academic-research-suite': '按科研阶段辅助检索综述、论文写作、审稿和实验设计。',
  'agent-memory-reproduction': '按论文和作者代码复现大模型智能体的记忆实验，并核对结果。',
  'airsep-research': '研究空分变负荷过程，核对 DCS 数据、操作规程和历史曲线。',
  'anti-defensive-writing-en': '润色英文论文，突出有证据支撑的贡献，梳理实验论证和审稿回复。',
  'brainstorming-research-ideas': '用结构化方法探索科研选题、筛选想法并明确研究切口。',
  'citation-management': '查找文献、核对引用信息并生成 BibTeX 参考文献。',
  'citecargo': '通过 DOI 或完整引用下载并核验论文 PDF，按需归档到 Zotero。',
  'create-statusline': '制作并启用 Codex 命令行底部的自定义状态栏。',
  'experimental-design': '在采集数据前设计实验，安排对照、随机化、分组和重复。',
  'hypothesis-generation': '把观察和初步结果转成可检验假设，并设计能区分不同解释的测量。',
  'imagegen': '根据描述生成图片，或按要求编辑、重绘已有图片。',
  'industrial-literature-agent': '检索并核对工业数据语义化、操作学习与规程挖掘的论文原文。',
  'kimi-webbridge': '通过用户已登录的浏览器读取网页、操作页面并截图。',
  'lark-event': '订阅并处理飞书实时事件，例如消息、审批、任务和会议更新。',
  'lark-shared': '配置飞书 CLI 的登录、身份与访问权限，诊断授权问题。',
  'literature-review': '开展文献综述与筛选，记录检索范围，综合证据并核对引用。',
  'mamba-architecture': '理解 Mamba 状态空间模型的结构、长序列能力与实现。',
  'nature-academic-search': '跨来源检索文献、核实引文和管理参考文献。',
  'nature-citation': '查找并核对支持论文观点的 Nature 系列和 Cell、Science 论文。',
  'nature-data': '撰写或核查论文的数据与代码可用性声明。',
  'nature-downloader': '通过开放获取或获授权的机构访问途径获取论文全文。',
  'nature-figure': '制作、修改或审校论文配图和多面板科研图。',
  'nature-image2ppt': '把截图或图片型演示文稿重建成元素可编辑的 PPT。',
  'nature-literature-pipeline': '串联文献检索、评分、精读、投递和归档。',
  'nature-paper-card': '把单篇论文拆成精读卡片，记录方法、证据、局限和研究想法。',
  'nature-paper-to-patent': '根据论文或发明材料起草中文专利技术交底书。',
  'nature-paper-xray': '精读单篇论文，追溯方法设计、公式推导与实验依据。',
  'nature-paper2ppt': '把论文和阅读笔记做成中文汇报幻灯片，配图并添加讲稿备注。',
  'nature-polishing': '润色、翻译或精简已有学术文本，保留术语和证据边界。',
  'nature-reader': '制作与原文、图表和公式对齐的中英对照论文阅读稿。',
  'nature-response': '根据审稿意见起草或核查逐点回复、返修信和修改稿。',
  'nature-reviewer': '模拟投稿前审稿，检查研究价值、方法有效性和主要问题。',
  'nature-shared': '为 Nature 系列技能提供期刊格式和通用参考资料。',
  'nature-statistics': '审查论文中的样本单位、重复、统计检验、不确定性和图注。',
  'nature-writing': '根据已有研究证据起草或重组学术论文及投稿材料。',
  'openai-docs': '查阅 OpenAI 官方文档，解答 Codex、ChatGPT 和 API 的使用问题。',
  'researchwrite': '根据已有证据起草、修改或审查研究计划、开题报告及项目申请书。',
  'reverse-engineer-anything': '使用 REA 分析已经发布的程序、应用、固件和运行行为。',
  'review-agent': '只读审查指定代码变更，列出可采取行动的问题。',
  'scientific-critical-thinking': '检查科研论证的证据质量、偏差、混杂因素和结论适用范围。',
  'sentence-transformers': '生成文本、图像等内容的向量，用于语义搜索、聚类和相似度计算。',
  'skill-creator': '创建或更新 Codex 技能，组织使用说明和配套资源。',
  'skill-installer': '从技能目录或 Git 仓库安装可用技能。',
  'zotero-research-assistant': '管理 Zotero 文献、读原文做笔记，并同步标签和 PDF 批注。',
});

const ORIGIN_OPTIONS = [
  { id: 'all', en: 'All', zh: '全部' },
  { id: 'local', en: 'Made by us', zh: '我们制作' },
  { id: 'external', en: 'External', zh: '外部来源' },
  { id: 'system', en: 'Built-in', zh: '系统内置' },
  { id: 'unknown', en: 'Unverified', zh: '来源待核实' },
] as const;

type SkillOrigin = Exclude<(typeof ORIGIN_OPTIONS)[number]['id'], 'all'>;

// The local audit identifies individual installations. Reused command names and
// installation scopes alone cannot establish who created a skill.
const LOCAL_CODEX_SKILLS = new Set([
  'citecargo', 'conference-archive', 'literature-framework-evolution', 'research-figure',
  'shen-paper-writing', 'wechat-article-proxy', 'xpert-workflow', 'xu-zuhua-research-assistant',
  'zhao-chunhui-research-assistant', 'zotero-research-assistant',
]);

const EXTERNAL_CODEX_SKILLS: Record<string, string> = {
  'academic-figure': 'HututuWorks',
  'academic-research-suite': 'ARS-Codex',
  'anti-defensive-writing': 'Adkid-Zephyr',
  'anti-defensive-writing-en': 'Adkid-Zephyr',
  'brainstorming-research-ideas': 'Orchestra Research',
  'citation-management': 'K-Dense',
  'experimental-design': 'K-Dense',
  'hypothesis-generation': 'K-Dense',
  'kimi-webbridge': 'Kimi',
  'literature-review': 'K-Dense',
  'mamba-architecture': 'Orchestra Research',
  'paper-search-easyscholar': 'Paper Search MCP',
  'scientific-critical-thinking': 'K-Dense',
  'sentence-transformers': 'Orchestra Research',
  'thesis-figure-skill': '0xE1337',
  'tikz-figure-code': 'thesis-figure-skill',
};

const NATURE_SKILLS = new Set([
  'nature-academic-search', 'nature-citation', 'nature-data', 'nature-downloader',
  'nature-experiment-log', 'nature-figure', 'nature-image2ppt', 'nature-literature-pipeline',
  'nature-paper-card', 'nature-paper-to-patent', 'nature-paper-trans', 'nature-paper-xray',
  'nature-paper2ppt', 'nature-polishing', 'nature-reader', 'nature-ref-verifier',
  'nature-response', 'nature-reviewer', 'nature-shared', 'nature-social-science',
  'nature-statistics', 'nature-writing', 'researchwrite',
]);

const LARK_SKILLS = new Set([
  'lark-approval', 'lark-apps', 'lark-attendance', 'lark-base', 'lark-calendar', 'lark-contact',
  'lark-doc', 'lark-drive', 'lark-event', 'lark-im', 'lark-mail', 'lark-markdown', 'lark-meeting',
  'lark-minutes', 'lark-note', 'lark-okr', 'lark-openapi-explorer', 'lark-shared', 'lark-sheets',
  'lark-skill-maker', 'lark-slides', 'lark-task', 'lark-vc', 'lark-vc-agent', 'lark-whiteboard',
  'lark-wiki', 'lark-workflow-meeting-summary', 'lark-workflow-standup-report',
]);

function resolveSkillOrigin(skill: ProviderSkill): { origin: SkillOrigin; source?: string } {
  const { name, scope } = skill;
  const path = (skill.sourcePath ?? '').replace(/\\/g, '/');
  if (scope === 'system') return { origin: 'system' };
  if ((scope === 'repo' || scope === 'project') &&
      (name === 'airsep-research' || name === 'industrial-literature-agent') &&
      path.endsWith(`/paper_industry_ai/.agents/skills/${name}/SKILL.md`)) {
    return { origin: 'local' };
  }
  if (scope !== 'user') return { origin: 'unknown' };
  if (path.endsWith(`/.agents/skills/${name}/SKILL.md`)) {
    if (LARK_SKILLS.has(name)) return { origin: 'external', source: 'Lark CLI' };
    if (name === 'reverse-engineer-anything') return { origin: 'external', source: 'REA' };
  }
  const directory = name === 'researchwrite' ? 'nature-proposal-writer' : name === 'mamba-architecture' ? 'mamba' : name;
  if (path.endsWith(`/.codex/skills/${directory}/SKILL.md`)) {
    if (LOCAL_CODEX_SKILLS.has(name)) return { origin: 'local' };
    if (NATURE_SKILLS.has(name)) return { origin: 'external', source: 'Nature Skills' };
    if (Object.prototype.hasOwnProperty.call(EXTERNAL_CODEX_SKILLS, name)) {
      return { origin: 'external', source: EXTERNAL_CODEX_SKILLS[name] };
    }
  }
  return { origin: 'unknown' };
}

/** Lists skills available to the current composer in the plugins module's prompt library. */
export function SkillPromptPicker({ language, provider, workspacePath, onInsert }: {
  language: 'en' | 'zh';
  provider: LLMProvider;
  workspacePath?: string;
  onInsert: (text: string) => void;
}) {
  // Null keeps the loading state distinct from an empty successful response or a failed request.
  const [result, setResult] = useState<ProviderSkill[] | 'failed' | null>(null);
  // The query narrows both command names and skill descriptions.
  const [query, setQuery] = useState('');
  // The origin filter combines with text search while the user explores the catalog.
  const [originFilter, setOriginFilter] = useState<SkillOrigin | 'all'>('all');
  // The selected command keeps its description visible until the search filters it out.
  const [selectedCommand, setSelectedCommand] = useState<string | null>(null);
  const english = language === 'en';

  useEffect(() => {
    const controller = new AbortController();
    void api.providers.skills(provider, { workspacePath, signal: controller.signal }).then(async (response) => {
      if (!response.ok) throw new Error('Skills request failed');
      const { data } = await response.json() as { data?: { skills: ProviderSkill[] } };
      if (!Array.isArray(data?.skills)) throw new Error('Skills response is missing the catalog');
      // Keep the first definition the provider gives for a command, including workspace overrides.
      const byCommand = new Map<string, ProviderSkill>();
      for (const skill of data.skills) {
        if (skill.command && !byCommand.has(skill.command)) byCommand.set(skill.command, skill);
      }
      if (!controller.signal.aborted) setResult([...byCommand.values()]);
    }).catch(() => {
      if (!controller.signal.aborted) setResult('failed');
    });
    return () => controller.abort();
  }, [provider, workspacePath]);

  const terms = query.trim().toLowerCase().split(/\s+/).filter(Boolean);
  const catalog = Array.isArray(result) ? result.map((skill) => {
    const original = skill.description?.trim() ?? '';
    const chinese = Object.prototype.hasOwnProperty.call(CHINESE_SKILL_SUMMARIES, skill.name)
      ? CHINESE_SKILL_SUMMARIES[skill.name]
      : /[\u3400-\u9fff]/.test(original) ? original : '';
    const description = english ? original : chinese;
    const summary = english ? description : description.match(/^[^。！？\n]+[。！？]?/)?.[0] ?? description;
    return { skill, original, description, summary, chinese, ...resolveSkillOrigin(skill) };
  }) : [];
  const matches = catalog.filter(({ skill, origin, source, original, chinese }) => {
    if (originFilter !== 'all' && origin !== originFilter) return false;
    const searchText = `${skill.command} ${skill.name} ${original} ${chinese} ${skill.pluginName ?? ''} ${source ?? ''}`.toLowerCase();
    return terms.every((term) => searchText.includes(term));
  });
  const selected = matches.find(({ skill }) => skill.command === selectedCommand) ?? matches[0];
  const originLabel = (origin: SkillOrigin) => ORIGIN_OPTIONS.find((option) => option.id === origin)?.[language];
  const status = result === null ? (english ? 'Loading skills…' : '正在加载技能…')
    : result === 'failed' ? (english ? 'Could not load skills. Reopen the library to retry.' : '技能加载失败，重新打开可重试。')
      : result.length === 0 ? (english ? 'No skills available for this provider.' : '当前引擎没有可用技能。')
        : (english ? 'No matching skills.' : '没有匹配的技能。');

  return (
    <>
      <p className="mb-2 text-xs text-muted-foreground">
        {PROVIDER_LABELS[provider]}
        {Array.isArray(result) && (english ? ` · ${result.length} skills` : ` · ${result.length} 项技能`)}
      </p>
      <input type="search" value={query} onChange={(event) => setQuery(event.target.value)}
        aria-label={english ? 'Search skills' : '搜索技能'}
        placeholder={english ? 'Search skill names or descriptions' : '搜索名称或用途'}
        className="mb-3 h-10 w-full rounded-lg border border-border bg-background px-3 text-base placeholder:text-muted-foreground focus-visible:outline focus-visible:outline-2 focus-visible:outline-ring" />
      {catalog.length > 0 && (
        <div role="group" aria-label={english ? 'Skill origins' : '技能来源'} className="mb-3 flex flex-wrap gap-1.5">
          {ORIGIN_OPTIONS.map((option) => {
            const count = option.id === 'all' ? catalog.length : catalog.filter(({ origin }) => origin === option.id).length;
            return (
              <button key={option.id} type="button" aria-pressed={originFilter === option.id}
                onClick={() => { setOriginFilter(option.id); setSelectedCommand(null); }}
                className={cn('min-h-8 rounded-full border border-border px-2 text-xs hover:bg-muted focus-visible:outline focus-visible:outline-2',
                  originFilter === option.id && 'border-primary/25 bg-accent font-medium text-accent-foreground')}>
                {option[language]} <span className="tabular-nums">{count}</span>
              </button>
            );
          })}
        </div>
      )}
      {selected ? (
        <div className="grid min-w-0 gap-3 sm:grid-cols-[minmax(0,15rem)_minmax(0,1fr)]">
          <div role="group" aria-label={english ? 'Available skills' : '可用技能'} className="max-h-52 space-y-1 overflow-y-auto sm:max-h-80">
            {matches.map(({ skill, origin, summary }) => (
              <button key={skill.command} type="button" aria-label={skill.command}
                aria-description={[summary, originLabel(origin)].filter(Boolean).join(' ')}
                aria-pressed={skill.command === selected.skill.command}
                onClick={() => setSelectedCommand(skill.command)}
                className={cn('block min-h-10 w-full break-words rounded-md px-3 py-2 text-left hover:bg-muted focus-visible:outline focus-visible:outline-2',
                  skill.command === selected.skill.command && 'bg-accent text-accent-foreground')}>
                <span className="block font-mono text-xs">{skill.command}</span>
                {summary && <span className="mt-1 line-clamp-2 text-xs leading-relaxed">{summary}</span>}
                <span className={cn('mt-0.5 block text-xs text-muted-foreground', origin === 'local' && 'text-primary')}>
                  {originLabel(origin)}
                </span>
              </button>
            ))}
          </div>
          <div className="min-w-0 rounded-lg border border-border p-3">
            <h3 className="break-words font-mono text-sm font-semibold">{selected.skill.command}</h3>
            <p className="mt-1 text-xs font-medium">{[originLabel(selected.origin), selected.source].filter(Boolean).join(' · ')}</p>
            <p className="mt-1 text-xs text-muted-foreground">
              {selected.skill.pluginName || SCOPE_LABELS[selected.skill.scope]?.[language]}
            </p>
            {selected.description && <p className="mt-3 break-words text-sm leading-relaxed">{selected.description}</p>}
            {!english && selected.original && selected.original !== selected.description && (
              <details className="mt-2 text-xs text-muted-foreground">
                <summary className="min-h-7 cursor-pointer py-1">{selected.description ? '查看原文说明' : '暂无中文简介 · 查看原文'}</summary>
                <p className="mt-1 break-words text-sm leading-relaxed">{selected.original}</p>
              </details>
            )}
            <button type="button" onClick={() => onInsert(`${selected.skill.command} `)}
              className="mt-3 min-h-10 w-full rounded-md bg-primary px-3 text-sm font-medium text-primary-foreground hover:bg-primary/90">
              {english ? 'Insert into draft' : '插入草稿'}
            </button>
          </div>
        </div>
      ) : <p role={result === 'failed' ? 'alert' : 'status'} className="text-sm text-muted-foreground">{status}</p>}
    </>
  );
}
