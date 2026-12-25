import { expect, test } from 'vitest';

import { RESEARCH_HINTS, suggestDraftFocus } from '@/modules/chat/utils/draftResearch';

test.each([
  ['文献综述里，已有研究是怎么定义问题的？', 'review'],
  ['帮我把现象提炼成可证伪的科学问题', 'question'],
  ['怎么设计消融实验？', 'design'],
  ['先评价这个综述，不要动原稿', 'evidence'],
  ['实验结果说明记忆有效吗？', 'evidence'],
  ['修改论文摘要，保持证据范围', 'writing'],
  ['Please compare the related work', 'review'],
  ['Design an ablation', 'design'],
  ['下载论文 PDF，然后归档', 'general'],
  ['网站首页好慢，查下原因', 'general'],
  ['继续', 'general'],
  ['只润色论文摘要', 'general'],
  ['把文献综述改名', 'general'],
  ['帮我装一下论文管理工具', 'general'],
  ['Archive the manuscript', 'general'],
])('offline intent check %s', (draft, expected) => {
  expect(suggestDraftFocus(draft)).toBe(expected);
});

test('explicit limits outrank a label, malicious and repeated labels add nothing', () => {
  expect(suggestDraftFocus('把论文 PDF 重命名', 'writing')).toBe('general');
  expect(suggestDraftFocus('只翻译论文摘要', 'writing')).toBe('general');
  expect(suggestDraftFocus('先检查网络', '__proto__')).toBe('general');
  expect(suggestDraftFocus('论文摘要中有错别字', 'general')).toBe('general');
  for (const hint of Object.values(RESEARCH_HINTS)) {
    expect(suggestDraftFocus(hint.cnText)).toBe('general');
    expect(hint.cnText.length).toBeLessThanOrEqual(48);
    expect(hint.enText.length).toBeLessThanOrEqual(120);
  }
});
