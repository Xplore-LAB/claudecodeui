import { randomUUID } from 'node:crypto';
import fs from 'node:fs';
import {
  access,
  lstat,
  mkdir,
  readFile,
  readdir,
  readlink,
  realpath,
  stat,
  writeFile,
} from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import readline from 'node:readline';
import { fileURLToPath } from 'node:url';

import chokidar, { type ChokidarOptions } from 'chokidar';
import type { NextFunction, Request, RequestHandler, Response } from 'express';

import { parseFrontMatter } from '@/shared/frontmatter.js';
import type {
  AnyRecord,
  ApiSuccessShape,
  AppErrorOptions,
  NormalizedMessage,
  ProviderCurrentActiveModel,
  ProviderModelsDefinition,
  ProviderSkillSource,
  SubagentActivity,
  WorkspacePathValidationResult,
} from '@/shared/types.js';

//----------------- XPLORE RELEASES ------------

/** Keep legacy Web and CLI update commands on the same release channel as the Xplore client. */
export function xploreReleaseUrl(version: string | null): string | null {
  return version?.includes('-xplore.') ? 'https://github.com/Xplore-LAB/claudecodeui/releases/latest' : null;
}

// ---------------------------

//----------------- ENVIRONMENT UTILITIES ------------
/**
 * Indicates whether the backend is running in hosted Platform mode rather than
 * self-hosted OSS mode. The server bootstrap, Agent, Auth, and Browser Use
 * modules use this shared flag to keep environment-dependent behavior aligned.
 * Environment variables must be loaded before this module is evaluated.
 */
export const IS_PLATFORM = process.env.VITE_IS_PLATFORM === 'true';

/** Used by server startup and chat prompt preparation to detect the shared browser gateway. */
export function getRemoteBrowserDirectory(): string | undefined {
  const directory = process.env.CLOUDCLI_NOVNC_DIRECTORY;
  return !IS_PLATFORM && directory && path.isAbsolute(directory) ? directory : undefined;
}

// ---------------------------
//----------------- NORMALIZED MESSAGE HELPER INPUT TYPES ------------
/**
 * Input payload accepted by `createNormalizedMessage`.
 *
 * Callers provide provider-specific fields plus the required `kind/provider`
 * pair; this helper fills missing envelope fields (`id`, `sessionId`,
 * `timestamp`) in a consistent way.
 */
type NormalizedMessageInput =
  {
    kind: NormalizedMessage['kind'];
    provider: NormalizedMessage['provider'];
    id?: string | null;
    sessionId?: string | null;
    timestamp?: string | null;
  } & Record<string, unknown>;

// ---------------------------
//----------------- HTTP HANDLER UTILITIES ------------
/**
 * Wraps arbitrary data in the standard API success envelope.
 *
 * Use this helper in route handlers to keep successful JSON responses consistent
 * across endpoints.
 */
export function createApiSuccessResponse<TData>(
  data: TData,
): ApiSuccessShape<TData> {
  return {
    success: true,
    data,
  };
}

/**
 * Converts an async Express handler into a standard `RequestHandler` and routes
 * rejected promises to Express error middleware.
 *
 * Use this to avoid repeating `try/catch(next)` in every async route.
 */
export function asyncHandler(
  handler: (req: Request, res: Response, next: NextFunction) => Promise<unknown>
): RequestHandler {
  return (req, res, next) => {
    void Promise.resolve(handler(req, res, next)).catch(next);
  };
}

// ---------------------------
//----------------- SHARED ERROR UTILITIES ------------
/**
 * Shared application error with HTTP status and machine-readable code metadata.
 *
 * Throw this from service/route layers when the caller should receive a
 * controlled error response rather than a generic 500.
 */
export class AppError extends Error {
  readonly code: string;
  readonly statusCode: number;
  readonly details?: unknown;

  constructor(message: string, options: AppErrorOptions = {}) {
    super(message);
    this.name = 'AppError';
    this.code = options.code ?? 'INTERNAL_ERROR';
    this.statusCode = options.statusCode ?? 500;
    this.details = options.details;
  }
}

//----------------- UPLOAD FILENAME ENCODING ------------
/** Used by asset response builders and attachment descriptor normalization to recover browser UTF-8 multipart
 * filenames that the multipart parser interpreted as Latin-1. Decode only valid UTF-8 byte sequences whose
 * input fits Latin-1; already-correct Unicode and actual Latin-1 names remain unchanged. This also repairs
 * cached descriptors from uploads made before the server fix, without changing stored file paths. */
export function normalizeUploadedFilename(filename: string): string {
  if (Array.from(filename).some((character) => character.codePointAt(0)! > 255)) return filename;
  try {
    return new TextDecoder('utf-8', { fatal: true }).decode(Buffer.from(filename, 'latin1'));
  } catch {
    return filename;
  }
}

// ---------------------------
/** Byte limit for retained-terminal input, including generated prompt metadata. */
export const MAX_TERMINAL_MESSAGE_BYTES = 32_000;

/** Normalize a plain-text shared-terminal submission before any durable intent or terminal I/O. Reject control sequences and oversized prompts; request IDs bind retries to the same message. */
export function normalizeTerminalMessage(message: string, requestId: string): string {
  const normalized = message.replace(/\r\n/g, '\n').trim();
  if (!normalized || Buffer.byteLength(normalized, 'utf8') > MAX_TERMINAL_MESSAGE_BYTES || /[\x00-\x08\x0b-\x1f\x7f-\x9f]/.test(normalized)
    || !/^[a-zA-Z0-9-]{1,80}$/.test(requestId)) {
    throw new AppError('Invalid terminal message or request id.', { code: 'INVALID_TERMINAL_MESSAGE', statusCode: 400 });
  }
  return normalized;
}

/**
 * Flattens a failed `git` invocation into one searchable string: the error
 * message followed by whatever stderr/stdout the process runner attached.
 *
 * Used by the Git routes and the branch compare service to classify git
 * failures (e.g. "not a git repository", "unknown revision") and to surface
 * git's own explanation as error `details`. Accepts any thrown value; missing
 * fields contribute nothing, so the result may be empty.
 */
export function getGitErrorDetails(error: unknown): string {
  const details = error as { message?: string; stderr?: string; stdout?: string } | null;
  return `${details?.message ?? ''} ${details?.stderr ?? ''} ${details?.stdout ?? ''}`.trim();
}

// ---------------------------
//----------------- WORKSPACE PATH VALIDATION UTILITIES ------------
/**
 * Root directory that all workspace/project paths must stay under.
 *
 * This is resolved from `WORKSPACES_ROOT` when configured; otherwise it falls
 * back to the current user's home directory.
 */
export const WORKSPACES_ROOT = process.env.WORKSPACES_ROOT || os.homedir();

/**
 * System-critical paths that must never be used as workspace roots.
 *
 * The validation helper blocks these values directly and also blocks paths
 * nested under them (with explicit allow-list exceptions where necessary).
 */
export const FORBIDDEN_WORKSPACE_PATHS = [
  // Unix
  '/',
  '/etc',
  '/bin',
  '/sbin',
  '/usr',
  '/dev',
  '/proc',
  '/sys',
  '/var',
  '/boot',
  '/root',
  '/lib',
  '/lib64',
  '/opt',
  '/tmp',
  '/run',
  // Windows
  'C:\\Windows',
  'C:\\Program Files',
  'C:\\Program Files (x86)',
  'C:\\ProgramData',
  'C:\\System Volume Information',
  'C:\\$Recycle.Bin',
];

/**
 * Roots the file browser and viewer may read from even though they are outside
 * every project.
 *
 * Claude writes a background agent's output file and a background command's log
 * under the system temp directory, and a transcript quotes those paths
 * verbatim, so the file browser and the file viewer have to be able to follow
 * them. `/tmp` is listed literally as well as via `os.tmpdir()` because the two
 * differ on macOS, where the temp directory is under `/var/folders`.
 *
 * A background agent's `.output` file is only a symlink to the agent's
 * transcript, `~/.claude/projects/<project>/<session>/subagents/agent-<id>.jsonl`.
 * Symlinks are resolved before the root comparison, so following it needs the
 * Claude projects directory to be a root as well. Those are the user's own
 * transcripts, which the sessions API already serves; the directory is located
 * the same way the session watcher and synchronizer locate it.
 *
 * Being a read-only root grants reads only: the file-tree write paths resolve
 * against the project root alone, so nothing under these can be changed
 * through the file API. Whether one may become a workspace is decided
 * separately by `validateWorkspacePath` — the temp directories are on
 * `FORBIDDEN_WORKSPACE_PATHS`; the Claude projects directory is not, it is
 * simply wherever `WORKSPACES_ROOT` puts it.
 */
const READ_ONLY_ROOTS = [...new Set([
  '/tmp',
  os.tmpdir(),
  path.join(os.homedir(), '.claude', 'projects'),
])];

/**
 * Resolves `targetPath` when it lives under one of `roots`, or `null` when it
 * does not.
 *
 * Symlinks are resolved before the comparison, so a link planted under a root
 * cannot be used to read somewhere else through it. Each root is resolved on
 * its own, so one that does not exist on this machine — `/tmp` on Windows — is
 * skipped and the roots after it are still checked.
 */
export async function resolvePathUnderRoots(targetPath: string, roots: string[]): Promise<string | null> {
  const normalizedTarget = normalizeProjectPath(targetPath);
  if (!normalizedTarget || !path.isAbsolute(normalizedTarget)) {
    return null;
  }

  let resolvedPath: string;
  try {
    resolvedPath = normalizeProjectPath(await realpath(path.resolve(normalizedTarget)));
  } catch {
    // A path that cannot be resolved is not readable through here either.
    return null;
  }

  for (const root of roots) {
    let resolvedRoot: string;
    try {
      resolvedRoot = normalizeProjectPath(await realpath(root));
    } catch {
      continue;
    }

    if (resolvedPath === resolvedRoot || resolvedPath.startsWith(`${resolvedRoot}${path.sep}`)) {
      return resolvedPath;
    }
  }

  return null;
}

/**
 * Resolves a path that is readable because it lives under a read-only root,
 * or `null` when it does not.
 */
export function resolveReadOnlyRootPath(targetPath: string): Promise<string | null> {
  return resolvePathUnderRoots(targetPath, READ_ONLY_ROOTS);
}

function stripWindowsLongPathPrefix(inputPath: string): string {
  if (inputPath.startsWith('\\\\?\\UNC\\')) {
    return `\\\\${inputPath.slice('\\\\?\\UNC\\'.length)}`;
  }

  if (inputPath.startsWith('\\\\?\\')) {
    return inputPath.slice('\\\\?\\'.length);
  }

  return inputPath;
}

function shouldUseWindowsPathNormalization(inputPath: string): boolean {
  if (process.platform === 'win32') {
    return true;
  }

  return inputPath.startsWith('\\\\') || /^[a-zA-Z]:([\\/]|$)/.test(inputPath);
}

/**
 * Canonicalizes project/workspace paths for stable DB keys and comparisons.
 *
 * Normalization rules:
 * - trim whitespace
 * - strip Windows long-path prefixes (`\\?\` and `\\?\UNC\`)
 * - normalize path separators and dot segments
 * - trim trailing separators except for filesystem roots
 */
export function normalizeProjectPath(inputPath: string): string {
  if (typeof inputPath !== 'string') {
    return '';
  }

  const trimmed = inputPath.trim();
  if (!trimmed) {
    return '';
  }

  const withoutLongPrefix = stripWindowsLongPathPrefix(trimmed);
  const useWindowsPathRules = shouldUseWindowsPathNormalization(withoutLongPrefix);
  const normalized = useWindowsPathRules
    ? path.win32.normalize(withoutLongPrefix)
    : path.posix.normalize(withoutLongPrefix);

  if (!normalized) {
    return '';
  }

  const parser = useWindowsPathRules ? path.win32 : path.posix;
  const root = parser.parse(normalized).root;
  if (normalized === root) {
    return normalized;
  }

  return normalized.replace(/[\\/]+$/, '');
}

/**
 * Validates that a user-supplied workspace path is safe to use.
 *
 * Call this before any filesystem mutation that creates or registers projects.
 * The function resolves symlinks, enforces `WORKSPACES_ROOT` containment, and
 * blocks known system directories.
 */
export async function validateWorkspacePath(requestedPath: string): Promise<WorkspacePathValidationResult> {
  try {
    const normalizedRequestedPath = normalizeProjectPath(requestedPath);
    if (!normalizedRequestedPath) {
      return {
        valid: false,
        error: 'Workspace path is required',
      };
    }

    const absolutePath = path.resolve(normalizedRequestedPath);
    const normalizedPath = normalizeProjectPath(absolutePath);

    if (FORBIDDEN_WORKSPACE_PATHS.includes(normalizedPath) || normalizedPath === '/') {
      return {
        valid: false,
        error: 'Cannot use system-critical directories as workspace locations',
      };
    }

    for (const forbiddenPath of FORBIDDEN_WORKSPACE_PATHS) {
      const normalizedForbiddenPath = normalizeProjectPath(forbiddenPath);
      if (
        normalizedPath === normalizedForbiddenPath
        || normalizedPath.startsWith(`${normalizedForbiddenPath}${path.sep}`)
      ) {
        // Allow specific user-writable folders under /var.
        if (
          normalizedForbiddenPath === '/var'
          && (normalizedPath.startsWith('/var/tmp') || normalizedPath.startsWith('/var/folders'))
        ) {
          continue;
        }

        return {
          valid: false,
          error: `Cannot create workspace in system directory: ${forbiddenPath}`,
        };
      }
    }

    let resolvedPath = normalizeProjectPath(absolutePath);
    try {
      await access(absolutePath);
      resolvedPath = normalizeProjectPath(await realpath(absolutePath));
    } catch (error) {
      const fileError = error as NodeJS.ErrnoException;
      if (fileError.code !== 'ENOENT') {
        throw fileError;
      }

      const parentPath = path.dirname(absolutePath);
      try {
        const parentRealPath = await realpath(parentPath);
        resolvedPath = normalizeProjectPath(path.join(parentRealPath, path.basename(absolutePath)));
      } catch (parentError) {
        const parentFileError = parentError as NodeJS.ErrnoException;
        if (parentFileError.code !== 'ENOENT') {
          throw parentFileError;
        }
      }
    }

    const resolvedWorkspaceRoot = normalizeProjectPath(await realpath(WORKSPACES_ROOT));
    if (
      !resolvedPath.startsWith(`${resolvedWorkspaceRoot}${path.sep}`)
      && resolvedPath !== resolvedWorkspaceRoot
    ) {
      return {
        valid: false,
        error: `Workspace path must be within the allowed workspace root: ${WORKSPACES_ROOT}`,
      };
    }

    try {
      await access(absolutePath);
      const pathStats = await lstat(absolutePath);
      if (pathStats.isSymbolicLink()) {
        const symlinkTarget = await readlink(absolutePath);
        const resolvedSymlinkPath = path.resolve(path.dirname(absolutePath), symlinkTarget);
        const realSymlinkPath = await realpath(resolvedSymlinkPath);
        if (
          !realSymlinkPath.startsWith(`${resolvedWorkspaceRoot}${path.sep}`)
          && realSymlinkPath !== resolvedWorkspaceRoot
        ) {
          return {
            valid: false,
            error: 'Symlink target is outside the allowed workspace root',
          };
        }
      }
    } catch (error) {
      const fileError = error as NodeJS.ErrnoException;
      if (fileError.code !== 'ENOENT') {
        throw fileError;
      }
    }

    return {
      valid: true,
      resolvedPath,
    };
  } catch (error) {
    return {
      valid: false,
      error: `Path validation failed: ${(error as Error).message}`,
    };
  }
}

// ---------------------------
//----------------- NORMALIZED PROVIDER MESSAGE UTILITIES ------------
/**
 * Generates a stable unique id for normalized provider messages.
 */
export function generateMessageId(prefix = 'msg'): string {
  return `${prefix}_${randomUUID()}`;
}

//----------------- CLOUDCLI CHAT PRESENTATION ------------
const INTELLIGENT_UI_HINT = [
  '<cloudcli-presentation-v1>',
  'Presentation preference: use normal Markdown for simple answers. When a card, chart, or compact set of panels would improve comprehension, optionally emit a standalone fenced cloudcli-ui block with strict JSON, plus a concise plain-text takeaway. Use only supported panels and data available from the user or tools. Clearly label illustrative data. Use the reply language for labels.',
  'The format is {"version":1,"panels":[...]}. Panel examples:',
  '{"type":"metrics","title":"Summary","items":[{"label":"Total","value":42}]}',
  '{"type":"bar","title":"Comparison","unit":"kg","items":[{"label":"A","value":12},{"label":"B","value":8}]}',
  '{"type":"table","title":"Results","columns":["Name","Value"],"rows":[["A",12],["B",8]]}',
  '{"type":"details","title":"Method","text":"Plain text explanation."}',
  '{"type":"form","title":"Preferences","fields":[{"name":"mode","label":"Mode","type":"select","options":["Quick","Detailed"],"required":true}]}',
  'Forms support text, textarea, number and select fields, with up to eight uniquely named fields. Answers are added to a draft for review. Never request credentials or secrets in a form.',
  'Keep blocks small, use at most eight panels per block, and do not repeat the same information in Markdown.',
  '</cloudcli-presentation-v1>',
].join(' ');

const PREVIOUS_AUTOMATIC_UI_ROUTING = 'Use plain Markdown for greetings, short factual answers, explanations, and code. Prefer panels when they make data comparisons or choices easier to inspect. Use forms when you need the user to provide structured input.';
const LEGACY_HIGH_UI_ROUTING = 'High intelligent UI preference. Include a cloudcli-ui panel whenever the answer contains comparable values, multiple options, a multi-day forecast, a schedule, a multi-step plan, structured results, or input that a form can collect. Use a table for comparisons across several items, a chart for meaningful numeric comparisons, and a form for structured choices. Use plain Markdown for greetings, very short answers, code-only answers, or when the user requests text only. Base panels on available facts and omit panels that would repeat prose or require invented data.';
const AUTOMATIC_UI_ROUTING = 'High intelligent UI preference. Choose what the user should be able to do with the answer. For adjustable scenarios use a calculator. For an ordered series such as a multi-day forecast use a trend. For independent categories use a bar chart or a sortable table. For input required to continue use a form; for a few distinct follow-up choices use actions. Use Markdown for simple answers and when the user requests text only. Render only panels that add useful interaction or improve comprehension, using values supported by the conversation or clearly labeled illustrative inputs.';
const FORCED_UI_ROUTING = 'The user explicitly requested an intelligent interface with /ui. Include at least one valid cloudcli-ui panel suited to the request. If data is missing, use a form or a details panel to identify the missing input. Never fabricate data.';

const PIE_UI_GUIDANCE = ' For parts of a meaningful whole, an interactive pie is available: {"type":"pie","title":"Breakdown","items":[{"label":"A","value":3},{"label":"B","value":1}]}. Use non-negative values with at least one positive value.';

const DIAGRAM_UI_GUIDANCE = ' Use {"type":"mermaid","title":"Diagram","code":"flowchart TD\\nA --> B"} for a Mermaid preview with SVG and source export. For editable Visio export, use {"type":"visio","title":"Flow","nodes":[{"id":"a","label":"Start"},{"id":"b","label":"Finish"}],"edges":[{"from":"a","to":"b"}]}. Use unique node IDs, at most 20 nodes and 40 edges, and no self-edges.';
const CALCULATOR_UI_GUIDANCE = ' For what-if questions or user-adjustable estimates, prefer an interactive calculator over a static table or a form. Example: {"type":"calculator","title":"Monthly energy (illustrative inputs)","inputs":[{"id":"watts","label":"Power","value":35,"min":1,"max":200,"step":1,"unit":"W"}],"outputs":[{"label":"Monthly energy (30 days)","unit":"kWh","formula":["watts",24,"*",30,"*",1000,"/"]}]}. Formulas use postfix notation with numeric literals, input IDs, and binary operators + - * / ^. Use at most 8 inputs, 8 outputs and 32 tokens per formula. Supply meaningful range limits and state assumptions. Adjusting inputs recalculates locally.';
const ACTIONS_UI_GUIDANCE = ' When distinct next steps are useful, use {"type":"actions","title":"Explore further","items":[{"label":"Check assumptions","prompt":"Review the assumptions used above."}]}. Actions only put text in the composer draft. Use at most six actions. Do not use actions for background tasks or tool execution.';
const PREVIOUS_EXTENDED_UI_GUIDANCE = PIE_UI_GUIDANCE + DIAGRAM_UI_GUIDANCE;
const TREND_UI_GUIDANCE = ' For ordered numeric observations, use {"type":"trend","title":"Trend","unit":"kg","items":[{"x":0,"label":"Day 1","value":12},{"x":3,"label":"Day 4","value":8}]}. Use actual elapsed offsets or numeric coordinates for x, strictly increasing; include 2 to 60 points. Use a bar for independent categories.';
const DSH_UI_GUIDANCE = ' For composable summaries and step-by-step flows, you can also emit a standalone fenced dsh-ui block with a JSON component tree. Example: {"type":"stack","title":"Review","children":[{"type":"row","children":[{"type":"metric","label":"Checked","value":3}]},{"type":"steps","items":[{"label":"Review sources","status":"done"},{"label":"Resolve mismatches","status":"current"}]},{"type":"options","id":"next","options":[{"label":"Inspect mismatches"}]}]}. Native types are stack, row, text, metric, chart, compare, steps, callout, options and confirm. Choice and confirmation use the composer draft. Limit cards to 40 nodes and 6 nested levels. For /ui use either cloudcli-ui or dsh-ui, whichever suits the request.';
const PRE_DSH_UI_GUIDANCE = PREVIOUS_EXTENDED_UI_GUIDANCE + CALCULATOR_UI_GUIDANCE + ACTIONS_UI_GUIDANCE + TREND_UI_GUIDANCE;
const EXTENDED_UI_GUIDANCE = PRE_DSH_UI_GUIDANCE + DSH_UI_GUIDANCE;

// DSH Go 2068c27ec3b9022d18f08adbba4abf9564d905a4, Android GuestSetup.DSH_UI_SECTION (MIT).
const DSH_GO_AUTOMATIC_UI_HINT = [
  "",
  "## 可视化回复（dsh-ui）",
  "",
  "- 这个 App 能把带 ```dsh-ui 标记的代码块画成原生的图表和卡片。只在比文字更清楚时用：比较数值或看趋势用 chart，几个关键数字用 metric，方案对比用 compare，步骤和进度用 steps，需要用户点选时用 options 或 confirm。闲聊、单个数字、普通列表都不用。",
  "- 先用一两句话给出结论，再放视图。同一份数据不要用文字、表格、图表各写一遍。一条回复最多两个视图。",
  "- 必须写成围栏代码块：第一行单独写 ```dsh-ui，下一行开始是 JSON，最后一行单独写 ```。直接把 JSON 裸着写进正文是纯文本，画不出来。",
  "- 围栏里只放一个 JSON 对象，不写注释和尾逗号，不超过 4 KB。数据必须真实；示例或估算的数字在 caption 里说明。",
  "- 组件：stack / row {children}；text {text}；metric {label, value, tone?: good|warn|bad, caption?}；chart {kind: bar|hbar|line|donut, categories, series: [{name?, values}], unit?, caption?}（values 与 categories 一一对应，最多 6 组、每组 60 个点；donut 只放一组）；compare {items: [{title, badge?, rows: [[名称, 值]]}]}（2–4 项）；steps {items: [{label, status: done|current|todo|failed, detail?}]}；callout {text, tone?: info|good|warn|bad}；options {id, options: [{label, description?}], multi?, freetext?}（最多 8 个）；confirm {id, confirmLabel?, cancelLabel?}。根节点可以带 title。",
  "- options 想允许「选项以外」的回答时加 `freetext: true`（也可以写成一句提示词，如 `freetext: \"自己写一个\"`）：选项下面会出现输入框，用户填的内容会以「其他：…」跟选择一起回传。",
  "- 例：",
  "```dsh-ui",
  "{\"type\":\"stack\",\"title\":\"近 6 个月支出\",\"children\":[{\"type\":\"metric\",\"label\":\"月均\",\"value\":\"¥4,180\"},{\"type\":\"chart\",\"kind\":\"bar\",\"categories\":[\"5月\",\"6月\"],\"series\":[{\"values\":[3800,4100]}],\"unit\":\"元\"}]}",
  "```",
  "- 含 options 或 confirm 的视图放在回复最后，然后结束这一轮；用户的选择会以一条 \"[dsh-ui reply]\" 开头的消息发回来（如「选择：方案 A」「确认：开始」；自己填的另起一行「其他：…」）。只问一个简单问题时用 ask_user_question。",
  "- 不要用视图收集密码、密钥或验证码。",
  "",
].join('\n');

// English settings select GuestSetup.DSH_UI_SECTION_EN from the same pinned revision.
const DSH_GO_AUTOMATIC_UI_HINT_EN = [
  "",
  "## Visual replies (dsh-ui)",
  "",
  "- This App can render code blocks marked with ```dsh-ui as native charts and cards. Use them only when they are clearer than text: chart for comparing values or viewing trends, metric for a few key numbers, compare for comparing alternatives, steps for steps and progress, and options or confirm when the user needs to make a selection. Do not use them for casual conversation, a single number, or an ordinary list.",
  "- Start with the conclusion in one or two sentences, then include the view. Do not repeat the same data in prose, a table, and a chart. Use at most two views in one reply.",
  "- Use a fenced code block: put ```dsh-ui alone on the first line, start the JSON on the next line, and put ``` alone on the final line. JSON written directly in the reply is plain text and will not render.",
  "- Put only one JSON object inside the fence, with no comments or trailing commas, and keep it within 4 KB. The data must be real; identify example or estimated numbers in caption.",
  "- Components: stack / row {children}; text {text}; metric {label, value, tone?: good|warn|bad, caption?}; chart {kind: bar|hbar|line|donut, categories, series: [{name?, values}], unit?, caption?} (values correspond one-to-one with categories; at most 6 series with 60 points each; donut has only one series); compare {items: [{title, badge?, rows: [[name, value]]}]} (2–4 items); steps {items: [{label, status: done|current|todo|failed, detail?}]}; callout {text, tone?: info|good|warn|bad}; options {id, options: [{label, description?}], multi?, freetext?} (at most 8 options); confirm {id, confirmLabel?, cancelLabel?}. The root node can have title.",
  "- To let users answer outside the listed options, add `freetext: true` to options (or use a prompt string, such as `freetext: \"Write your own\"`): an input field appears below the options, and the user's text is returned together with the selection as \"Other: …\".",
  "- Example:",
  "```dsh-ui",
  "{\"type\":\"stack\",\"title\":\"Spending over the last 6 months\",\"children\":[{\"type\":\"metric\",\"label\":\"Monthly average\",\"value\":\"¥4,180\"},{\"type\":\"chart\",\"kind\":\"bar\",\"categories\":[\"May\",\"June\"],\"series\":[{\"values\":[3800,4100]}],\"unit\":\"yuan\"}]}",
  "```",
  "- Place a view containing options or confirm at the end of the reply, then end this turn. The user's selection will come back as a message starting with \"[dsh-ui reply]\" (for example, \"Select: Option A\" or \"Confirm: Start\"; free text appears on a new line as \"Other: …\"). Use ask_user_question when asking a single simple question.",
  "- Do not use views to collect passwords, secret keys, or verification codes.",
  "",
].join('\n');

function dshGoAutomaticUiContext(hint: string) {
  return `<cloudcli-dsh-go-automatic-v1>${hint}</cloudcli-dsh-go-automatic-v1>`;
}

const DSH_GO_AUTOMATIC_UI_CONTEXTS = [DSH_GO_AUTOMATIC_UI_HINT, DSH_GO_AUTOMATIC_UI_HINT_EN].map(dshGoAutomaticUiContext);

const REMOTE_BROWSER_HANDOFF_CONTEXTS = [
  '服务器 Chrome 里的登录、扫码、确认等操作需要用户亲自完成时，把共享桌面上的对应 Chrome 窗口和标签页切到前台，核对前台页面。在回复中写 [打开服务器浏览器](#server-browser)，说明要在页面上做什么，并请用户完成后在对话中告诉你。',
  'When the user needs to sign in, scan a QR code, or confirm something in the shared server Chrome, bring the relevant Chrome window and tab to the foreground of the shared desktop and verify the visible page. Reply with [Open server browser](#server-browser), explain what to do in the page, and ask the user to tell you in chat when done.',
].map(hint => `<cloudcli-server-browser-v1>${hint}</cloudcli-server-browser-v1>\n\n`);

/**
 * Returns the request text for CloudCLI's explicit /ui command.
 * Requires an argument and leaves similarly named provider commands alone.
 */
export function getExplicitIntelligentUiRequest(command: string): string | undefined {
  return /^\s*\/ui\s+(\S[\s\S]*)$/.exec(command)?.[1];
}

/**
 * Adds browser handoff guidance and presentation guidance for explicit CloudCLI /ui requests.
 * CloudCLI consumes /ui with an argument; other CLI commands pass through.
 */
export function withIntelligentUiHint(command: string, enabled: boolean, locale?: unknown): string {
  const trimmed = command.trimStart();
  const explicit = enabled ? getExplicitIntelligentUiRequest(command) : undefined;
  if (!trimmed || (explicit === undefined && /^[!/]/.test(trimmed))) return command;
  const language = typeof locale === 'string' && /^en(?:[-_]|$)/i.test(locale) ? 1 : 0;
  const browserContext = getRemoteBrowserDirectory() ? REMOTE_BROWSER_HANDOFF_CONTEXTS[language] : '';
  if (explicit !== undefined) return `${browserContext}${explicit}\n\n${INTELLIGENT_UI_HINT} ${FORCED_UI_ROUTING}${EXTENDED_UI_GUIDANCE}`;
  return `${browserContext}${command}`;
}

function restoreIntelligentUiHistory(content: string): string {
  // The reserved single-line envelope also covers earlier handoff wording in stored turns.
  content = content.replace(/^<cloudcli-server-browser-v1>[^\r\n]*<\/cloudcli-server-browser-v1>\n\n/, '');
  for (const context of DSH_GO_AUTOMATIC_UI_CONTEXTS) {
    const prefix = `${context}\n\n`;
    if (content.startsWith(prefix)) return content.slice(prefix.length);
    const suffix = `\n\n${context}`;
    if (content.includes(suffix)) return content.replace(suffix, '');
  }
  const marker = `\n\n${INTELLIGENT_UI_HINT}`;
  const forced = `${marker} ${FORCED_UI_ROUTING}`;
  if (content.includes(forced)) {
    return `/ui ${content.replace(`${forced}${EXTENDED_UI_GUIDANCE}`, '').replace(`${forced}${PRE_DSH_UI_GUIDANCE}`, '').replace(`${forced}${PREVIOUS_EXTENDED_UI_GUIDANCE}`, '').replace(`${forced}${PIE_UI_GUIDANCE}`, '').replace(forced, '')}`;
  }
  return content
    .replace(`${marker} ${AUTOMATIC_UI_ROUTING}${EXTENDED_UI_GUIDANCE}`, '')
    .replace(`${marker} ${AUTOMATIC_UI_ROUTING}${PRE_DSH_UI_GUIDANCE}`, '')
    .replace(`${marker} ${AUTOMATIC_UI_ROUTING}${PREVIOUS_EXTENDED_UI_GUIDANCE}`, '')
    .replace(`${marker} ${AUTOMATIC_UI_ROUTING}${PIE_UI_GUIDANCE}`, '')
    .replace(`${marker} ${AUTOMATIC_UI_ROUTING}`, '')
    .replace(`${marker} ${LEGACY_HIGH_UI_ROUTING}${PREVIOUS_EXTENDED_UI_GUIDANCE}`, '')
    .replace(`${marker} ${LEGACY_HIGH_UI_ROUTING}${PIE_UI_GUIDANCE}`, '')
    .replace(`${marker} ${LEGACY_HIGH_UI_ROUTING}`, '')
    .replace(`${marker} ${PREVIOUS_AUTOMATIC_UI_ROUTING}`, '')
    .replace(marker, '');
}

/**
 * Detects technical placeholders in native Codex metadata. The title synchronizer
 * and the local progress worker use this to protect meaningful native names.
 */
export function isCodexPlaceholderTitle(name: string | null | undefined): boolean {
  const value = name?.trim();
  return !value || /^<cloudcli-/i.test(value)
    || /^(?:untitled (?:codex )?session|new conversation|new session)$/i.test(value)
    || /^(?:配置|遵循|使用|启用|应用|configure|follow|enable|use)\s*(?:the\s+)?dsh[- ]ui(?:\s*(?:可视化(?:回复|规范|说明)?|visual replies(?: guidelines)?))?[。.!]?$/i.test(value)
    || /^(?:切换服务器\s*(?:chrome|浏览器)(?:\s*并?请用户操作)?|open (?:the )?server browser)[。.!]?$/i.test(value);
}

/** Returns conversation text for titles and topic summaries. */
export function stripCloudCliMetadataContext(content: string): string {
  return restoreIntelligentUiHistory(content).replace(
    /<(cloudcli-(?:dsh-go-automatic|server-browser|presentation)-v1|images_input|files_input|environment_context)\b[^>]*>[\s\S]*?<\/\1>/gi,
    '',
  ).trim();
}

// ---------------------------

/**
 * Creates a normalized provider message and fills the shared envelope fields.
 *
 * Provider adapters and live SDK handlers pass through provider-specific fields,
 * while this helper guarantees every emitted event has an id, session id,
 * timestamp, and provider marker.
 */
export function createNormalizedMessage(fields: NormalizedMessageInput): NormalizedMessage {
  return {
    ...fields,
    ...(fields.kind === 'text' && fields.role === 'user' && typeof fields.content === 'string'
      ? { content: restoreIntelligentUiHistory(fields.content) }
      : {}),
    id: fields.id || generateMessageId(fields.kind),
    sessionId: fields.sessionId || '',
    timestamp: fields.timestamp || new Date().toISOString(),
    provider: fields.provider,
  };
}

/**
 * Build the unified terminal `complete` lifecycle message.
 *
 * Contract: every provider run ends with exactly one `complete` (the
 * abort-session handler emits it on behalf of cancelled runs, so aborted runs
 * must NOT emit their own). The frontend treats `complete` as the only
 * terminal signal and never needs provider-specific handling:
 *
 * - `sessionId`     — the id the client knows this run by ('' if never discovered)
 * - `actualSessionId` — canonical id after the run; equals `sessionId` unless
 *                       the provider rewrote it mid-run
 * - `exitCode`      — 0 on success; a missing/null code (e.g. killed process)
 *                     is reported as failure
 * - `success`       — exitCode === 0 and not aborted
 * - `aborted`       — run was cancelled by the user
 */
export function createCompleteMessage(opts: {
  provider: NormalizedMessage['provider'];
  sessionId?: string | null;
  actualSessionId?: string | null;
  exitCode?: number | null;
  aborted?: boolean;
}): NormalizedMessage {
  const exitCode = typeof opts.exitCode === 'number' ? opts.exitCode : 1;
  const aborted = Boolean(opts.aborted);

  return createNormalizedMessage({
    kind: 'complete',
    provider: opts.provider,
    sessionId: opts.sessionId || null,
    actualSessionId: opts.actualSessionId || opts.sessionId || null,
    exitCode,
    success: exitCode === 0 && !aborted,
    aborted,
  });
}

// ---------------------------
//----------------- SUBAGENT TIMELINE UTILITIES ------------
/**
 * Longest tool output kept on one subagent activity.
 *
 * A subagent's timeline is nested inside a collapsed panel, so it is a preview
 * of what the agent did, never the primary place its output is read. Sending
 * every child command's full output made the history payload of an
 * agent-heavy session grow by megabytes for content almost nobody expands.
 */
const MAX_SUBAGENT_ACTIVITY_CONTENT = 4000;

function truncateForPreview(value: string | undefined): string | undefined {
  if (typeof value !== 'string' || value.length <= MAX_SUBAGENT_ACTIVITY_CONTENT) {
    return value;
  }
  const omitted = value.length - MAX_SUBAGENT_ACTIVITY_CONTENT;
  return `${value.slice(0, MAX_SUBAGENT_ACTIVITY_CONTENT)}\n… ${omitted} more characters`;
}

/**
 * Trims one subagent activity down to what its nested preview can show.
 *
 * Used by both provider session adapters so a Claude agent's timeline and a
 * Codex agent's timeline cost the same to transport.
 */
export function truncateSubagentActivity(activity: SubagentActivity): SubagentActivity {
  const truncatedContent = truncateForPreview(activity.content);
  const truncatedResult = activity.toolResult
    ? { ...activity.toolResult, content: truncateForPreview(activity.toolResult.content) }
    : activity.toolResult;

  if (truncatedContent === activity.content && truncatedResult === activity.toolResult) {
    return activity;
  }

  return { ...activity, content: truncatedContent, toolResult: truncatedResult };
}

// ---------------------------
//----------------- CONVERSATION HISTORY PAGINATION UTILITIES ------------
/**
 * Slices one page from the END of a chronologically ordered message list.
 *
 * This is the single pagination contract for conversation history across all
 * providers: `offset = 0` returns the most recent `limit` items, increasing
 * offsets walk backwards in time (for "scroll up to load older" UIs), and a
 * `null` limit returns everything. Items must already be sorted oldest-first;
 * the returned page preserves that order.
 *
 * Every provider history reader must use this helper instead of slicing
 * manually so `offset`/`limit` query params behave identically regardless of
 * which provider produced the session.
 */
export function sliceTailPage<T>(
  items: T[],
  limit: number | null,
  offset: number,
): { page: T[]; hasMore: boolean } {
  const total = items.length;
  const normalizedOffset = Math.max(0, offset);

  if (limit === null) {
    // A null limit returns the full list; offset still trims newest entries
    // so "everything before the page I already have" stays expressible.
    const end = Math.max(0, total - normalizedOffset);
    return {
      page: items.slice(0, end),
      hasMore: false,
    };
  }

  const end = Math.max(0, total - normalizedOffset);
  const start = Math.max(0, end - Math.max(0, limit));
  return {
    page: items.slice(start, end),
    hasMore: start > 0,
  };
}

// ---------------------------
//----------------- MCP CONFIG PARSING UTILITIES ------------
/**
 * Safely narrows an unknown value to a plain object record.
 *
 * This deliberately rejects arrays, `null`, and primitive values so callers can
 * treat the returned value as a JSON-style object map without repeating the same
 * defensive shape checks at every config read site.
 */
export const readObjectRecord = (value: any): AnyRecord | null => {
  if (!value || typeof value !== 'object' || Array.isArray(value)) {
    return null;
  }

  return value as AnyRecord;
};

/**
 * Reads an optional string from unknown input and normalizes empty or whitespace-only
 * values to `undefined`.
 *
 * This is useful when parsing config files where a field may be missing, present
 * with the wrong type, or present as an empty string that should be treated as
 * "not configured".
 */
export const readOptionalString = (value: unknown): string | undefined => {
  if (typeof value !== 'string') {
    return undefined;
  }

  const normalized = value.trim();
  return normalized.length > 0 ? normalized : undefined;
};

/**
 * Reads an optional string array from unknown input.
 *
 * Non-array values are ignored, and any array entries that are not strings are
 * filtered out. This lets provider config readers consume loosely shaped JSON/TOML
 * data without failing on incidental invalid members.
 */
export const readStringArray = (value: unknown): string[] | undefined => {
  if (!Array.isArray(value)) {
    return undefined;
  }

  return value.filter((entry): entry is string => typeof entry === 'string');
};

/**
 * Reads an optional string-to-string map from unknown input.
 *
 * The function first ensures the source value is a plain object, then keeps only
 * keys whose values are strings. If no valid entries remain, it returns `undefined`
 * so callers can distinguish "no usable map" from an empty object that was
 * intentionally authored downstream.
 */
export const readStringRecord = (value: unknown): Record<string, string> | undefined => {
  const record = readObjectRecord(value);
  if (!record) {
    return undefined;
  }

  const normalized: Record<string, string> = {};
  for (const [key, entry] of Object.entries(record)) {
    if (typeof entry === 'string') {
      normalized[key] = entry;
    }
  }

  return Object.keys(normalized).length > 0 ? normalized : undefined;
};

// ---------------------------
//----------------- PROVIDER MODEL LOOKUP UTILITIES ------------
/**
 * Builds the standard "default current model" result used when a provider
 * cannot resolve a session-backed active model.
 *
 * Provider model adapters should call this after loading their supported model
 * catalog so the fallback stays aligned with the provider's current `DEFAULT`
 * selection instead of drifting to a hard-coded duplicate.
 */
export function buildDefaultProviderCurrentActiveModel(
  models: ProviderModelsDefinition,
): ProviderCurrentActiveModel {
  return {
    model: models.DEFAULT,
  };
}

/**
 * True for a model name a provider fabricated rather than actually ran.
 *
 * Claude Code stamps locally-synthesized transcript rows (API-error notices,
 * usage-limit messages) with `model: "<synthetic>"`. Angle-bracketed values are
 * placeholders, never real model ids, so neither the active-model lookup nor
 * the per-message model a reply is labelled with may adopt one.
 *
 * Used by the Claude models provider (which walks the transcript backwards for
 * the session's model) and by the Claude sessions provider (which stamps each
 * assistant message with the model that answered it).
 */
export function isPlaceholderProviderModel(model: string): boolean {
  return model.startsWith('<') && model.endsWith('>');
}

// ---------------------------
//----------------- WEBSOCKET PAYLOAD PARSING UTILITIES ------------
/**
 * Parses one websocket message payload into a plain JSON object record.
 *
 * Use this in realtime handlers that receive raw websocket payloads as `string`,
 * `Buffer`, `ArrayBuffer`, or chunk arrays. The helper converts supported
 * payload formats to UTF-8 text, parses JSON, and returns only object payloads.
 * Primitive/array/invalid payloads return `null` so callers can handle bad input
 * without throwing from deeply nested message handlers.
 */
export const parseIncomingJsonObject = (payload: unknown): AnyRecord | null => {
  let text: string | null = null;

  if (typeof payload === 'string') {
    text = payload;
  } else if (Buffer.isBuffer(payload)) {
    text = payload.toString('utf8');
  } else if (payload instanceof ArrayBuffer) {
    text = Buffer.from(payload).toString('utf8');
  } else if (Array.isArray(payload)) {
    const buffers = payload
      .map((entry) => {
        if (Buffer.isBuffer(entry)) {
          return entry;
        }

        if (entry instanceof ArrayBuffer) {
          return Buffer.from(entry);
        }

        if (ArrayBuffer.isView(entry)) {
          return Buffer.from(entry.buffer, entry.byteOffset, entry.byteLength);
        }

        return null;
      })
      .filter((entry): entry is Buffer => entry !== null);

    if (buffers.length > 0) {
      text = Buffer.concat(buffers).toString('utf8');
    }
  }

  if (typeof text !== 'string' || text.trim().length === 0) {
    return null;
  }

  try {
    const parsed = JSON.parse(text) as unknown;
    return readObjectRecord(parsed);
  } catch {
    return null;
  }
};

/**
 * Reads a JSON config file and guarantees a plain object result.
 *
 * Missing files are treated as an empty config object so provider-specific MCP
 * readers can operate against first-run environments without special-case file
 * existence checks. If the file exists but contains invalid JSON, the parse error
 * is preserved and rethrown.
 */
export const readJsonConfig = async (filePath: string): Promise<Record<string, unknown>> => {
  try {
    const content = await readFile(filePath, 'utf8');
    const parsed = JSON.parse(content) as Record<string, unknown>;
    return readObjectRecord(parsed) ?? {};
  } catch (error) {
    const code = (error as NodeJS.ErrnoException).code;
    if (code === 'ENOENT') {
      return {};
    }

    throw error;
  }
};

/**
 * Writes a JSON config file with stable, human-readable formatting.
 *
 * The parent directory is created automatically so callers can persist config into
 * provider-specific folders without pre-creating the directory tree. Output always
 * ends with a trailing newline to keep the file diff-friendly.
 */
export const writeJsonConfig = async (filePath: string, data: Record<string, unknown>): Promise<void> => {
  await mkdir(path.dirname(filePath), { recursive: true });
  await writeFile(filePath, `${JSON.stringify(data, null, 2)}\n`, 'utf8');
};

// ---------------------------
//----------------- PROVIDER SKILL FILE UTILITIES ------------
async function hasGitMarker(dirPath: string): Promise<boolean> {
  try {
    const gitMarkerStats = await stat(path.join(dirPath, '.git'));
    return gitMarkerStats.isDirectory() || gitMarkerStats.isFile();
  } catch {
    return false;
  }
}

/**
 * Finds the highest git worktree root visible from a starting directory.
 *
 * Provider skill systems such as Codex and OpenCode walk upward through parent
 * folders when resolving repository/project skills. Use this helper when a
 * provider needs the topmost `.git` marker instead of only the nearest one, so
 * monorepos and nested package folders discover shared root-level skills once.
 */
export async function findTopmostGitRoot(startPath: string): Promise<string | null> {
  let currentPath = path.resolve(startPath);
  let topmostGitRoot: string | null = null;

  while (true) {
    if (await hasGitMarker(currentPath)) {
      topmostGitRoot = currentPath;
    }

    const parentPath = path.dirname(currentPath);
    if (parentPath === currentPath) {
      break;
    }

    currentPath = parentPath;
  }

  return topmostGitRoot;
}

/**
 * Adds one provider skill source after normalizing and de-duplicating its root.
 *
 * Provider skill lookup rules often point at overlapping folders (for example a
 * workspace folder can also be the git root). Use this helper while building a
 * provider's `ProviderSkillSource[]` so the shared skills scanner reads each
 * physical root once and still preserves provider-specific scope/command data.
 */
export function addUniqueProviderSkillSource(
  sources: ProviderSkillSource[],
  seenRootDirs: Set<string>,
  source: ProviderSkillSource,
): void {
  const normalizedRootDir = path.resolve(source.rootDir);
  if (seenRootDirs.has(normalizedRootDir)) {
    return;
  }

  seenRootDirs.add(normalizedRootDir);
  sources.push({ ...source, rootDir: normalizedRootDir });
}

// ---------------------------
//----------------- PROVIDER SKILL MARKDOWN UTILITIES ------------
/**
 * Finds direct child skill markdown files under a provider skill root.
 *
 * Skill systems usually store one skill per child directory, so direct mode
 * scans only `<root>/<skill-name>/SKILL.md`. Recursive mode is reserved for
 * provider sources that can nest skills arbitrarily, and it returns every
 * descendant `SKILL.md`. Missing or unreadable roots return an empty list
 * because users may not have every provider installed or configured.
 */
export async function findProviderSkillMarkdownFiles(
  rootDir: string,
  options: { recursive?: boolean } = {},
): Promise<string[]> {
  const skillFiles: string[] = [];

  const collectRecursive = async (dirPath: string): Promise<void> => {
    let entries;
    try {
      entries = await readdir(dirPath, { withFileTypes: true });
    } catch {
      return;
    }

    try {
      const skillPath = path.join(dirPath, 'SKILL.md');
      const skillStats = await stat(skillPath);
      if (skillStats.isFile()) {
        skillFiles.push(skillPath);
      }
    } catch {
      // Directories without SKILL.md are expected while walking plugin trees.
    }

    for (const entry of entries) {
      if (entry.isDirectory() || entry.isSymbolicLink()) {
        await collectRecursive(path.join(dirPath, entry.name));
      }
    }
  };

  if (options.recursive) {
    await collectRecursive(rootDir);
    return skillFiles.sort((left, right) => left.localeCompare(right));
  }

  try {
    const entries = await readdir(rootDir, { withFileTypes: true });

    for (const entry of entries) {
      if (!entry.isDirectory() && !entry.isSymbolicLink()) {
        continue;
      }

      const skillPath = path.join(rootDir, entry.name, 'SKILL.md');
      try {
        const skillStats = await stat(skillPath);
        if (skillStats.isFile()) {
          skillFiles.push(skillPath);
        }
      } catch {
        // A partial skill directory should not block discovery of sibling skills.
      }
    }

    return skillFiles.sort((left, right) => left.localeCompare(right));
  } catch {
    return [];
  }
}

/**
 * Reads the `name` and `description` fields from a provider skill markdown file.
 *
 * The metadata is expected in markdown front matter. If a skill omits `name`, the
 * parent directory name is used as a stable fallback so providers can still
 * expose the skill. Missing descriptions are normalized to an empty string.
 */
export async function readProviderSkillMarkdownDefinition(
  skillPath: string,
): Promise<{ name: string; description: string }> {
  const content = await readFile(skillPath, 'utf8');
  return readProviderSkillMarkdownDefinitionFromContent(
    content,
    path.basename(path.dirname(skillPath)),
  );
}

/**
 * Reads the `name` and `description` fields from raw skill markdown content.
 *
 * This keeps filesystem discovery and newly uploaded skill creation aligned on
 * the same front matter parsing rules. `fallbackName` is used when the markdown
 * omits a `name` field so callers still get a stable, non-empty skill id.
 */
export function readProviderSkillMarkdownDefinitionFromContent(
  content: string,
  fallbackName: string,
): { name: string; description: string } {
  const parsed = parseFrontMatter(content);
  const data = readObjectRecord(parsed.data) ?? {};

  return {
    name: readOptionalString(data.name) ?? fallbackName,
    description: readOptionalString(data.description) ?? '',
  };
}

// ---------------------------
//----------------- SESSION SYNCHRONIZER TITLE HELPERS ------------
/**
 * Produces a compact session title suitable for UI rendering and DB storage.
 *
 * Use this when converting provider-native names into a consistent title value.
 * The helper collapses repeated whitespace, trims the result, and truncates it
 * to 120 characters so every provider writes stable and bounded metadata.
 * If the normalized input is empty, it returns the supplied fallback title.
 */
export function normalizeSessionName(rawValue: string | undefined, fallback: string): string {
  const normalized = (rawValue ?? '').replace(/\s+/g, ' ').trim();
  if (!normalized) {
    return fallback;
  }

  return normalized.slice(0, 120);
}

// ---------------------------
//----------------- PROVIDER SESSION VALUE NORMALIZATION UTILITIES ------------
/**
 * Converts provider-native timestamps into ISO strings.
 *
 * Provider CLIs commonly persist epoch timestamps as milliseconds, seconds, or
 * already-formatted date strings. Use this helper when normalizing session
 * metadata or transcript events so every provider writes the same ISO timestamp
 * shape to API responses and database rows.
 */
export function normalizeProviderTimestamp(value: unknown): string {
  if (typeof value === 'number' && Number.isFinite(value) && value > 0) {
    const millis = value < 1_000_000_000_000 ? value * 1000 : value;
    return new Date(millis).toISOString();
  }

  if (typeof value === 'string' && value.trim()) {
    const parsed = Number(value);
    if (Number.isFinite(parsed)) {
      return normalizeProviderTimestamp(parsed);
    }

    const date = new Date(value);
    if (!Number.isNaN(date.getTime())) {
      return date.toISOString();
    }
  }

  return new Date().toISOString();
}

/**
 * Parses a JSON string or narrows an existing object into a plain record.
 *
 * Use this when provider databases store structured JSON inside text columns.
 * Invalid JSON, arrays, and primitive values return `null` so callers can skip
 * malformed optional metadata without hiding the rest of a session transcript.
 */
export function readJsonRecord(value: unknown): AnyRecord | null {
  if (typeof value !== 'string') {
    return readObjectRecord(value);
  }

  try {
    return readObjectRecord(JSON.parse(value));
  } catch {
    return null;
  }
}

// ---------------------------
//----------------- OPENCODE SESSION STORAGE UTILITIES ------------
/**
 * Resolves the OpenCode SQLite session database path.
 *
 * OpenCode stores session, message, part, and project metadata in one shared
 * `opencode.db` file under its XDG data directory. Provider readers and
 * synchronizers should use this path for read-only access and should never store
 * it as a deletable transcript path for an individual app session row.
 */
export function getOpenCodeDatabasePath(): string {
  return path.join(os.homedir(), '.local', 'share', 'opencode', 'opencode.db');
}

/**
 * Decodes an OpenCode text payload that was persisted as a JSON string literal.
 *
 * OpenCode can store the first user prompt (and other text parts) as `"hello"`
 * instead of `hello`. Used by both the OpenCode session reader (transcript
 * history) and the OpenCode synchronizer (session titling) so a session name or
 * message body never surfaces with surrounding quote characters. Only fully
 * quoted, valid JSON string literals are unwrapped; ordinary prose that merely
 * happens to start/end with a quote is returned untouched.
 */
export function unwrapJsonStringLiteral(value: string): string {
  const trimmed = value.trim();
  if (!trimmed.startsWith('"') || !trimmed.endsWith('"')) {
    return value;
  }

  try {
    const parsed = JSON.parse(trimmed);
    return typeof parsed === 'string' ? parsed : value;
  } catch {
    return value;
  }
}

// ---------------------------
//----------------- SAFE DIRECTORY NAME UTILITIES ------------
/**
 * Validates that a user or provider supplied identifier can safely be treated
 * as one leaf directory name under an existing root folder.
 *
 * Use this before composing paths like `<root>/<session-id>/file.db>` to block
 * path traversal and accidental nested paths. The returned string is trimmed but
 * otherwise unchanged so callers can still match the provider's on-disk naming.
 */
export function sanitizeLeafDirectoryName(inputName: string, label = 'directory name'): string {
  const normalized = inputName.trim();
  if (!normalized) {
    throw new Error(`${label} is required.`);
  }

  if (
    normalized.includes('..')
    || normalized.includes(path.posix.sep)
    || normalized.includes(path.win32.sep)
    || normalized !== path.basename(normalized)
  ) {
    throw new Error(`Invalid ${label} "${inputName}".`);
  }

  return normalized;
}

// ---------------------------
//----------------- SESSION SYNCHRONIZER FILESYSTEM HELPERS ------------
/**
 * Watch session artifacts and CLI notification signals. Switch just the affected
 * tree to stat polling if the OS refuses new watches. Initial enumeration covers
 * writes made during setup or handover without replaying every old transcript.
 * Omit since for signals whose consumer already filters stale files.
 */
export function watchSessionFiles(
  root: string,
  options: Pick<ChokidarOptions, 'depth' | 'ignored'> & { since?: number },
  onFile: (event: 'add' | 'change', file: string) => void,
) {
  const { since, ...watchOptions } = options;
  const start = (polling: boolean, catchUpFrom?: number) => {
    let ready = false;
    const watcher = chokidar.watch(root, {
      ...watchOptions,
      followSymlinks: false,
      usePolling: polling,
      interval: 1000,
      binaryInterval: 1000,
    });
    watcher.once('ready', () => { ready = true; });
    watcher.on('add', (file, stats) => {
      if (ready || catchUpFrom === undefined || !stats || stats.mtimeMs >= catchUpFrom) {
        onFile('add', file);
      }
    });
    watcher.on('change', (file) => onFile('change', file));
    watcher.on('error', (error: unknown) => {
      const code = (error as NodeJS.ErrnoException)?.code;
      if (polling || (code !== 'ENOSPC' && code !== 'EMFILE')) {
        console.error('Session file watcher failed', root, error);
        return;
      }
      console.warn(`Session watcher limit (${code}), switching to polling for ${root}`);
      // close() removes listeners synchronously, preventing a second switch.
      void watcher.close();
      const boundary = ready && since !== undefined ? Date.now() - 2000 : since;
      current = start(true, boundary);
    });
    return watcher;
  };
  let current = start(false, since);
  return { close: () => current.close() };
}

/**
 * Recursively discovers files that match one extension, with optional incremental filtering.
 *
 * Provider synchronizers call this to find transcript artifacts under provider
 * home directories. An incremental scan includes newly created files and, when
 * indexed times are supplied, known files modified since their own last update.
 * This catches missed writes even if another scan already advanced the cursor.
 */
export async function findFilesRecursivelyCreatedAfter(
  rootDir: string,
  extension: string,
  lastScanAt: Date | null,
  fileList: string[] = [],
  indexedTimes?: ReadonlyMap<string, number>,
): Promise<string[]> {
  try {
    const entries = await readdir(rootDir, { withFileTypes: true });
    for (const entry of entries) {
      const fullPath = path.join(rootDir, entry.name);

      if (entry.isDirectory()) {
        await findFilesRecursivelyCreatedAfter(fullPath, extension, lastScanAt, fileList, indexedTimes);
        continue;
      }

      if (!entry.isFile() || !entry.name.endsWith(extension)) {
        continue;
      }

      if (!lastScanAt) {
        fileList.push(fullPath);
        continue;
      }

      const fileStat = await stat(fullPath);
      const indexedTime = indexedTimes?.get(fullPath);
      if (fileStat.birthtime > lastScanAt || (indexedTime !== undefined && fileStat.mtime.getTime() > indexedTime)) {
        fileList.push(fullPath);
      }
    }
  } catch {
    // Missing provider folders are expected in first-run or partial setups.
  }

  return fileList;
}

/**
 * Reads file creation/update timestamps and maps them to DB-friendly ISO strings.
 *
 * Session indexers use this to persist `created_at` and `updated_at` metadata
 * when upserting sessions. If the file cannot be read, an empty object is
 * returned so indexing can continue for other files.
 */
export async function readFileTimestamps(
  filePath: string
): Promise<{ createdAt?: string; updatedAt?: string }> {
  try {
    const fileStat = await stat(filePath);
    return {
      createdAt: fileStat.birthtime.toISOString(),
      updatedAt: fileStat.mtime.toISOString(),
    };
  } catch {
    return {};
  }
}

// ---------------------------
//----------------- SESSION SYNCHRONIZER JSONL PARSING HELPERS ------------
/**
 * Builds a first-seen key/value lookup map from a JSONL file.
 *
 * Use this for provider index files where session id -> display name metadata
 * is stored line-by-line. The first value for each key wins, preserving the
 * earliest known label while avoiding repeated map overwrites.
 */
export async function buildLookupMap(
  filePath: string,
  keyField: string,
  valueField: string
): Promise<Map<string, string>> {
  const lookup = new Map<string, string>();

  try {
    const fileStream = fs.createReadStream(filePath);
    const lineReader = readline.createInterface({ input: fileStream, crlfDelay: Infinity });

    for await (const line of lineReader) {
      const trimmed = line.trim();
      if (!trimmed) {
        continue;
      }

      const parsed = JSON.parse(trimmed) as Record<string, unknown>;
      const key = parsed[keyField];
      const value = parsed[valueField];

      if (typeof key === 'string' && typeof value === 'string' && !lookup.has(key)) {
        lookup.set(key, value);
      }
    }
  } catch {
    // Missing or unreadable lookup files should not block session sync.
  }

  return lookup;
}

/**
 * Reads a JSONL file and returns the first extracted payload that matches caller criteria.
 *
 * The caller supplies an `extractor` that validates provider-specific row
 * shapes. This helper centralizes line-by-line parsing and lets indexers stop
 * scanning as soon as one valid row is found.
 */
export async function extractFirstValidJsonlData<T>(
  filePath: string,
  extractor: (parsedJson: unknown) => T | null | undefined
): Promise<T | null> {
  try {
    const fileStream = fs.createReadStream(filePath);
    const lineReader = readline.createInterface({ input: fileStream, crlfDelay: Infinity });

    for await (const line of lineReader) {
      const trimmed = line.trim();
      if (!trimmed) {
        continue;
      }

      const parsed = JSON.parse(trimmed);
      const extracted = extractor(parsed);
      if (extracted) {
        lineReader.close();
        fileStream.close();
        return extracted;
      }
    }
  } catch {
    // Ignore malformed or missing artifacts so full scans keep progressing.
  }

  return null;
}

// ---------------------------
//----------------- CLI PROMPT ARGUMENT UTILITIES ------------
/**
 * Makes a prompt safe to pass as one CLI argument to `.cmd`-shimmed tools on
 * Windows (cursor-agent and opencode installed via npm-style shims).
 *
 * cmd.exe cannot carry newlines inside an argument: everything after the
 * first newline is silently dropped before the target CLI ever sees it, which
 * truncates multi-line prompts and any appended `<images_input>` block.
 * Collapsing newline runs to single spaces loses formatting but never loses
 * content, so runtimes should call this on win32 right before spawning.
 *
 * Used by the cursor and opencode spawn runtimes.
 */
export function flattenPromptForWindowsShell(prompt: string): string {
  if (process.platform !== 'win32' || typeof prompt !== 'string') {
    return prompt;
  }
  return prompt.replace(/\s*\r?\n\s*/g, ' ').trim();
}

// ---------------------------
//----------------- TERMINAL OUTPUT UTILITIES ------------
/**
 * Matches the escape sequences a CLI emits when it believes it is writing to a
 * terminal, in the three shapes those tools actually produce:
 * - OSC (`ESC ]` … terminated by BEL or ST), used for titles and hyperlinks.
 * - CSI (`ESC [`, or the 8-bit `\u009B` introducer that stands in for both
 *   bytes), used for SGR colors and cursor control.
 * - any other ECMA-48 escape sequence: `ESC`, optional intermediate bytes
 *   (`0x20`-`0x2F`), one final byte (`0x30`-`0x7E`), such as `ESC ( B`.
 *
 * OSC and CSI are listed first so their terminators are consumed by the
 * specific alternative rather than by the generic one.
 */
const ANSI_ESCAPE_SEQUENCE_REGEX =
  /\u001B\][^\u0007\u001B]*(?:\u0007|\u001B\\)|(?:\u001B\[|\u009B)[0-?]*[ -/]*[@-~]|\u001B[ -/]*[0-~]/g;

/**
 * Removes ANSI escape sequences from text captured off a CLI's stdout or
 * stderr. Provider runtimes, session readers, and the shell WebSocket share
 * this because every one of them forwards captured process output to a web
 * client that renders plain text: left in, the escapes show up verbatim
 * (`[93m[1m!`) instead of as styling.
 *
 * The result can be empty when the input was styling only, so callers that
 * forward the text should re-check for emptiness after cleaning.
 */
export function stripAnsiSequences(value: string): string {
  return value.replace(ANSI_ESCAPE_SEQUENCE_REGEX, '');
}

const ANSI_TERMINAL_STYLES = {
  reset: '\x1b[0m',
  bright: '\x1b[1m',
  dim: '\x1b[2m',
  cyan: '\x1b[36m',
  green: '\x1b[32m',
  yellow: '\x1b[33m',
  blue: '\x1b[34m',
} as const;

/**
 * Applies the small, consistent ANSI style vocabulary used by backend
 * terminal output. The CLI and server bootstrap share these formatters so
 * status, warning, and startup messages use one implementation. Callers
 * should pass complete display strings and write the returned value directly
 * to stdout or stderr; the reset suffix prevents styling subsequent output.
 */
export const terminalTextStyles = {
  info: (text: string): string =>
    `${ANSI_TERMINAL_STYLES.cyan}${text}${ANSI_TERMINAL_STYLES.reset}`,
  ok: (text: string): string =>
    `${ANSI_TERMINAL_STYLES.green}${text}${ANSI_TERMINAL_STYLES.reset}`,
  warn: (text: string): string =>
    `${ANSI_TERMINAL_STYLES.yellow}${text}${ANSI_TERMINAL_STYLES.reset}`,
  error: (text: string): string =>
    `${ANSI_TERMINAL_STYLES.yellow}${text}${ANSI_TERMINAL_STYLES.reset}`,
  tip: (text: string): string =>
    `${ANSI_TERMINAL_STYLES.blue}${text}${ANSI_TERMINAL_STYLES.reset}`,
  bright: (text: string): string =>
    `${ANSI_TERMINAL_STYLES.bright}${text}${ANSI_TERMINAL_STYLES.reset}`,
  dim: (text: string): string =>
    `${ANSI_TERMINAL_STYLES.dim}${text}${ANSI_TERMINAL_STYLES.reset}`,
};

// ---------------------------
//----------------- RUNTIME PATH RESOLUTION UTILITIES ------------
/**
 * Resolves the directory containing an ES module from `import.meta.url`.
 * Backend entrypoints and feature composition roots use this instead of
 * recreating CommonJS `__dirname` logic.
 */
export function getModuleDirectory(importMetaUrl: string): string {
  return path.dirname(fileURLToPath(importMetaUrl));
}

/**
 * Walks upward to the nearest `server` directory in either source or compiled
 * output. Callers use this stable anchor for server-relative resources.
 */
export function findServerRoot(startDirectory: string): string {
  let currentDirectory = startDirectory;
  while (path.basename(currentDirectory) !== 'server') {
    const parentDirectory = path.dirname(currentDirectory);
    if (parentDirectory === currentDirectory) {
      throw new Error(`Could not resolve the backend server root from "${startDirectory}".`);
    }
    currentDirectory = parentDirectory;
  }
  return currentDirectory;
}

/**
 * Resolves the application root from a source or `dist-server/server` path so
 * package-level resources work identically before and after compilation.
 */
export function findApplicationRoot(startDirectory: string): string {
  const serverRoot = findServerRoot(startDirectory);
  const parentDirectory = path.dirname(serverRoot);
  return path.basename(parentDirectory) === 'dist-server'
    ? path.dirname(parentDirectory)
    : parentDirectory;
}

//----------------- WORKSPACE DISPLAY SCOPE ------------
/** Used by database listings and websocket/project views. Optional deployment settings narrow displayed history;
 * they do not delete records, rewrite native paths, or act as filesystem authorization. */
export function getWorkspaceDisplayScope(): { root: string; provider: string } {
  return {
    root: normalizeProjectPath(process.env.CLOUDCLI_SESSION_ROOT || ''),
    provider: (process.env.CLOUDCLI_SESSION_PROVIDER || '').trim(),
  };
}

/** Used by project lists and session visibility checks. Includes the root itself and complete child path segments,
 * so /home/researcher-other does not match /home/researcher. Uses recorded cwd, without following symlinks. */
export function isWorkspaceProjectVisible(projectPath: string | null | undefined): boolean {
  const { root } = getWorkspaceDisplayScope();
  if (!root) return true;
  if (!projectPath || !path.isAbsolute(projectPath)) return false;
  const candidate = normalizeProjectPath(projectPath);
  const prefix = root.endsWith(path.sep) ? root : `${root}${path.sep}`;
  return candidate === root || candidate.startsWith(prefix);
}

/** Applies the project scope and the historical-provider filter. Explicit agent conversations are visible within the project scope. */
export function isWorkspaceSessionVisible(provider: string, projectPath: string | null | undefined, agentId?: string | null): boolean {
  const scope = getWorkspaceDisplayScope();
  return (Boolean(agentId) || !scope.provider || provider === scope.provider) && isWorkspaceProjectVisible(projectPath);
}
