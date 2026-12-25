import { execFileSync } from 'node:child_process';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';

const [sourcePath, destinationPath, cloudCliBase = '/cloudcli/'] = process.argv.slice(2);
if (!sourcePath || !destinationPath || !/^\/(?:[\w-]+\/)*$/.test(cloudCliBase)) {
  throw new Error('Usage: node scripts/build-linger-web.mjs <Linger checkout> <new destination> [/cloudcli/]');
}
const source = resolve(sourcePath);
const destination = resolve(destinationPath);
if (existsSync(destination)) throw new Error('Choose a new destination directory.');

const revision = execFileSync('git', ['-C', source, 'rev-parse', '--short', 'HEAD'], { encoding: 'utf8' }).trim();
const tag = `linger-cloudcli-web:${revision}-compact`;
const base = cloudCliBase + 'linger-web/';
const workspace = mkdtempSync(join(tmpdir(), 'linger-web-build-'));
const tree = join(workspace, 'source');
let container;

function replace(relative, before, after) {
  const target = join(tree, relative);
  const contents = readFileSync(target, 'utf8');
  if (contents.split(before).length !== 2) throw new Error(`Check the upstream layout in ${relative}`);
  writeFileSync(target, contents.replace(before, after));
}

try {
  const archive = join(workspace, 'source.tar');
  mkdirSync(tree);
  execFileSync('git', ['-C', source, 'archive', '-o', archive, 'HEAD']);
  execFileSync('tar', ['-xf', archive, '-C', tree]);

  replace('apps/web/src/main.tsx', 'createBrowserRouter(createAppRoutes(queryClient, runtime))',
    'createBrowserRouter(createAppRoutes(queryClient, runtime), { basename: import.meta.env.BASE_URL })');
  const chatStyles = readFileSync(new URL('./linger-cloudcli-chat.css', import.meta.url), 'utf8');
  writeFileSync(join(tree, 'apps/web/src/app/cloudcli-chat.css'), chatStyles);
  replace('apps/web/src/main.tsx', 'import "@/app/globals.css";',
    'import "@/app/globals.css";\nimport "@/app/cloudcli-chat.css";');
  replace('apps/web/src/main.tsx', 'installVitePreloadRecovery({ buildId: import.meta.url });',
    `const systemTheme = window.matchMedia("(prefers-color-scheme: dark)");
function syncCloudCliTheme() {
  let mode: unknown;
  try {
    const mirror = localStorage.getItem("user-preferences");
    mode = mirror ? JSON.parse(mirror)?.theme : undefined;
  } catch {
    // The system preference also works without browser storage.
  }
  document.documentElement.dataset.cloudcliTheme =
    mode === "dark" || mode === "light" ? mode : systemTheme.matches ? "dark" : "light";
}
syncCloudCliTheme();
systemTheme.addEventListener("change", syncCloudCliTheme);
window.addEventListener("storage", (event) => {
  if (event.key === "user-preferences" || event.key === null) syncCloudCliTheme();
});

installVitePreloadRecovery({ buildId: import.meta.url });`);
  replace('apps/web/src/features/teamhub/teamhub-base-url.ts', 'new URL("/", globalThis.location?.origin ?? "http://localhost")',
    'new URL(import.meta.env.BASE_URL, globalThis.location?.origin ?? "http://localhost")');
  replace('apps/web/src/features/teamhub/browser-teamhub-runtime.ts', 'new URL("/document-collaboration", location.origin)',
    'new URL("document-collaboration", new URL(import.meta.env.BASE_URL, location.origin))');
  replace('apps/web/src/features/rooms/members/agent-avatar-portrait.tsx', '`/agent-avatars/${appearance.figure}.svg`',
    '`${import.meta.env.BASE_URL}agent-avatars/${appearance.figure}.svg`');
  replace('apps/web/src/features/rooms/members/agent-avatar-motion.tsx', '`/agent-avatar-motion/${figure}.json`',
    '`${import.meta.env.BASE_URL}agent-avatar-motion/${figure}.json`');
  replace('apps/web/src/features/auth/auth-shell.tsx', 'src="/linger-wordmark.svg"',
    'src={import.meta.env.BASE_URL + "linger-wordmark.svg"}');
  replace('apps/web/src/components/ui/brand-mark.tsx', 'src="/favicon.svg"',
    'src={import.meta.env.BASE_URL + "favicon.svg"}');

  const languageFile = 'apps/web/src/i18n/language.ts';
  replace(languageFile, 'function storedLanguage(): Language | undefined {',
    `const DEFAULT_LANGUAGE = "zh-CN" satisfies Language;
const CLOUDCLI_PREFERENCES_KEY = "user-preferences";
const CLOUDCLI_PREFERENCES_URL = ${JSON.stringify(cloudCliBase + 'api/user/preferences')};

function readCloudCliPreferences(): Record<string, unknown> {
  try {
    const mirror = JSON.parse(localStorage.getItem(CLOUDCLI_PREFERENCES_KEY) ?? "{}");
    return mirror && typeof mirror === "object" && !Array.isArray(mirror) ? mirror : {};
  } catch {
    return {};
  }
}

function cloudCliToken() {
  try {
    return localStorage.getItem("auth-token");
  } catch {
    return null;
  }
}

async function cloudCliPreferences(token: string, language?: Language) {
  const headers = new Headers({ Authorization: "Bearer " + token });
  if (language) headers.set("Content-Type", "application/json");
  const response = await fetch(CLOUDCLI_PREFERENCES_URL, {
    method: language ? "PATCH" : "GET",
    headers,
    body: language ? JSON.stringify({ userLanguage: language }) : undefined,
    cache: "no-store",
  });
  if (!response.ok) throw new Error("Could not load or save the CloudCLI language preference.");
  const result = await response.json();
  return result.preferences?.userLanguage;
}

function rememberCloudCliLanguage(language: Language) {
  try {
    localStorage.setItem(CLOUDCLI_PREFERENCES_KEY, JSON.stringify({ ...readCloudCliPreferences(), userLanguage: language }));
    localStorage.setItem("user-language-saved", String(Date.now()));
  } catch {
    // CloudCLI has already saved the choice for the account.
  }
}

function storedLanguage(): Language {`);
  replace(languageFile, '    const stored = localStorage.getItem(LANGUAGE_STORAGE_KEY);\n    return isLanguage(stored) ? stored : undefined;\n  } catch {\n    return undefined;',
    `    const sharedLanguage = readCloudCliPreferences().userLanguage;
    if (cloudCliToken()) return isLanguage(sharedLanguage) ? sharedLanguage : DEFAULT_LANGUAGE;
    const stored = localStorage.getItem(LANGUAGE_STORAGE_KEY);
    return isLanguage(stored) ? stored : DEFAULT_LANGUAGE;
  } catch {
    return DEFAULT_LANGUAGE;`);
  replace(languageFile, 'export async function setLanguage(language: Language) {',
    `export async function setLanguage(language: Language) {
  const token = cloudCliToken();
  if (token) {
    if (await cloudCliPreferences(token, language) !== language || token !== cloudCliToken()) {
      throw new Error("Could not save the CloudCLI language preference.");
    }
    rememberCloudCliLanguage(language);
  }`);
  replace(languageFile, '      if (event.key !== LANGUAGE_STORAGE_KEY) return;\n      void showLanguage(storedLanguage() ?? SOURCE_LANGUAGE).catch(() => {});',
    `      if (event.key !== CLOUDCLI_PREFERENCES_KEY && event.key !== LANGUAGE_STORAGE_KEY) return;
      const language = storedLanguage();
      if (language !== translation.language) void showLanguage(language).catch(() => {});`);
  replace(languageFile, '  if (!language || language === translation.language) return;\n  await showLanguage(language).catch(() => {});',
    `  await showLanguage(language).catch(() => {});
  const token = cloudCliToken();
  if (!token) return;
  const request = latestRequest;
  void cloudCliPreferences(token).then(async (saved) => {
    if (request !== latestRequest || token !== cloudCliToken()) return;
    const next = isLanguage(saved) ? saved : DEFAULT_LANGUAGE;
    if (isLanguage(saved) && readCloudCliPreferences().userLanguage !== saved) {
      rememberCloudCliLanguage(saved);
    }
    if (next !== translation.language) await showLanguage(next);
  }).catch(() => {});`);
  replace('apps/web/index.html', '<html lang="en">', '<html lang="zh-CN">');
  replace('apps/web/src/features/rooms/room-navigation.messages.ts', '  openNavigation: "Open Room navigation",',
    '  openNavigation: "Open Room navigation",\n  backToCloudCli: "Back to CloudCLI",');
  replace('apps/web/src/i18n/locales/zh-CN.json', '    "openNavigation": "打开 Room 导航",',
    '    "openNavigation": "打开 Room 导航",\n    "backToCloudCli": "返回 CloudCLI",');
  replace('apps/web/src/i18n/locales/zh-CN.json', '仅保存在这台设备上。Agent 和其他人写的内容保持原样，不会被翻译。',
    '登录 CloudCLI 后，语言设置会同步到你的 CloudCLI 账户。');
  replace('apps/web/src/features/settings/settings.messages.ts',
    'Saved on this device. Text written by Agents and other people stays as they wrote it.',
    'Your language preference syncs with your CloudCLI account when signed in.');
  replace('apps/web/src/features/rooms/mobile-navigation.tsx', 'import { Menu01Icon }',
    'import { ArrowLeft01Icon, Menu01Icon }');
  replace('apps/web/src/features/rooms/mobile-navigation.tsx', '    <Button\n',
    '    <>\n    <Button\n');
  replace('apps/web/src/features/rooms/mobile-navigation.tsx', '    </Button>\n  );',
    `    </Button>
    <a href=${JSON.stringify(cloudCliBase)}
      aria-label={t(navigationMessages.backToCloudCli)}
      title={t(navigationMessages.backToCloudCli)}
      className="inline-flex min-h-9 shrink-0 items-center gap-1 rounded-full px-1.5 text-xs font-medium text-app-muted hover:bg-accent hover:text-app-ink md:hidden">
      <Icon icon={ArrowLeft01Icon} size={14} />
      <span className="hidden min-[360px]:inline">{t(navigationMessages.backToCloudCli)}</span>
    </a>
    </>
  );`);
  replace('apps/web/src/features/rooms/room-navigation.tsx', '  BookOpen01Icon,', '  ArrowLeft01Icon,\n  BookOpen01Icon,');
  replace('apps/web/src/features/rooms/room-navigation.tsx', '            {accountMenu}',
    `            <a href=${JSON.stringify(cloudCliBase)}
              aria-label={t(navigationMessages.backToCloudCli)}
              title={t(navigationMessages.backToCloudCli)}
              className="room-rail-link flex select-none items-center text-app-muted hover:text-app-ink">
              <RoomRailGlyph icon={ArrowLeft01Icon} />
              <span className="primary-navigation-label truncate">{t(navigationMessages.backToCloudCli)}</span>
            </a>
            {accountMenu}`);

  const rooms = 'apps/web/src/features/rooms';
  writeFileSync(join(tree, rooms, 'starter-room-title.ts'), `import type { Translate } from "@/i18n/language";
import { roomListMessages as m } from "./room-list.messages";

/** Localizes the starter names at display time and retains other workspace names. */
export function starterRoomTitle(name: string, kind: "room" | "agent" | "human" | undefined, t: Translate) {
  if (kind === "room" && name === "Getting Started") return t(m.starterRoom);
  if (kind === "agent" && name === "Research Analyst") return t(m.starterResearchAnalyst);
  if (kind === "agent" && name === "Code Reviewer") return t(m.starterCodeReviewer);
  return name;
}
`);
  replace(`${rooms}/room-list.messages.ts`, '  noMessages: "No messages yet",',
    `  noMessages: "No messages yet",
  starterRoom: "Getting Started",
  starterResearchAnalyst: "Research Analyst",
  starterCodeReviewer: "Code Reviewer",`);
  replace('apps/web/src/i18n/locales/zh-CN.json', '    "noMessages": "暂无消息",',
    `    "noMessages": "暂无消息",
    "starterRoom": "快速入门",
    "starterResearchAnalyst": "研究分析师",
    "starterCodeReviewer": "代码审查员",`);
  const roomNavigation = `${rooms}/room-secondary-navigation.tsx`;
  replace(roomNavigation, 'import { roomListMessages } from "./room-list.messages";',
    'import { roomListMessages } from "./room-list.messages";\nimport { starterRoomTitle } from "./starter-room-title";');
  replace(roomNavigation, '              {visibleChats.map((room) => {\n                if (room.kind === "room")',
    '              {visibleChats.map((room) => {\n                const groupTitle = starterRoomTitle(room.name, "room", t);\n                if (room.kind === "room")');
  replace(roomNavigation, '                          name={room.name}', '                          name={groupTitle}');
  replace(roomNavigation, '                        aria-label={room.name}', '                        aria-label={groupTitle}');
  replace(roomNavigation, '                            {room.name}', '                            {groupTitle}');
  replace(roomNavigation, '                const name = room.direct_peer!.display_name;',
    '                const peer = room.direct_peer!;\n                const name = starterRoomTitle(peer.display_name, peer.kind, t);');
  replace(roomNavigation, '  const displayName = peer.display_name;\n  const inactive = room.direct_peer_active === false;\n  const t = useT();',
    '  const t = useT();\n  const displayName = starterRoomTitle(peer.display_name, peer.kind, t);\n  const inactive = room.direct_peer_active === false;');
  const roomSurface = `${rooms}/room-surface.tsx`;
  replace(roomSurface, 'import { roomSurfaceMessages } from "./room-surface.messages";',
    'import { roomSurfaceMessages } from "./room-surface.messages";\nimport { starterRoomTitle } from "./starter-room-title";');
  replace(roomSurface, '  const headerName =\n    headerPeer?.display_name',
    '  const originalHeaderName =\n    headerPeer?.display_name');
  replace(roomSurface, '      ? headerPeer.display_name\n      : room.name;\n',
    '      ? headerPeer.display_name\n      : room.name;\n  const labelKind = isDirectRoom ? room.direct_peer?.kind : room.kind === "room" ? "room" : undefined;\n  const headerName = starterRoomTitle(originalHeaderName, labelKind, t);\n');
  replace(roomSurface, '            aria-label={room.name}', '            aria-label={headerName}');

  const composer = 'apps/web/src/features/rooms/chat/message-composer.tsx';
  replace(composer, '  ArrowUp02Icon,', '  Attachment01Icon,');
  replace(composer, '  PlusSignIcon,\n  Ppt02Icon,', '  Ppt02Icon,\n  SentIcon,');
  replace(composer, '<Icon icon={PlusSignIcon} size={16} />', '<Icon icon={Attachment01Icon} size={16} />');
  replace(composer, '<Icon icon={ArrowUp02Icon} size={16} />', '<Icon icon={SentIcon} size={16} />');
  replace(composer, '  const hasLeftTools = showAttach || showTools;', '  const hasLeftTools = showAttach;');
  replace(composer, '          {showTools ? modelSwitch : null}\n', '');
  replace(composer, '            {voiceModeControls}', '            {showTools ? modelSwitch : null}\n            {voiceModeControls}');
  const chatPath = 'apps/web/src/features/rooms/chat';
  const speechUI = readFileSync(new URL('./linger-message-speech.tsx', import.meta.url), 'utf8');
  writeFileSync(join(tree, chatPath, 'personal-reply-speech.tsx'), speechUI);
  replace(`${chatPath}/message-row.tsx`, 'import { chatMessages } from "./chat.messages";',
    'import { chatMessages } from "./chat.messages";\nimport { PersonalReplySpeech } from "./personal-reply-speech";');
  replace(`${chatPath}/message-row.tsx`, '        {onOpenThread && message.thread && message.thread.reply_count > 0 ? (',
    `        {isAgent && !message.card && !message.card_title && firstBubbleIndex >= 0 ? (
          <PersonalReplySpeech tenantId={tenantId} roomId={message.room_id} messageId={message.id}
            authorId={message.author.id} longReply={Array.from(message.raw_message).length > 100} />
        ) : null}
        {onOpenThread && message.thread && message.thread.reply_count > 0 ? (`);
  replace(`${chatPath}/chat.messages.ts`, '  moreMessageActions: "More message actions",',
    `  speechPlay: "Play voice reply",
  speechLoading: "Generating audio…",
  speechPause: "Pause voice reply",
  speechResume: "Resume voice reply",
  speechRetry: "Retry voice reply",
  speechFailed: "Could not play the voice reply.",
  moreMessageActions: "More message actions",`);
  replace('apps/web/src/i18n/locales/zh-CN.json', '    "moreMessageActions": "更多消息操作",',
    `    "speechPlay": "播放语音回复",
    "speechLoading": "正在生成语音…",
    "speechPause": "暂停语音",
    "speechResume": "继续播放",
    "speechRetry": "重试语音",
    "speechFailed": "语音播放失败。",
    "moreMessageActions": "更多消息操作",`);
  // A compact module graph keeps the stock UI usable over the public tunnel.
  replace('apps/web/vite.config.ts', 'manifest: command === "build",',
    'manifest: command === "build",\n      rollupOptions: { output: { codeSplitting: false } },');

  const assetCommands = [
    `RUN pnpm --filter @linger/web exec vite build --mode production --base ${base}`,
    `    && pnpm --filter @linger/web exec vite build --mode production --config vite.mermaid-preview.config.ts --base ${base}`,
    '    && pnpm --filter @linger/web exec node --input-type=module -e \'import { prepareProductionAssets } from "./build-assets.mjs"; console.log(await prepareProductionAssets({root:"dist",budget:{brotliBytes:3000000,gzipBytes:4500000,minifiedBytes:16000000}}));\'',
  ];
  const continuation = ' ' + String.fromCharCode(92);
  replace('apps/web/Dockerfile', 'RUN pnpm --filter @linger/web build:assets' + continuation,
    assetCommands.map(line => line + continuation).join('\n'));

  execFileSync('docker', ['build', '-f', join(tree, 'apps/web/Dockerfile'), '-t', tag, tree], { stdio: 'inherit' });
  container = execFileSync('docker', ['create', tag], { encoding: 'utf8' }).trim();
  mkdirSync(destination);
  execFileSync('docker', ['cp', `${container}:/app/apps/web/dist/.`, destination], { stdio: 'inherit' });
  console.log(`Linger ${revision} Web build available at ${destination}`);
} finally {
  if (container) execFileSync('docker', ['rm', container], { stdio: 'ignore' });
  rmSync(workspace, { recursive: true, force: true });
}
