import { useState } from 'react';

import { cn } from '@/shared/utils';

const AGENT_PROMPTS = [
  {
    id: 'zotero-research-assistant',
    zh: { name: 'Zotero 文献智能体', description: '查文献和批注，核对原文，整理带页码的笔记。',
      prompt: '用 $zotero-research-assistant 处理本次任务。先查 Zotero 中的论文、标签和已有批注，再核对 PDF 原文。给出带原文页码的中文笔记，按我明确要求的范围同步云端，并回读核对。' },
    en: { name: 'Zotero Library Assistant', description: 'Find papers and annotations, then keep page-linked reading notes.',
      prompt: 'Use $zotero-research-assistant for this task. Find papers, tags and annotations in Zotero, verify the PDF passages, and produce page-linked notes. Sync only the changes I request and verify them by reading them back.' },
  },
  {
    id: 'industrial-literature-agent',
    zh: { name: '工业过程文献综述智能体', description: '核对工业数据语义化、操作学习与规程发现的研究证据。',
      prompt: '用 $industrial-literature-agent 回答本次研究问题。分轮检索并核对论文正文，对比问题定义、方法、数据、验证和局限。标出原文出处，以及哪些做法可迁移到本课题。' },
    en: { name: 'Industrial Literature Review Agent', description: 'Review evidence on industrial data semantics, operation learning and procedure discovery.',
      prompt: 'Use $industrial-literature-agent for this question. Search and verify primary papers iteratively. Compare the research problem, methods, data, validation and limitations. Cite the relevant passages and assess transfer to this project.' },
  },
  {
    id: 'problem_method_researcher',
    zh: { name: '问题—方法研究员', description: '分析机理、比较跨学科方法，设计可检验的实验。',
      prompt: '按空分课题的 problem_method_researcher 角色处理本次问题。读取项目里的角色定义，明确问题和竞争解释，核对可迁移的研究方法，并给出能区分解释的最小实验及其证据要求。' },
    en: { name: 'Problem and Method Researcher', description: 'Analyze mechanisms, compare methods and design discriminating experiments.',
      prompt: 'Use the air-separation project role problem_method_researcher for this question. Read the role definition, identify competing explanations, verify relevant methods and propose the smallest experiment that could distinguish between them.' },
  },
  {
    id: 'research_tool_orchestrator',
    zh: { name: '科研工具调度员', description: '选择并调用科研工具，回收可复核结果。',
      prompt: '按空分课题的 research_tool_orchestrator 角色处理本次任务。读取项目里的角色定义，选择适用的检索或实验工具，在已授权范围内执行，返回实际输出、复现入口和未解决的问题。' },
    en: { name: 'Research Tool Orchestrator', description: 'Select and run research tools and return verifiable results.',
      prompt: 'Use the air-separation project role research_tool_orchestrator for this task. Read the role definition, choose a suitable tool, run it within the authorized scope and return the actual output, reproduction entry point and open issues.' },
  },
  {
    id: 'keyanlun_researcher',
    zh: { name: '《科研论》研究员', description: '从《科研论》原文查找选题、写作与项目申请的方法。',
      prompt: '按空分课题里的 keyanlun_researcher 角色回答本次问题。先查《科研论》知识库和可核对的原文，再结合我的任务给出可执行做法，附来源。' },
    en: { name: 'Keyanlun Research Assistant', description: 'Find source-backed advice on research, writing and proposals.',
      prompt: 'Use the air-separation project role keyanlun_researcher for this question. Check the Keyanlun knowledge base and original passages, then offer actionable guidance for my task with source links.' },
  },
  {
    id: 'airsep-research',
    zh: { name: '空分变负荷研究助手', description: '核对 DCS 位号、SOP、历史曲线和操作模式。',
      prompt: '用 $airsep-research 处理本次空分变负荷研究任务。先核对数据、工况和 SOP，再说明历史曲线支持的结论、待核假设及最小验证步骤。' },
    en: { name: 'Air-Separation Research Assistant', description: 'Check DCS tags, SOPs, historical trends and operating patterns.',
      prompt: 'Use $airsep-research for this air-separation load-change task. Verify the data, operating conditions and SOPs, then report supported observations, open hypotheses and minimal validation steps.' },
  },
  {
    id: 'xu-zuhua-research-assistant',
    zh: { name: '徐祖华方向科研助手', description: '结合公开成果讨论工业控制、空分供气和故障诊断。',
      prompt: '用 $xu-zuhua-research-assistant 回答本次问题。以徐祖华教授的公开成果和核实的论文为依据，说明与本课题的联系、能检验的研究问题及原文出处。' },
    en: { name: 'Zuhua Xu Research Assistant', description: 'Explore industrial control, air separation and diagnostics using public research.',
      prompt: 'Use $xu-zuhua-research-assistant for this question. Ground your response in Professor Zuhua Xu’s public work and verified papers. Identify the connection to my project and testable research questions, with citations.' },
  },
  {
    id: 'zhao-chunhui-research-assistant',
    zh: { name: '赵春晖方向科研助手', description: '基于公开成果做论文导读、方向比较和申请准备。',
      prompt: '用 $zhao-chunhui-research-assistant 处理本次问题。核对赵春晖教授的公开资料和论文，结合我的需求梳理研究方向、代表作与可开展的下一步工作。' },
    en: { name: 'Chunhui Zhao Research Assistant', description: 'Read papers, compare research directions and prepare applications.',
      prompt: 'Use $zhao-chunhui-research-assistant for this task. Verify Professor Chunhui Zhao’s public materials and papers, then identify relevant research directions, representative work and next steps for my needs.' },
  },
];

/** Lets ComposerPromptLibrary browse and insert the research team's agent prompts. */
export function AgentPromptPicker({ language, onInsert }: { language: 'en' | 'zh'; onInsert: (text: string) => void }) {
  // Search covers the role name, identifier and the research topics it handles.
  const [query, setQuery] = useState('');
  // Keep the selected role's instructions visible while comparing entries.
  const [selectedId, setSelectedId] = useState<string | null>(null);
  const english = language === 'en';
  const terms = query.trim().toLowerCase().split(/\s+/).filter(Boolean);
  const matches = AGENT_PROMPTS.filter(({ id, en, zh }) => {
    const searchText = `${id} ${en.name} ${en.description} ${zh.name} ${zh.description}`.toLowerCase();
    return terms.every((term) => searchText.includes(term));
  });
  const selected = matches.find(({ id }) => id === selectedId) ?? matches[0];

  return (
    <>
      <input type="search" value={query} onChange={(event) => setQuery(event.target.value)}
        aria-label={english ? 'Search agents' : '搜索智能体'}
        placeholder={english ? 'Search by name or topic' : '搜索名称或研究方向'}
        className="mb-3 h-10 w-full rounded-lg border border-border bg-background px-3 text-base placeholder:text-muted-foreground focus-visible:outline focus-visible:outline-2 focus-visible:outline-ring" />
      {selected ? (
        <div className="grid min-w-0 gap-3 sm:grid-cols-[minmax(0,12rem)_minmax(0,1fr)]">
          <div role="group" aria-label={english ? 'Agents' : '智能体列表'}
            className="max-h-40 space-y-1 overflow-y-auto sm:max-h-80">
            {matches.map((agent) => (
              <button key={agent.id} type="button" aria-pressed={agent.id === selected.id}
                onClick={() => setSelectedId(agent.id)}
                className={cn('block min-h-10 w-full rounded-md px-3 py-2 text-left text-sm hover:bg-muted focus-visible:outline focus-visible:outline-2',
                  agent.id === selected.id && 'bg-accent font-medium text-accent-foreground')}>
                {agent[language].name}
              </button>
            ))}
          </div>
          <div className="min-w-0 rounded-lg border border-border p-3">
            <h3 className="text-sm font-semibold">{selected[language].name}</h3>
            <p className="mt-1 text-xs leading-relaxed text-muted-foreground">{selected[language].description}</p>
            <p className="mt-3 break-words rounded-md bg-muted/50 p-3 text-sm leading-relaxed">{selected[language].prompt}</p>
            <button type="button" onClick={() => onInsert(`${selected[language].prompt}\n\n`)}
              className="mt-3 min-h-10 w-full rounded-md bg-primary px-3 text-sm font-medium text-primary-foreground hover:bg-primary/90">
              {english ? 'Insert into draft' : '插入草稿'}
            </button>
          </div>
        </div>
      ) : <p role="status" className="text-sm text-muted-foreground">{english ? 'No matching agents' : '没有匹配的智能体'}</p>}
    </>
  );
}
