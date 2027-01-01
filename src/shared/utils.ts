import { clsx, type ClassValue } from 'clsx';
import { twMerge } from 'tailwind-merge';
import type { TFunction } from 'i18next';

import type { Project, ProjectSession, QuickSettingsTab, RecentConversationListItem, ReleaseInfo, SlashCommand } from '@/shared/types';
import { CHAT_INLINE_TEXT_BYTES, MAX_CHAT_DRAFT_BYTES, XPLORE_RELEASES_URL } from '@/shared/constants';

//----------------- XPLORE RELEASES ------------

/** Only stable Xplore Web versions are comparable. The fourth number is the fork revision. */
function xploreParts(version: string): number[] | null {
  if (!/^\d+\.\d+\.\d+-xplore\.\d+$/.test(version)) return null;
  const numbers = version.replace('-xplore.', '.').split('.').map(Number);
  return numbers.every(Number.isSafeInteger) ? numbers : null;
}

/** Compare the base version first, then the numeric Xplore revision, including double digits. */
export function newerXploreVersion(candidate: string, installed: string): boolean {
  const next = xploreParts(candidate);
  const current = xploreParts(installed);
  if (!next || !current) return false;
  const difference = next.findIndex((part, index) => part !== current[index]);
  return difference >= 0 && next[difference] > current[difference];
}

/** Select only the newest complete Web release from the requested channel. */
export function parseXploreRelease(data: unknown, previews = false): ReleaseInfo | null {
  if (!Array.isArray(data)) return parseRelease(data, previews);
  let best: ReleaseInfo | null = null;
  for (const item of data) {
    const candidate = parseRelease(item, previews);
    if (candidate && (!best || newerXploreVersion(candidate.version, best.version))) best = candidate;
  }
  return best;
}

/** Construct every URL locally, including the platform and runtime pair required by desktop builds. */
function parseRelease(data: unknown, previews: boolean): ReleaseInfo | null {
  if (!data || typeof data !== 'object') return null;
  const raw = data as Record<string, unknown>;
  if (raw.draft !== false || typeof raw.prerelease !== 'boolean' || (raw.prerelease && !previews)
    || typeof raw.tag_name !== 'string') return null;
  const version = raw.tag_name.slice(1);
  if (!raw.tag_name.startsWith('v') || !xploreParts(version) || !Array.isArray(raw.assets)) return null;
  const files = raw.assets.filter(file => typeof file?.name === 'string' && (!file.state || file.state === 'uploaded'))
    .map((file): string => file.name);
  if (!files.includes('CloudCLI-' + version + '-web.tar.gz') || !files.includes('SHA256SUMS')) return null;
  const base = XPLORE_RELEASES_URL + '/download/' + raw.tag_name + '/';
  const downloads = [{ label: 'Web', url: base + 'CloudCLI-' + version + '-web.tar.gz' }];
  for (const os of ['win', 'mac']) {
    for (const arch of ['x64', 'arm64']) {
      const suffix = version + '-' + os + '-' + arch;
      const installer = 'cloudcli-desktop-' + suffix + (os === 'win' ? '.exe' : '.dmg');
      const runtime = 'cloudcli-local-server-' + suffix + '.tar.gz';
      if (!files.includes(installer) || !files.includes(runtime) || !files.includes(runtime + '.sha256')) continue;
      const label = os === 'win' ? 'Windows ' + arch : 'macOS ' + (arch === 'x64' ? 'Intel' : 'Apple Silicon');
      downloads.push({ label, url: base + installer });
    }
  }
  for (const file of files) {
    const apk = /^CloudCLI-Android-(\d+\.\d+\.\d+)-(?:[1-9]\d{0,8}|debug)\.apk$/.exec(file);
    if (apk) downloads.push({ label: 'Android ' + apk[1], url: base + file });
  }
  return {
    version,
    downloads,
    preview: raw.prerelease,
    title: typeof raw.name === 'string' ? raw.name.slice(0, 200) : raw.tag_name,
    body: typeof raw.body === 'string' ? raw.body.slice(0, 12000) : '',
    htmlUrl: XPLORE_RELEASES_URL + '/tag/' + raw.tag_name,
    publishedAt: typeof raw.published_at === 'string' ? raw.published_at : '',
  };
}

// ---------------------------


//----------------- CHAT TEXT ATTACHMENTS ------------

/** Measures the draft as UTF-8, the encoding used for attachment files and terminal limits. */
export function chatDraftBytes(draft: string): number {
  return new TextEncoder().encode(draft).byteLength;
}

/** Prepares a normal send or a complete UTF-8 text attachment, preserving the explicit /ui mode. */
export function prepareChatDraft(draft: string, attachmentMessage: string) {
  const size = chatDraftBytes(draft);
  if (size > MAX_CHAT_DRAFT_BYTES) return null;
  if (size <= CHAT_INLINE_TEXT_BYTES || !draft.trim()) return { message: draft };

  return {
    message: /^\s*\/ui\s+\S/.test(draft) ? `/ui ${attachmentMessage}` : attachmentMessage,
    attachment: new File([draft], 'message.txt', { type: 'text/plain' }),
  };
}

// ---------------------------

//----------------- DEPLOYMENT MODE ------------

/**
 * Indicates whether the app runs in Platform mode (hosted) or OSS mode (self-hosted).
 * Read it to hide or gate features that only exist in one of the two deployments.
 */
export const IS_PLATFORM = import.meta.env?.VITE_IS_PLATFORM === 'true';

// ---------------------------

//----------------- TAILWIND CLASS COMPOSITION ------------

/**
 * Merges conditional class names and resolves conflicting Tailwind utilities so the
 * last-specified utility wins. Use it for every className built from props or state.
 */
export function cn(...inputs: ClassValue[]) {
  return twMerge(clsx(inputs));
}

// ---------------------------

//----------------- IDENTIFIERS ------------

/** Creates a cryptographically random v4 UUID, including on plain HTTP deployments. */
export function createUuid(): string {
  if (typeof crypto.randomUUID === 'function') {
    return crypto.randomUUID();
  }

  const bytes = crypto.getRandomValues(new Uint8Array(16));
  bytes[6] = (bytes[6] & 0x0f) | 0x40;
  bytes[8] = (bytes[8] & 0x3f) | 0x80;
  const hex = Array.from(bytes, byte => byte.toString(16).padStart(2, '0')).join('');
  return [hex.slice(0, 8), hex.slice(8, 12), hex.slice(12, 16), hex.slice(16, 20), hex.slice(20)].join('-');
}

// ---------------------------

//----------------- CLIPBOARD ------------

/**
 * Copies text with `document.execCommand`, the only path that works in browsers or
 * contexts where the async Clipboard API is unavailable. Private to `copyTextToClipboard`.
 */
function fallbackCopyToClipboard(text: string): boolean {
  if (!text || typeof document === 'undefined') {
    return false;
  }

  const previousFocus = document.activeElement;
  const previousSelection = document.getSelection();
  const previousRange = previousSelection?.rangeCount ? previousSelection.getRangeAt(0).cloneRange() : null;
  const previousInput = previousFocus instanceof HTMLInputElement || previousFocus instanceof HTMLTextAreaElement
    ? previousFocus : null;
  const inputSelection = previousInput ? {
    start: previousInput.selectionStart, end: previousInput.selectionEnd, direction: previousInput.selectionDirection,
  } : null;
  const textarea = document.createElement('textarea');
  textarea.value = text;
  textarea.setAttribute('readonly', '');
  textarea.style.position = 'fixed';
  textarea.style.opacity = '0';
  textarea.style.pointerEvents = 'none';

  document.body.appendChild(textarea);
  textarea.focus({ preventScroll: true });
  textarea.select();

  let copied = false;
  try {
    copied = document.execCommand('copy');
  } catch {
    copied = false;
  } finally {
    document.body.removeChild(textarea);
    // The temporary editor must not steal keyboard focus or the user's selection.
    if (previousFocus instanceof HTMLElement && previousFocus.isConnected) {
      previousFocus.focus({ preventScroll: true });
    }
    if (previousRange?.commonAncestorContainer.isConnected) {
      previousSelection?.removeAllRanges();
      previousSelection?.addRange(previousRange);
    }
    if (previousInput?.isConnected && inputSelection?.start != null && inputSelection.end != null) {
      previousInput.setSelectionRange(inputSelection.start, inputSelection.end, inputSelection.direction ?? undefined);
    }
  }

  return copied;
}

/**
 * Copies text to the clipboard, falling back to a hidden textarea when the Clipboard API
 * is blocked. The fallback preserves focus and selection. Resolves to whether the
 * copy succeeded so callers can show copied feedback.
 */
export async function copyTextToClipboard(text: string): Promise<boolean> {
  if (!text) {
    return false;
  }

  let copied = false;

  try {
    if (typeof navigator !== 'undefined' && navigator.clipboard?.writeText) {
      await navigator.clipboard.writeText(text);
      copied = true;
    }
  } catch {
    copied = false;
  }

  if (!copied) {
    copied = fallbackCopyToClipboard(text);
  }

  return copied;
}

// ---------------------------

//----------------- BROWSER DOWNLOADS ------------

/** Saves a locally generated file through the browser's download UI. */
export function downloadGeneratedFile(blob: Blob, filename: string) {
  const url = URL.createObjectURL(blob);
  const link = document.createElement('a');
  link.href = url;
  link.download = filename;
  document.body.append(link);
  link.click();
  link.remove();
  window.setTimeout(() => URL.revokeObjectURL(url), 30_000);
}

// ---------------------------

//----------------- NOTIFICATION SOUND ------------

/** localStorage key holding the user's completion-sound preference. Private to the sound helpers. */
const NOTIFICATION_SOUND_ENABLED_STORAGE_KEY = 'notificationSoundEnabled';

/** The browser's AudioContext constructor, including the webkit-prefixed fallback; undefined outside a browser. */
const AudioContextConstructor =
  typeof window !== 'undefined'
    ? window.AudioContext || (window as typeof window & { webkitAudioContext?: typeof AudioContext }).webkitAudioContext
    : undefined;

/** Lazily created and reused, because browsers cap how many AudioContexts a page may open. */
let audioContext: AudioContext | null = null;

/** Reports whether the user has left completion sounds on; defaults to on when unset. */
export const isNotificationSoundEnabled = (): boolean => {
  if (typeof localStorage === 'undefined') {
    return true;
  }

  return localStorage.getItem(NOTIFICATION_SOUND_ENABLED_STORAGE_KEY) !== 'false';
};

/** Persists the user's completion-sound preference; call it from settings toggles. */
export const setNotificationSoundEnabled = (enabled: boolean): void => {
  if (typeof localStorage === 'undefined') {
    return;
  }

  localStorage.setItem(NOTIFICATION_SOUND_ENABLED_STORAGE_KEY, String(enabled));
};

/** Returns the shared AudioContext, creating it on first use. Private to the sound helpers. */
const getAudioContext = (): AudioContext | null => {
  if (!AudioContextConstructor) {
    return null;
  }

  if (!audioContext) {
    audioContext = new AudioContextConstructor();
  }

  return audioContext;
};

/** Schedules one synthesized sine tone on the shared context. Private to `playNotificationSound`. */
const playTone = (
  context: AudioContext,
  frequency: number,
  startsAt: number,
  duration: number,
  peakVolume: number,
): void => {
  const oscillator = context.createOscillator();
  const gain = context.createGain();

  oscillator.type = 'sine';
  oscillator.frequency.setValueAtTime(frequency, startsAt);

  // Shape the volume so the synthesized tone starts and stops cleanly.
  gain.gain.setValueAtTime(0.0001, startsAt);
  gain.gain.exponentialRampToValueAtTime(peakVolume, startsAt + 0.015);
  gain.gain.exponentialRampToValueAtTime(0.0001, startsAt + duration);

  oscillator.connect(gain);
  gain.connect(context.destination);
  oscillator.start(startsAt);
  oscillator.stop(startsAt + duration + 0.02);
};

/**
 * Plays the two-tone notification chime, honouring the user's preference unless `force`
 * is set (settings previews pass `force` so the user can hear the sound while it is off).
 */
export const playNotificationSound = async ({ force = false } = {}): Promise<void> => {
  if (!force && !isNotificationSoundEnabled()) {
    return;
  }

  const context = getAudioContext();
  if (!context) {
    return;
  }

  try {
    if (context.state === 'suspended') {
      await context.resume();
    }

    const now = context.currentTime;
    playTone(context, 740, now, 0.12, 0.075);
    playTone(context, 988, now + 0.11, 0.16, 0.06);
  } catch (error) {
    // Browsers may block audio until the page receives a user gesture.
    console.warn('Unable to play notification sound:', error);
  }
};

/** Plays the chime for a finished assistant turn; named for the chat call site it serves. */
export const playChatCompletionSound = (options = {}): Promise<void> => playNotificationSound(options);

// ---------------------------

//----------------- DOCUMENT TITLE ------------

/** Browser tab title shown when no project or session is selected. Private to the title helpers. */
const DEFAULT_PAGE_TITLE = 'CloudCLI UI';

/**
 * Resolves the human-readable label for a session: the persisted `summary` (the custom
 * name the sessions API returns for every provider, Cursor included), else the `name` a
 * Cursor session object may carry locally, else the provider's placeholder. Reads the
 * same fields in the same order as the sidebar row, so the header, document title and
 * sidebar never disagree about a session's name.
 */
export const getSessionTitle = (session: ProjectSession, fallback?: string): string => {
  const storedTitle = session.summary || session.name || '';
  return resolveConversationTitle(storedTitle, session.id, session.__provider === 'codex' ? '' : getSessionRecentTopic(session.recentTopic))
    || fallback || (session.__provider === 'cursor' ? 'Untitled Session' : 'New Session');
};

/**
 * Builds the browser tab title for the current selection: the session title when one is
 * open, otherwise the project name, otherwise the app name.
 */
export const getPageTitle = (
  selectedProject: Project | null,
  selectedSession: ProjectSession | null,
): string => {
  if (selectedSession) {
    return getSessionTitle(selectedSession);
  }

  const displayName = selectedProject?.displayName?.trim();
  return displayName ? `${displayName} - ${DEFAULT_PAGE_TITLE}` : DEFAULT_PAGE_TITLE;
};

// ---------------------------

//----------------- SLASH COMMANDS ------------

/**
 * Whether a slash command is a provider skill (as opposed to a built-in or a
 * custom `.md` command). Skills are mapped with `type: 'skill'`; the metadata
 * check catches entries that only carry the skill marker there. Used wherever
 * commands are grouped or executed differently by kind.
 */
export const isSkillCommand = (command: SlashCommand): boolean =>
  command.type === 'skill' || command.metadata?.type === 'skill';

// ---------------------------

//----------------- QUICK SETTINGS PANEL ------------

/** DOM id of a quick settings tab button; pairs with `getQuickSettingsTabPanelId` for aria-controls / aria-labelledby. */
export const getQuickSettingsTabId = (tab: QuickSettingsTab): string => `quick-settings-tab-${tab}`;

/** DOM id of the tabpanel a quick settings tab controls; pairs with `getQuickSettingsTabId`. */
export const getQuickSettingsTabPanelId = (tab: QuickSettingsTab): string => `quick-settings-tabpanel-${tab}`;
//----------------- APPLICATION SERVICE WORKER ------------

/** Used by bootstrap and notification settings to register the worker inside the actual deployment prefix, including /cloudcli/. */
export function registerAppServiceWorker(basePath = import.meta.env.BASE_URL): Promise<ServiceWorkerRegistration> {
  const configured = (window as Window & { __ROUTER_BASENAME__?: string }).__ROUTER_BASENAME__ ?? basePath;
  const scope = `${configured.replace(/\/+$/, '')}/`;
  return navigator.serviceWorker.register(`${scope}sw.js`, { scope });
}

// ---------------------------

//----------------- CONVERSATION LIST METADATA ------------

const PRESENTATION_GUIDANCE_TITLE = /^(?:配置|遵循|使用|启用|应用|configure|follow|enable|use)\s*(?:the\s+)?dsh[- ]ui(?:\s*(?:可[视視]化(?:回[复覆]|[规規][范範]|[说說]明)?|visual repl(?:y|ies)(?: guidelines)?))?[。.!]?$/i;
const BROWSER_GUIDANCE_TITLE = /^(?:切[换換]服[务務]器\s*(?:chrome|[浏瀏][览覽]器)(?:\s*[并並]?[请請](?:用[户戶]|使用者)操作)?|open (?:the )?server browser)[。.!]?$/i;
const TOPIC_PREFIX = /^(?:[总總][结結]最近[话話][题題]|最近[话話][题題]|最近在聊|近[况況]|(?:recent )?topic|summary)\s*[:：]\s*/i;
const TOOL_MARKUP = /<\/?(?:tool[_-](?:call|result)s?|function[_-]calls?)\b[^>]*>/i;
const TOPIC_PROMPT_ECHO = /^(?:根据用户最后一条请求[，,].{0,60}(?:最近话题|主要任务)|用本机模型自动提炼会话近况[。.]?$)/;
const CATEGORIES = [
  { pattern: /众测|眾測|出题|出題|认领|認領|\bxpert\b/i, label: 'categoryTasks', fallback: 'Tasks' },
  { pattern: /科研|论文|論文|文献|文獻|\b(?:paper|research|academic)\b/i, label: 'categoryResearch', fallback: 'Research' },
  { pattern: /运维|維運|部署|巡检|巡檢|\b(?:systemd|ops|uptime)\b/i, label: 'categoryOperations', fallback: 'Operations' },
  { pattern: /开发|開發|代码|程式碼|脚本|腳本|\b(?:cloudcli|codex|development|frontend|backend)\b/i, label: 'categoryDevelopment', fallback: 'Development' },
] as const;

function isClientGuidanceTitle(value: string): boolean {
  return /^<cloudcli-/i.test(value) || PRESENTATION_GUIDANCE_TITLE.test(value) || BROWSER_GUIDANCE_TITLE.test(value);
}

/** Cleans an old model summary before showing it beside a conversation. */
export function getSessionRecentTopic(recentTopic?: string | null): string {
  const topic = recentTopic?.trim().replace(TOPIC_PREFIX, '') || '';
  return TOPIC_PROMPT_ECHO.test(topic) || TOOL_MARKUP.test(topic) || isClientGuidanceTitle(topic) ? '' : topic;
}

function resolveConversationTitle(storedTitle: string, sessionId: string, topic: string): string {
  const title = storedTitle.trim();
  const useTopic = !title || title === sessionId || /^(?:untitled (?:codex )?session|new conversation|new session)$/i.test(title)
    || isClientGuidanceTitle(title);
  return useTopic ? topic : title;
}

/** Resolves the title, latest topic and category shown by the conversation lists and workbench. */
export function describeConversation(conversation: RecentConversationListItem, t: TFunction) {
  const topic = getSessionRecentTopic(conversation.recentTopic);
  const title = resolveConversationTitle(conversation.sessionTitle, conversation.sessionId, conversation.provider === 'codex' ? '' : topic);
  const category = [conversation.projectDisplayName, title, topic]
    .map((value) => value.replace(/[_-]+/g, ' '))
    .map((value) => CATEGORIES.find(({ pattern }) => pattern.test(value)))
    .find(Boolean);
  return {
    title: title || t('recent.untitled', 'Untitled conversation'),
    topic: topic === title ? '' : topic,
    categoryKey: category?.label ?? ('categoryGeneral' as const),
    category: category ? t(`recent.${category.label}`, category.fallback) : t('recent.categoryGeneral', 'General'),
  };
}

// ---------------------------

// ---------------------------
const MINUTES_PER_HOUR = 60;
const MINUTES_PER_DAY = 24 * MINUTES_PER_HOUR;

/** Labels the same Codex quota windows in the sidebar and account dialog. */
export function formatQuotaDuration(minutes: number | null, t: TFunction<'sidebar'>): string {
  if (minutes === null) return t('codexQuota.window');
  if (minutes % MINUTES_PER_DAY === 0) return t('codexQuota.days', { count: minutes / MINUTES_PER_DAY });
  if (minutes % MINUTES_PER_HOUR === 0) return t('codexQuota.hours', { count: minutes / MINUTES_PER_HOUR });
  return t('codexQuota.minutes', { count: minutes });
}
