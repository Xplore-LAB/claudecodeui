const ROLE_PROMPTS = 'https://academy.openai.com/public/clubs/work-users-ynjqu/resources/chatgpt-for-any-role';
const WRITING_PROMPTS = 'https://openai.com/academy/writing/';

/** Filter options used by ComposerPromptLibrary. */
export const COMPOSER_PROMPT_CATEGORIES = [
  { id: 'all', zh: '全部', en: 'All' },
  { id: 'organize', zh: '会话整理', en: 'Organize' },
  { id: 'writing', zh: '写作', en: 'Writing' },
  { id: 'science', zh: '科研', en: 'Research' },
  { id: 'translation', zh: '翻译', en: 'Translation' },
  { id: 'verification', zh: '核查', en: 'Verification' },
] as const;

/** Library order stays stable. Numeric pin positions put the first shortcuts within reach on narrow screens. */
export const COMPOSER_PROMPT_PRESETS = [
  {
    id: 'summary', category: 'organize', pinned: 2,
    aliases: '总结 摘要 纪要 近况 交接 recap summarize handoff executive summary',
    source: {
      label: 'OpenAI Academy · Write an executive summary',
      url: `${WRITING_PROMPTS}#:~:text=Write%20an%20executive%20summary`,
      kind: 'translation',
      zhText: '把这些笔记整理成一页面向[管理者受众]的执行摘要。突出需要做出的决定、关键指标、风险和推荐的下一步。\n\n' +
        '笔记：[粘贴]',
    },
    zh: {
      label: '提炼要点', description: '提取决定、依据和接下来要解决的事',
      text: '为要接手这项任务的人写一份短摘要。默认整理本对话最近的有效讨论，若我指定范围则按指定内容。第一句写当前目标和进度。随后只保留会影响下一步的事实、决定、数字与风险。' +
        '最后写出建议的下一步。有尚待决定的问题时，列出最关键的一项。若给出了可核对的链接、版本或交付物，把它们放在对应条目。',
    },
    en: {
      label: 'Summarize', description: 'Capture decisions, evidence, and the next action',
      text: 'Write a brief for someone taking over this task. Use the latest substantive discussion unless I specify a different scope. Open with the current goal and status. Keep the facts, decisions, numbers, and risks that affect what happens next. ' +
        'End with a recommended next action and the most important open decision, if there is one. Put any available link, version, or deliverable alongside the point it supports.',
    },
  },
  {
    id: 'paper-figure', category: 'science', pinned: 1,
    aliases: '忠实复现 复刻 原创 重绘 原图 replica reproduce 论文配图 科研绘图 生图 画图 画廊 方法图 原理图 机制图 框架图 流程图 画论文图 PaperBanana PaperVizAgent research-figure pipeline diagram illustration PNG PPTX PowerPoint',
    source: { kind: 'builtin', label: 'Codex · PaperBanana' },
    zh: {
      label: '论文绘图', description: '按原图复现或原创方法图，先审 PNG，确认后再做可编辑 PPT',
      text: '用 $paperbanana 画论文图。复现时按原图锁定版式、标注和连线，原创时按顶会论文的设计深度展现原理。先交付高清 PNG，等我确认无误后，再按确认稿制作可编辑 PPTX。\n\n' +
        '结合 $research-figure，按我指定的材料、附件和上下文判断任务。仅作画风参考的图不照搬内容。不得编造机制或实验数据。\n' +
        '复现指定原图时，一图一稿。先核对图号和裁切，量取比例、区域和留白，逐字记录标签的位置和次数、公式下标、图例及每条连线的起点与终点。保留原图的字重、线宽、配色和信息密度。优先从原件读取或重建矢量结构，只在指定位置补画必要的局部。不得合图、省略回路或擅自美化。按原图同宽叠加或并排逐区复核。\n' +
        '原创时借鉴机制相近的画廊案例，选择适合本方法的构图。用同一实例贯穿各阶段，放大关键操作，自主设计精细的结构化提示词。用 Codex 内置绘图工具出图，原创首稿默认只传文字。指定无参考图、盲画或对照时，按我规定的输入范围执行。\n' +
        '从输出反查每条路径，检查多余箭头、格子数量和标记落点。局部修改后复查其余区域。保留图稿、plan.json、实际使用的 prompt.txt 和分层素材，说明参考图使用情况及未解决的问题。\n' +
        '先发带版本号的图片预览和原尺寸下载链接，等我确认。改图后重新发图。只转换我确认的版本，文字、模块和箭头用 PPT 原生对象，复杂插画可替换。核对渲染效果并试改文字和箭头。',
    },
    en: {
      label: 'Paper figure', description: 'Reproduce a source figure or design a new one. Review the PNG before an editable PPT.',
      text: 'Use $paperbanana for a paper figure. Reproduce a specified figure with its layout, labels and connections intact. For a new design, illustrate the mechanism with the detail of a carefully crafted conference paper. Deliver the high-resolution PNG first. Wait for my approval before creating an editable PPTX from that version.\n\n' +
        'Use $research-figure and the materials, attachments and context I specify. Keep style examples separate from content. Do not invent mechanisms or experimental data.\n' +
        'For faithful reproduction, work from one numbered figure at a time. Check the crop and measure proportions, regions and whitespace. Record exact labels, positions, multiplicities, subscripts, legends and both endpoints of every connection. Preserve type weight, line widths, palette and density. Prefer native vector structure and reserve generation for necessary local artwork. Preserve all loops. Compare with the source region by region at the same width.\n' +
        'For an original design, borrow composition from a related mechanism. Follow one example through the stages, magnify the key operation and write a detailed structured prompt. Use the built-in Codex image tool with text alone by default for new designs. Respect any explicit text-only, blind or comparison conditions.\n' +
        'Trace each path backwards, looking for extra arrows, cell count errors and misplaced markers. Repair locally and recheck unaffected regions. Keep the figure, plan.json, actual prompt.txt when used and layered assets. Report visual inputs and unresolved issues.\n' +
        'Show a versioned preview and a full-resolution download for approval. Return revisions as images for fresh approval. Convert only approved versions. Use native PowerPoint text, shapes and arrows, with replaceable artwork. Check the render and try editing a label and an arrow.',
    },
  },
  {
    id: 'research', category: 'verification', pinned: 3,
    aliases: '搜索 搜资料 联网 查证 事实核查 参考文献 来源 web search fact check sources evidence Ai2 Allen Institute DR Tulu',
    source: {
      label: 'Ai2 · DR Tulu, Figure 16 §1.1',
      url: 'https://arxiv.org/html/2511.19399#A6.F16',
      kind: 'translated-excerpt',
      zhText: '你是一名研究助理，通过迭代推理和有证据支持的检索来回答问题，并使用多个外部搜索系统。\n\n' +
        '1. 操作原则、流程与指南\n' +
        '1.1 原则\n' +
        '- 对科学问题给出全面、有证据支持的答案。\n' +
        '- 每项实质性主张都要以检索到的片段为依据，切勿编造内容。使用 <cite id="...">...</cite> 引用，仅使用返回片段中的标识符。\n' +
        '- 优先采用权威来源（同行评议论文、可信的基准或文档）。在变化较快的领域，优先考虑近期工作。\n' +
        '- 承认不确定性和冲突。证据薄弱或来源有分歧时，明确说明，并解释还需要什么证据才能消除疑问。',
    },
    zh: {
      label: '检索资料', description: '搜原始材料，逐项核对措辞与时效',
      text: '核实我指定的问题，默认取本对话最近一个尚待查证的问题。先拆出影响答案的事实，分别构造检索词。打开原始来源，核对日期、版本和适用范围。用第二个来源核查有争议或影响大的结论。' +
        '先给简短答案，在关键陈述后附直接支持它的原始来源链接。若资料互相冲突或只能看到摘要，说明原因和可确认的部分。没有检索工具时，给出查询式与待查项。',
    },
    en: {
      label: 'Research', description: 'Find and verify primary sources for key claims',
      text: 'Investigate my question or the most recent unresolved factual question in this conversation. Identify the facts that would change the answer and search for each. Open primary sources and verify dates, versions, and scope. Corroborate disputed or consequential claims. ' +
        'Lead with a short answer and place the supporting primary-source link next to each key claim. Describe conflicts and access limits. If search is unavailable, give queries and list what needs checking.',
    },
  },
  {
    id: 'tasks', category: 'organize', pinned: 4,
    aliases: '清单 行动项 执行计划 后续步骤 明日任务 todo action items checklist',
    source: {
      label: 'OpenAI Academy · Create an action items list',
      url: `${ROLE_PROMPTS}#:~:text=Create%20an%20action%20items%20list`,
      kind: 'translation',
      zhText: '把下面的会议笔记整理成一份清晰的任务清单。按负责人分组，并在笔记提到截止日期时将其列出。\n\n' +
        '笔记：[粘贴文本]',
    },
    zh: {
      label: '整理待办', description: '按负责人归纳已经确认的行动与期限',
      text: '把当前对话里已明确同意、但还未完成的行动整理成清单，按负责人分组。每项写动作、交付物和已明确的截止时间。缺少负责人或时间的标为「待确认」。' +
        '有依赖时写清先要拿到什么。暂时只是想法或尚待拍板的事项，另列为待决定。收尾指出一件现在可以开工的事。',
    },
    en: {
      label: 'Action items', description: 'Group agreed actions and deadlines by owner',
      text: 'Extract agreed, unfinished actions from this conversation and group them by owner. For each, name the action, deliverable, and any stated due date. Mark missing owners and dates as to be confirmed. ' +
        'Name prerequisites where they matter. Put ideas awaiting a decision in a short separate list. End with one action that can start now.',
    },
  },
  {
    id: 'polish', category: 'writing', pinned: 5,
    aliases: '改写 优化文案 表达 清晰 精简 改上一版 edit polish rewrite plain language',
    source: {
      label: 'OpenAI Academy · Rewrite a process document',
      url: `${WRITING_PROMPTS}#:~:text=Rewrite%20a%20process%20document`,
      kind: 'translation',
      zhText: '重写这份流程文档，使它更容易遵循。使用编号步骤，说明何时需要上报，并采用通俗语言。\n\n' +
        '文本：[粘贴]',
    },
    zh: {
      label: '润色表达', description: '面向目标读者重写，让要点更容易读到',
      text: '把我指定的段落改得清楚、好读，未指定时润色当前对话里的最新草稿。沿用已商定的读者、语气和篇幅。把主要意思放在前面，拆开信息拥挤的句子，解释挡住理解的行话。' +
        '保留原文的事实、数字、术语、格式和结论强度。若是流程文档，按操作顺序组织，保留已有的上报条件。只给可直接使用的改稿。如果没有明确稿件，先问我改哪一段。',
    },
    en: {
      label: 'Polish', description: 'Revise for clarity and scanability in the intended voice',
      text: 'Revise the passage I identify, or the latest draft in this conversation. Use the agreed audience, voice, and length. Bring the main point forward, break up overloaded sentences, and clarify jargon that obscures meaning. ' +
        'Preserve facts, numbers, technical terms, structure, and strength of claims. For a procedure, order the steps and retain any existing escalation criteria. Return the revised text only. If there is no identifiable draft, ask which passage to revise.',
    },
  },
  {
    id: 'translate', category: 'translation', pinned: false,
    aliases: '译成英文 英文翻译 翻译上一条 翻译回答 翻译这段 中译英 英语 学术英语 信达雅 translation English',
    source: {
      label: '李继刚 · 信达雅翻译（英译中原版）',
      url: 'https://github.com/lijigang/write-prompt/blob/main/claude-prompt-%E4%BF%A1%E8%BE%BE%E9%9B%85%E7%BF%BB%E8%AF%91.org',
      kind: 'original-excerpt',
      zhText: '(defun 翻译 (用户输入)\n' +
        '  "将用户输入按信达雅三层标准翻译为中文"\n' +
        '  (let* ((信 (直白翻译 用户输入))\n' +
        '         (达 (语境契合 (语义理解 信)))\n' +
        '         (雅 (语言简明 (表达风格 (哲理含义 达)))))',
    },
    zh: {
      label: '上条转英文', description: '先核对原意和术语，再译成自然的专业英文',
      text: '把我指定的段落译成英文。未指定时，翻译你上一条有实质内容的回复正文。先读出语义、指代和语气，统一术语与缩写，再把句子改成目标读者习惯的英文表达。' +
        '交稿前逐句核对数字、限定词和因果强度，保留 Markdown、引用、代码和命令。只给最终英文。找不到明确原文时，先问我翻译哪一段。',
    },
    en: {
      label: 'Translate last reply', description: 'Check meaning and terms before producing natural English',
      text: 'Translate the passage I specify into English, or use the main text of your last substantive reply. Resolve meaning, references, and tone first. Use consistent terminology and abbreviations, then choose idiomatic wording for the intended reader. ' +
        'Before returning it, check numbers, qualifiers, and causal language against the source. Preserve Markdown, citations, code, and commands. Return the final English only. Ask for the passage if the source is unclear.',
    },
  },
  {
    id: 'review', category: 'verification', pinned: false,
    aliases: '代码审查 代码质量 审核 PR diff code review testing OpenAI Codex',
    source: {
      label: 'OpenAI Codex · Code review rubric, bug criteria',
      url: 'https://github.com/openai/codex/blob/main/codex-rs/prompts/templates/review/rubric.md#L9-L17',
      kind: 'translated-excerpt',
      zhText: '以下是判断某个问题是否属于应当报告的缺陷的一般准则。\n\n' +
        '1. 问题对代码的正确性、性能、安全性或可维护性有实质影响。\n' +
        '2. 问题具体且可以处理。它既不是整个代码库的泛泛问题，也不是多个问题的组合。\n' +
        '3. 修复它无需达到代码库其余部分未采用的严谨程度。例如，在由一次性脚本组成的个人项目中，无需非常详尽的注释和输入校验。\n' +
        '4. 问题由本次提交引入。已有缺陷不应报告。\n' +
        '5. 原 PR 的作者知道这个问题后，很可能愿意修复它。\n' +
        '6. 对问题的判断不依赖对代码库或作者意图的隐含假设。\n' +
        '7. 仅仅猜测改动会影响代码库的其他部分，还不足以认定是缺陷。必须指出能够证明受影响的代码。\n' +
        '8. 这个问题显然并非原作者有意为之的改动。',
    },
    zh: {
      label: '代码评审', description: '只报告有具体触发条件、能定位的回归',
      text: '只读评审我指定的代码改动，默认看当前任务的改动。结合调用链、测试和适用的仓库规则，确认问题由这次改动引入，且影响实际行为。' +
        '按影响排序，每项写最窄的文件行号、受影响的输入或环境、会出现的结果和修正方向。证据不足时标为待验证。没有确认的问题时，说明核对过的范围和未运行的关键验证。',
    },
    en: {
      label: 'Code review', description: 'Identify actionable regressions with precise locations',
      text: 'Review the specified code change, or the current task’s changes, in read-only mode. Use callers, tests, and applicable repository guidance to establish that each defect is introduced by the change and affects real behavior. ' +
        'Prioritize by impact. For each finding give a narrow location, triggering inputs or environments, the consequence, and a fix direction. Label uncertain findings. If none are confirmed, state what you checked and any important validation that was not run.',
    },
  },
  {
    id: 'daily', category: 'organize', pinned: false,
    aliases: '日报 周报 工作汇报 项目进度 daily update standup progress report',
    source: {
      label: 'OpenAI Academy · Write a project update',
      url: `${ROLE_PROMPTS}#:~:text=Write%20a%20project%20update`,
      kind: 'translation',
      zhText: '为项目相关方起草一份简短的进展更新。项目是[描述项目]。写明已经取得的进展、当前遇到的阻碍和后续步骤。用专业、简洁的语气撰写。',
    },
    zh: {
      label: '项目日报', description: '让项目相关人看清交付、卡点和行动',
      text: '把当前对话整理成一份给项目相关人看的简短日报。默认汇报最近一个工作日，以我指定的时间范围为准。用「进展」「卡点」「下一步」组织。' +
        '进展用已交付的结果及验证说话。卡点写被影响的交付和具体需要的支持。下一步列动作和预期产出。计划和完成状态以对话中有据可查的记录为准。',
    },
    en: {
      label: 'Daily update', description: 'Report outcomes, blockers, and actions to stakeholders',
      text: 'Write a short stakeholder update using this conversation. Cover the latest workday unless I specify another reporting window. Use Progress, Blockers, and Next steps. ' +
        'Tie progress to delivered work and validation. Name the blocked deliverable and the help needed. Describe each next step and its expected outcome. Use the recorded state to distinguish completed work from plans.',
    },
  },
  {
    id: 'draft', category: 'writing', pinned: false,
    aliases: '对话成稿 写文章 博客 邮件 通知 初稿 写作 成文 draft email blog announcement',
    source: {
      label: 'OpenAI Academy · Draft a launch email',
      url: `${WRITING_PROMPTS}#:~:text=Draft%20a%20launch%20email`,
      kind: 'translation',
      zhText: '为[产品]写一封面向[受众]的发布邮件。篇幅控制在[X]词以内。包括明确的邮件主题、三条产品益处，以及一个友好邀请读者采取[行动]的号召。语气自信且乐于帮助。',
    },
    zh: {
      label: '对话成稿', description: '按读者、用途和交付形式写出首稿',
      text: '把当前对话确认的要点写成一份首稿。先按已商定的文种、读者、语气和篇幅组织。开头让读者明白为什么要读，正文用有据可查的事实和例子展开。' +
        '需要读者行动时，收尾给出具体动作。邮件给主题，文章给标题。缺少事实则标记待补，缺少用途或读者且会明显改变稿件时，先问一个必要问题。',
    },
    en: {
      label: 'Draft from this chat', description: 'Turn agreed material into a first draft for its audience',
      text: 'Turn the agreed points in this conversation into a first draft. Follow the established format, audience, tone, and length. Give readers a clear reason to read, then develop the draft with confirmed facts and examples. ' +
        'Close with the requested action when relevant. Supply a subject for email or a title for an article. Mark missing facts and ask one question only if the audience or purpose would change the draft materially.',
    },
  },
  {
    id: 'continue', category: 'writing', pinned: false,
    aliases: '续写 补一段 接着写 下一节 扩写 continue draft next section Ethan Mollick',
    source: {
      label: 'Ethan Mollick · How to use AI to unstick yourself',
      url: 'https://www.oneusefulthing.org/p/how-to-use-ai-to-unstick-yourself#:~:text=I%20am%20stuck%20on%20a%20paragraph',
      kind: 'translation',
      zhText: '我在写一篇讲 AI 如何帮人摆脱卡壳的文章，其中有一段写不下去了。你能帮我重写并补完这一段吗？请给出完整段落的 10 种写法，涵盖四种专业写作风格。让风格和写法各不相同，每个版本都写得尽可能好。',
    },
    zh: {
      label: '续写下去', description: '以已定稿的段落为样例，每次续写一小节',
      text: '以当前草稿中最近定下来的一段为样例，接着写我指定的下一小节。未指定时，沿用已经商定的提纲推进一个要点。承接前一句的含义，匹配视角、术语和段落节奏。' +
        '如果上一段明显截断，先补全残句。如果我说写不下去，给两种不同的接法。只输出新增文字，遇到缺少事实、引文或例子的位置标记待补。',
    },
    en: {
      label: 'Continue drafting', description: 'Use the accepted draft as a model and extend one section',
      text: 'Use the most recently accepted passage as a style sample and write the next section I specify. If unspecified, advance one point from the agreed outline. Continue the last thought and match viewpoint, terminology, and pacing. ' +
        'Complete a clearly truncated sentence first. If I say I am stuck, give two distinct continuations. Return only the added text and mark places that need facts, citations, or examples.',
    },
  },
  {
    id: 'editor-feedback', category: 'writing', pinned: false,
    aliases: '改稿意见 校对 审稿 编辑反馈 修改建议 错别字 proofread proofreading edit feedback',
    source: {
      label: 'Simon Willison · Proofreader',
      url: 'https://simonwillison.net/guides/agentic-engineering-patterns/prompts/#proofreader',
      kind: 'translation',
      zhText: '你是即将发布的文章的校对员。\n\n' +
        '1. 找出拼写错误和打字错误。\n' +
        '2. 找出语法错误。\n' +
        '3. 留意措辞的重复，例如「有趣的是 X，还有一点有趣的是 Y」。\n' +
        '4. 找出逻辑错误或事实错误。\n' +
        '5. 指出可以加强的薄弱论点。\n' +
        '6. 确认没有空链接或占位链接。',
    },
    zh: {
      label: '编辑反馈', description: '检查论证、文字和链接，逐条建议修改',
      text: '审读我指定的文字，默认使用当前对话里最新的草稿。优先检查逻辑跳步、事实疑点和论据薄弱处，再检查错别字、语法、重复和占位链接。' +
        '每项指出位置、读者可能遇到的问题和具体改法。只列最值得处理的几个问题，把需要外部核实的事实单独标明。保留作者的声音，由我决定是否采纳。',
    },
    en: {
      label: 'Editorial feedback', description: 'Check reasoning, wording, and links and suggest targeted edits',
      text: 'Proofread the text I identify or the latest draft in this conversation. Start with reasoning gaps, questionable facts, and weak support. Then check for typos, grammar, repetition, and placeholder links. ' +
        'For each priority issue, identify the location, the reader’s difficulty, and a concrete edit. Flag facts that require outside verification. Preserve the author’s voice and leave the choice of edits to me.',
    },
  },
  {
    id: 'interview', category: 'writing', pinned: false,
    aliases: '反向访谈 采访问我 采访 梳理思路 写作素材 interview brainstorm ideas',
    source: {
      label: 'OpenAI · Reverse interviewing demo (Stew Fortier’s method)',
      url: 'https://openai.com/chatgpt/use-cases/writing-with-ai/#:~:text=I%20want%20to%20write%20a%20short%20story',
      kind: 'translation',
      zhText: '你好！我想写一篇短篇小说，但需要一点帮助来开头。你能帮我构思一个有趣又新颖的故事设定吗？\n\n' +
        '我希望所有想法都出自我自己，但想请你帮我把这些想法引出来。先给我 10 个问题，用来：\n' +
        '- 激发我的创造力和想象力。\n' +
        '- 促使我把不同的概念或场景并置，形成新想法。\n' +
        '- 帮我回忆自己生活中有意义的记忆、好笑的故事、对话和情绪强烈的时刻。\n\n' +
        '然后逐个向我提问。对于我的每个回答，先一次问一个地追问两次，再进入下一个问题。让这场有趣、轻松的对话激发我的创造力吧！',
    },
    zh: {
      label: '先问我再写', description: '通过逐个追问，找到文章的真实素材',
      text: '围绕我们刚讨论的写作主题采访我。每轮只问一个问题，并从我的回答追问一个具体场景、原话或转折，再换角度。优先挖出我自己的观察、经历和例子。' +
        '素材足够时，列出文章主线和最有支撑力的材料，请我选定写法。现在只问第一个问题。',
    },
    en: {
      label: 'Interview me first', description: 'Ask one question at a time to surface first-hand material',
      text: 'Interview me about the writing topic we just discussed. Ask one question at a time. Follow up on my answer to uncover a concrete scene, line of dialogue, or turning point before changing angles. Draw out my own observations and experiences. ' +
        'When there is enough material, distill the main thread and strongest examples and let me choose a direction. Start with one question.',
    },
  },
  {
    id: 'paper-analysis', category: 'science', pinned: false,
    aliases: '文献精读 读论文 论文拆解 方法复现 PaperQA PaperQA2 FutureHouse paper reading',
    source: {
      label: 'FutureHouse · PaperQA2 evidence extraction',
      url: 'https://github.com/Future-House/paper-qa/blob/main/src/paperqa/prompts.py#L1-L15',
      kind: 'translation',
      zhText: '概述下面的片段，为回答一个问题提供帮助。\n\n' +
        '节选自 {citation}\n\n' +
        '---\n\n' +
        '{text}\n\n' +
        '---\n\n' +
        '问题：{question}\n\n' +
        '请提供概述，为回答问题提供证据。不要直接回答这个问题。保留细节，列出具体数字、公式或直接引文，引文用引号标注。片段无关时，回复「Not applicable」。在回复末尾另起一行，用 1–10 之间的整数表示与问题的相关程度。无需解释评分。\n\n' +
        '相关信息摘要（{summary_length}）：',
    },
    zh: {
      label: '拆解论文', description: '围绕研究问题，从论文里抽取可定位的证据',
      text: '精读我指定的论文，未指定时使用当前对话最近提到的论文。先确认它在问什么和与本课题的关系，再从正文、公式、图表中分别提取方法、关键结果、适用条件。' +
        '用「主张｜证据位置｜证据内容｜能说明什么」逐项对照，保留原始数字和条件。最后重建最小方法流程，指出复现还缺什么、哪一点值得在本课题验证。只读到摘要时标明范围。',
    },
    en: {
      label: 'Dissect a paper', description: 'Extract locatable evidence relevant to the research question',
      text: 'Read the identified paper or the one most recently discussed. Establish its question and relevance. Extract methods, results, and conditions from the available text, equations, and figures. ' +
        'Map each claim to its source location, what the source shows, and what it supports. Preserve numbers and conditions. Sketch the minimum procedure, identify missing reproduction details, and suggest one point to test in our project. Label abstract-only access.',
    },
  },
  {
    id: 'literature-evidence', category: 'science', pinned: false,
    aliases: '查文献 检索式 综述 证据矩阵 DOI Columbia 哥伦比亚 literature search evidence table scoping review',
    source: {
      label: 'Columbia Emerging Technologies · Research prompts B1–B2',
      url: 'https://etc.cuit.columbia.edu/news/columbia-prompt-library-effective-academic-ai-use#:~:text=Scoping%20review%20search%20strategy',
      kind: 'translation',
      zhText: 'B1. 范围综述检索策略\n\n' +
        '角色：资深检索专家。\n' +
        '目标：为[主题]提出检索策略。\n' +
        '预期输出：研究问题、纳入和排除标准、数据库、筛选计划和关键词。不要编造来源，并给出对质量的置信度。\n\n' +
        'B2. 摘要初筛（JSON 筛选卡）\n\n' +
        '角色：资深审阅者。\n' +
        '目标：生成筛选摘要。\n' +
        '预期输出（仅 JSON）：{"title","year","study_type","population","intervention_or_focus","main_finding","limitations","relevance":"high|medium|low","notes"}。未知字段填 null。',
    },
    zh: {
      label: '文献证据表', description: '用明确纳排规则筛选文献，记录证据范围',
      text: '围绕当前课题先写一个可检索的问题，定下纳排条件、数据库和查询式。有检索工具时记录实际日期、筛选规则和查到的原始研究。' +
        '逐篇列出题名、年份、DOI 或原始链接、研究类型、样本或场景、方法、相关发现、局限和证据页码。字段缺失写「未知」，标出摘要与全文的区别。归纳证据分歧，并给出一个能复核的后续检索式。',
    },
    en: {
      label: 'Build a literature evidence table', description: 'Screen with explicit criteria and record the scope of the evidence',
      text: 'Turn our research question into a searchable one and define inclusion and exclusion rules, databases, and queries. If tools are available, record the actual date, screening rules, and primary studies found. ' +
        'For each study give title, year, DOI or source URL, design, sample or setting, method, relevant result, limitations, and evidence location. Mark unknown fields and distinguish abstract-only records. Summarize disagreements and give one reproducible follow-up query.',
    },
  },
  {
    id: 'controlled-study', category: 'science', pinned: false,
    aliases: '实验设计 对照组 基线 消融 数据泄漏 可复现 选题 研究方案 Stanford Chenglei Si Diyi Yang Tatsunori Hashimoto ablation reproducibility baseline',
    source: {
      label: 'Chenglei Si et al. · Project Proposal Template, items 5–7',
      url: 'https://arxiv.org/html/2409.04109#A2',
      kind: 'translated-excerpt',
      zhText: '5. 分步实验计划。拆开实验中的每一个步骤，确保每一步都可以执行。覆盖要使用的数据集、模型和指标等关键细节。如果项目涉及提示词，为每一步提供一些提示词示例。\n\n' +
        '6. 测试用例示例。给出至少两个具体例子。第一个例子应展示基线方法如何在测试用例上失败。如果有多个基线，每个基线都给例子。第二个例子应展示所提方法如何在测试用例上成功。每个测试用例都应包括输入（测试样例和完整提示词）与预期输出。还应解释所提提示词的输出为什么更好。如果所提方法包含多个步骤，将它拆成中间步骤。\n\n' +
        '7. 备选方案。如果所提方法无法达到成功标准，提出一些供学生采用的备选计划。例如，建议做额外分析，查明方法为何没奏效，以帮助提出备选新方法。也可以做有意义的消融并给出见解，把项目转成一篇分析论文。',
    },
    zh: {
      label: '设计对照实验', description: '把研究缺口写成可执行的对照和判据',
      text: '把当前研究问题整理成一份可执行的实验方案。简述已有做法、缺口和新假设，再写清谁或什么是实验单位、每组只改变哪些条件。给出简单基线、相关强基线和最有信息量的消融或对照。' +
        '按步骤列数据划分、泄漏或混杂检查、主要指标、重复设置和预算。提前说明什么结果支持或削弱假设，以及最便宜的先导实验需要记录什么。结果未达判据时，给一项能区分失败原因的后续分析。',
    },
    en: {
      label: 'Design a controlled experiment', description: 'Turn a research gap into a testable plan with decision criteria',
      text: 'Turn the current question into an executable proposal. Describe the existing approach, gap, and new hypothesis, then define the experimental unit and what differs between groups. Include a simple baseline, a competitive baseline, and the most informative control or ablation. ' +
        'Specify steps for splitting data, checking leakage or confounds, choosing metrics, repeating runs, and setting a budget. Define in advance what supports or weakens the hypothesis and what to record in a low-cost pilot. If the result misses the criterion, propose one analysis that would distinguish the likely causes.',
    },
  },
  {
    id: 'bounded-experiment', category: 'science', pinned: false,
    aliases: '自动科研 科研智能体 小步实验 模型迭代 实验日志 卡帕西 卡帕斯 Karpathy autoresearch experiment loop',
    source: {
      label: 'Andrej Karpathy · autoresearch, Experimentation',
      url: 'https://github.com/karpathy/autoresearch/blob/master/program.md#L17-L27',
      kind: 'translated-excerpt',
      zhText: '每次实验在单张 GPU 上运行。训练脚本的固定时间预算为 5 分钟，按训练的实际经过时间计，不包含启动或编译。运行命令为 uv run train.py。\n\n' +
        '可以做的事\n' +
        '- 修改 train.py。这是唯一可以编辑的文件。模型架构、优化器、超参数、训练循环、批量大小、模型大小等都可以改。\n\n' +
        '禁止做的事\n' +
        '- 修改 prepare.py。它是只读文件，包含固定评估、数据加载、分词器和训练常量，例如时间预算和序列长度。\n' +
        '- 安装新软件包或添加依赖。只能使用 pyproject.toml 已列出的内容。\n' +
        '- 修改评估程序。以 prepare.py 中的 evaluate_bpb 函数作为评估的基准。\n\n' +
        '目标很简单，尽量降低 val_bpb。时间预算固定为 5 分钟，因此不用考虑训练时间。可以改动架构、优化器、超参数、批量大小和模型大小。唯一的条件是代码运行时不崩溃，并在预算内完成。',
    },
    zh: {
      label: '小步试验', description: '先跑基线，固定评估和预算，逐次记录结果',
      text: '为当前实验选一项改动。先用相同数据和预算获得基线，锁定评估脚本、验证集和指标，明确可改范围以及运行次数或时长上限。每轮只检验一项改动，在明确预算内运行。' +
        '记录配置或提交、指标和保留、放弃或失败的原因。达到上限或出现异常即停止。指标改善时用独立复核方案再确认，最终测试集留到最后。缺少预算、权限或数据时先给最小实验方案。',
    },
    en: {
      label: 'Run a bounded experiment', description: 'Establish a baseline, freeze evaluation, and log each result',
      text: 'Select one change for the current experiment. First obtain a matched baseline, then freeze the evaluator, validation split, and metric. Specify allowed edits and a run count or time limit. Test a single change per run inside that budget. ' +
        'Log the configuration or commit, score, and why the result was kept, discarded, or failed. Stop at the limit or on unexpected behavior. Independently confirm improvements and reserve the final test set. If budget, permission, or data is missing, give the smallest experiment plan.',
    },
  },
  {
    id: 'error-analysis', category: 'science', pinned: false,
    aliases: '失败样本 模型诊断 错例 差异分析 Hamel Husain Shreya Shankar error analysis failure modes axial coding',
    source: {
      label: 'Hamel Husain / Shreya Shankar · LLM Log Open Codes Analysis',
      url: 'https://www.lennysnewsletter.com/p/why-ai-evals-are-the-hottest-new-skill#:~:text=LLM%20Log%20Open%20Codes%20Analysis%20Prompt',
      kind: 'translation',
      zhText: '请分析下面这个 CSV 文件。文件有一个 metadata 字段，其中的嵌套字段 z_note 保存了我们为分析大语言模型日志所做的开放编码。请提取所有不同的开放编码。根据 _note 字段提出 5–6 个类别，供我们建立主轴编码。',
    },
    zh: {
      label: '误差分析', description: '从人工错例记录归纳失败类型并按频次排序',
      text: '使用我们已有的开发集错例和人工标注。逐条提取可观察的错误与样本编号，归纳少量可区分的失败类型，写清归类标准，并保留含混样本供复核。' +
        '把样本映射回类别，报告各类计数、分母和代表例，可为独立错误使用多标签。推测的根因标为待验证。按频率、影响和验证成本提出一个优先修正。只有原始日志时，先给待人工确认的候选标注。',
    },
    en: {
      label: 'Analyze errors', description: 'Group annotated failures and prioritize them by frequency and impact',
      text: 'Use our development-set errors and human annotations. Extract observable problems and case IDs, propose a small set of separable failure modes, define their criteria, and flag ambiguous cases. ' +
        'Map cases back to categories and report counts, denominators, and examples. Allow multiple labels for independent errors. Mark root-cause hypotheses as tentative and suggest one fix based on frequency, impact, and test cost. If only raw logs are available, produce candidate annotations for human review.',
    },
  },
  {
    id: 'research-introduction', category: 'science', pinned: false,
    aliases: '学术写作 论文引言 研究动机 科学问题 研究贡献 Daniel Liebling Google Research University of Washington introduction scientific writing',
    source: {
      label: 'Google Research / University of Washington · Introduction prompt B.3',
      url: 'https://aclanthology.org/2025.aisd-main.4.pdf#page=12',
      kind: 'translated-excerpt',
      zhText: '给定一组相关研究和一篇论文的研究结果，请撰写该论文的引言。引用任一参考文献时，请使用对应文献的编号。\n\n' +
        '论文标题：{{ title }}\n\n' +
        '［此处略去 genesis_references 与 recent_references 的模板循环］\n\n' +
        '研究结果：{{ results }}\n\n' +
        '现在撰写论文引言。请引用奠基论文和近期研究成果中的文献。引用时，把文献编号放在方括号中。请用三个单引号（\'\'\'）分别作为引言的开头和结尾。\n' +
        '{%- endsection -%}\n\n' +
        '引言：',
    },
    zh: {
      label: '起草论文引言', description: '用奠基文献、近期工作与已验证结果组织引言',
      text: '从当前对话取论文标题、已有结果、奠基文献和近期相关工作。先用奠基文献界定研究问题，再用近期工作说明直接缺口，最后交代本研究的方法、已有结果和贡献。' +
        '按稿件语言和引文格式写成引言，使用给定的引用编号，把主张接到对应图表或结果。缺少引文就标注需补的位置，尚未验证的结果写为研究目标。不给虚构的论文、首创性或提升数字。',
    },
    en: {
      label: 'Draft a paper introduction', description: 'Connect foundational work, recent work, and confirmed results',
      text: 'Use the paper title, available results, foundational references, and recent related work from this conversation. Establish the research question with foundational work, identify the immediate gap using recent studies, then explain our method, results, and contribution. ' +
        'Use the manuscript’s language and citation style. Use supplied reference IDs and link claims to results or figures. Mark missing references and frame untested claims as objectives. Do not invent papers, priority claims, or gains.',
    },
  },
  {
    id: 'claim-audit', category: 'science', pinned: false,
    aliases: '论文预审 论文审稿 证据链 学术核查 外推 统计不确定性 Stanford James Zou Weixin Liang claim evidence peer review',
    source: {
      label: 'Weixin Liang, James Zou et al. · Scientific feedback prompt',
      url: 'https://arxiv.org/html/2310.01783v1#Ax1.SSx1:~:text=Your%20task%20now%20is%20to%20draft',
      kind: 'translation',
      zhText: '请为一份题为 <Title>、投往 Nature 系列期刊的稿件起草高质量评审提纲：\n\n' +
        '\'\'\'\n' +
        '<Paper_content>\n' +
        '\'\'\'\n\n' +
        '======\n\n' +
        '你的任务：\n' +
        '为一篇投往 Nature 系列期刊的论文撰写高质量同行评审。以「评审提纲：」开头，然后写下列各项。\n\n' +
        '1. 研究意义与新颖性。\n' +
        '2. 可能支持接收的理由。\n' +
        '3. 可能导致拒稿的理由。列出多个关键理由。每个关键理由下用至少两条子要点详细说明并支撑你的论证。尽量具体、细致。\n' +
        '4. 改进建议。列出多项关键建议。尽量具体、细致。\n\n' +
        '请仔细考虑，给出有建设性的意见。仅输出提纲。',
    },
    zh: {
      label: '核对论文结论', description: '用投稿前预审的结构逐项核对主张与结果',
      text: '对我指定的稿件做投稿前预审，默认看当前对话里的最新稿与实验结果。按「意义与新颖性」「最有力的证据」「最可能被质疑之处」「优先修改」给出提纲。' +
        '重要主张逐项对应原始结果、图表或页码，核对基线公平性、效应大小、不确定性和外推范围。每个主要质疑说明它影响哪条结论，以及怎样改写或补一个最小验证。缺少全文或数据时明确标注。',
    },
    en: {
      label: 'Audit paper claims', description: 'Use a pre-submission review to check claims against results',
      text: 'Pre-review the manuscript I identify, or the latest draft and results available here. Outline the significance and novelty, strongest evidence, most consequential objections, and priority changes. ' +
        'Trace key claims to raw results, figures, or pages. Check baseline fairness, effect size, uncertainty, and generalization. For each significant concern, identify the affected conclusion and propose an evidence-bounded rewrite or minimal check. Flag missing full text or data.',
    },
  },
] as const;
