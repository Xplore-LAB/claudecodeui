import type { ChatMessage } from '@/shared/types';

// One bounded suggestion per draft. Every provider receives exactly the same visible addition.
export const RESEARCH_HINTS = {
  general: { zh: '普通任务 · 不追加', en: 'General · no addition', cnText: '', enText: '' },
  review: {
    zh: '文献综述', en: 'Literature review',
    cnText: '请对照最相关的原始研究，比较问题定义、方法假设和证据，标明出处。',
    enText: 'Compare the closest papers by problem, assumptions and evidence. Cite verifiable sources.',
  },
  question: {
    zh: '科学问题与机制', en: 'Research question',
    cnText: '请从现象中提炼可检验的问题，说明哪些观察能区分不同解释。',
    enText: 'Frame a testable question and identify observations that distinguish competing explanations.',
  },
  design: {
    zh: '研究设计', en: 'Study design',
    cnText: '请明确待检验的假设、可观测量、公平对照，以及什么结果会推翻假设。',
    enText: 'Specify the hypothesis, observables, fair comparisons and what would falsify it.',
  },
  evidence: {
    zh: '结果解释与评审', en: 'Evidence and review',
    cnText: '请区分观察结果与推断，指出证据支持到哪一步，还有哪些解释尚未排除。',
    enText: 'Separate observations from inferences. State what the evidence supports and which alternatives remain.',
  },
  writing: {
    zh: '论文写作', en: 'Academic writing',
    cnText: '请沿用领域术语，让论断与证据强度一致，保留原有条件、引文和不确定性。',
    enText: 'Use field terminology, match claims to the evidence, and retain qualifications, citations and uncertainty.',
  },
};

export type DraftFocus = keyof typeof RESEARCH_HINTS;

function inferFocus(text: string, suggested?: unknown): DraftFocus {
  const limited = /^[!/]|(?:不要|不用|别|不必)(?:再)?(?:加提示|补充|扩展|加科研)|不加提示|只(?:需|要)?(?:翻译|润色|排版|改错)|\b(?:just translate|only proofread|no extra prompts?)\b/i;
  const fileTask = /(?:下载|归档|重命名|改名|移动|打包|排版).{0,16}(?:论文|文献|pdf)|(?:论文|文献|pdf).{0,16}(?:归档|重命名|改名|移到|打包|排版)|\b(?:rename|archive|download)\b/i;
  if (limited.test(text) || fileTask.test(text)) return 'general';
  if (typeof suggested === 'string' && Object.prototype.hasOwnProperty.call(RESEARCH_HINTS, suggested)) {
    return suggested as DraftFocus;
  }
  if (/评审|审稿|实验结果|因果关系|(?:评价|评估).{0,10}(?:论文|综述)|\b(?:peer review|experimental results)\b/i.test(text)) return 'evidence';
  if (/实验设计|设计.{0,8}实验|消融实验|对照实验|\b(?:ablation|experiment design)\b/i.test(text)) return 'design';
  if (/科学问题|研究问题|可证伪|研究假设|\bresearch question\b/i.test(text)) return 'question';
  if (/文献综述|研究现状|相关工作|精读.{0,12}(?:文献|论文)|\b(?:literature review|related work)\b/i.test(text)) return 'review';
  if (/论文(?:写作|摘要|引言|正文)|\bmanuscript\b/i.test(text)) return 'writing';
  return 'general';
}

/** Select a suggestion locally, using just the last user turn for explicit continuations. Never transmit history. */
export function suggestDraftFocus(draft: string, suggested?: unknown, messages?: ChatMessage[]): DraftFocus {
  const text = draft.trim();
  if (Object.values(RESEARCH_HINTS).some(hint => hint.cnText && (text.includes(hint.cnText) || text.includes(hint.enText)))) return 'general';
  if (/^(?:继续|接着来|接着说|再深入一点|continue|go on)[.。！!，,、\s]*$/i.test(text)) {
    const last = messages?.slice(-32).reverse().find(row => row.type === 'user' && !row.isToolUse);
    const previous = (last?.displayText || last?.content || '').slice(0, 480);
    const existing = Object.entries(RESEARCH_HINTS).find(([, item]) =>
      item.cnText && (previous.includes(item.cnText) || previous.includes(item.enText)));
    return existing ? existing[0] as DraftFocus : inferFocus(previous);
  }
  return inferFocus(text, suggested);
}
