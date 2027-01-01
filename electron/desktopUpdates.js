import { createHash } from 'node:crypto';
import { createWriteStream } from 'node:fs';
import { mkdir, mkdtemp, rm } from 'node:fs/promises';
import path from 'node:path';
import { pipeline } from 'node:stream/promises';

const REPO = 'Xplore-LAB/claudecodeui';
const FEED = 'https://api.github.com/repos/' + REPO + '/releases?per_page=30';
const LIMIT = 512 * 1024 * 1024;
const VERSION = /^\d+\.\d+\.\d+-xplore\.\d+$/;

function newer(version, current) {
  if (!VERSION.test(version) || !VERSION.test(current)) return false;
  const parts = value => value.replace('-xplore.', '.').split('.').map(Number);
  const a = parts(version);
  const b = parts(current);
  if (![...a, ...b].every(Number.isSafeInteger)) return false;
  const index = a.findIndex((value, i) => value !== b[i]);
  return index >= 0 && a[index] > b[index];
}

// An installer is usable only after its matching local runtime and checksum are uploaded.
export function desktopRelease(releases, { current, platform, arch, previews }) {
  const os = { win32: 'win', darwin: 'mac' }[platform];
  if (!os || !['arm64', 'x64'].includes(arch) || !Array.isArray(releases) || !VERSION.test(current)) {
    throw new Error('Unsupported desktop release channel');
  }
  let best = null;
  for (const row of releases) {
    if (row?.draft !== false || typeof row.prerelease !== 'boolean' || (row.prerelease && !previews)
        || typeof row.tag_name !== 'string' || !row.tag_name.startsWith('v') || !Array.isArray(row.assets)) continue;
    const version = row.tag_name.slice(1);
    if (!newer(version, best?.version ?? current)) continue;
    const suffix = version + '-' + os + '-' + arch;
    const file = 'cloudcli-desktop-' + suffix + (os === 'win' ? '.exe' : '.dmg');
    const bundle = 'cloudcli-local-server-' + suffix + '.tar.gz';
    const find = name => row.assets.find(asset => asset?.name === name && asset.state === 'uploaded');
    const asset = find(file);
    if (!asset || !find(bundle) || !find(bundle + '.sha256')) continue;
    if (!/^sha256:[a-f0-9]{64}$/.test(asset.digest) || !Number.isSafeInteger(asset.size)
        || asset.size <= 0 || asset.size > LIMIT) throw new Error('Invalid installer metadata');
    best = {
      version, file, preview: row.prerelease, size: asset.size, hash: asset.digest.slice(7),
      url: 'https://github.com/' + REPO + '/releases/download/v' + version + '/' + file,
    };
  }
  return best;
}

export async function downloadInstaller(update, directory, onProgress, request = fetch) {
  const options = { redirect: 'manual', credentials: 'omit', signal: AbortSignal.timeout(600_000) };
  let response = await request(update.url, options);
  if ([302, 307].includes(response.status)) {
    await response.body?.cancel();
    const url = new URL(response.headers.get('location'));
    if (!['https://release-assets.githubusercontent.com', 'https://objects.githubusercontent.com'].includes(url.origin)
      || url.username || url.password) throw new Error('Unexpected download location');
    response = await request(url.href, options);
  }
  if (response.status !== 200 || !response.body) throw new Error('Download unavailable');
  await mkdir(directory, { recursive: true });
  const folder = await mkdtemp(path.join(directory, 'CloudCLI-'));
  const target = path.join(folder, update.file);
  try {
    let received = 0;
    const digest = createHash('sha256');
    await pipeline(response.body, async function* (source) {
      for await (const bytes of source) {
        received += bytes.length;
        if (received > update.size) throw new Error('Unexpected installer size');
        digest.update(bytes);
        onProgress(received / update.size);
        yield bytes;
      }
    }, createWriteStream(target, { flags: 'wx', mode: 0o600 }));
    if (received !== update.size || digest.digest('hex') !== update.hash) throw new Error('Installer verification failed');
    return target;
  } catch (error) {
    await rm(folder, { recursive: true, force: true });
    throw error;
  }
}

// Only native menus can invoke this flow. No IPC from untrusted workspace pages.
export function createDesktopUpdater({ app, dialog, shell, getWindow, getPreviews, request = fetch,
  platform = process.platform, arch = process.arch }) {
  let pending = false;
  let lastPrompt = '';
  const zh = app.getLocale().startsWith('zh');
  const label = (cn, en) => zh ? cn : en;
  const show = options => dialog.showMessageBox(getWindow() || undefined, {
    type: 'info', title: label('CloudCLI 桌面版更新', 'CloudCLI Desktop Update'), ...options,
  });
  return async function check(manual = false) {
    if (pending) return;
    pending = true;
    let interactive = manual;
    const progress = value => getWindow()?.setProgressBar(value);
    try {
      const current = app.getVersion();
      if (!app.isPackaged || !['darwin', 'win32'].includes(platform)) {
        if (manual) await show({ message: label('此环境请从发布页更新。', 'Update this installation from the releases page.') });
        return;
      }
      const previews = getPreviews();
      const response = await request(FEED, { redirect: 'error', credentials: 'omit', signal: AbortSignal.timeout(15_000) });
      if (!response.ok) throw new Error('Release check unavailable');
      const update = desktopRelease(await response.json(), { current, platform, arch, previews });
      if (previews !== getPreviews()) return;
      if (!update) {
        if (manual) await show({ message: label('没有适合这台电脑的新版本', 'No newer installer for this computer'), detail: current });
        return;
      }
      if (!manual && (lastPrompt === update.version || !getWindow()?.isFocused())) return;
      lastPrompt = update.version;
      interactive = true;
      const later = label('稍后', 'Later');
      const result = await show({
        message: (update.preview ? label('测试版 ', 'Preview ') : 'CloudCLI ') + update.version,
        detail: current + ' → ' + update.version + '  ·  ' + Math.ceil(update.size / 1048576) + ' MB',
        buttons: [label('下载更新', 'Download'), later], cancelId: 1, defaultId: 0,
      });
      if (result.response !== 0) return;
      progress(0);
      const target = await downloadInstaller(update, app.getPath('downloads'), progress, request);
      progress(-1);
      const ready = await show({
        message: label('已校验安装包，请先保存工作', 'Installer verified. Save your work before continuing.'),
        detail: target, buttons: [label('打开安装包', 'Open installer'), later], cancelId: 1, defaultId: 1,
      });
      if (ready.response === 0 && await shell.openPath(target)) throw new Error('Could not open installer');
    } catch {
      if (interactive) await show({ type: 'warning', message: label('更新未完成，请重试或查看发布页。', 'Update incomplete. Retry or visit releases.'),
        buttons: [label('查看发布页', 'View releases'), label('关闭', 'Close')], cancelId: 1, defaultId: 1,
      }).then(({ response }) => response === 0 && shell.openExternal('https://github.com/' + REPO + '/releases')).catch(() => {});
    } finally {
      pending = false;
      progress(-1);
    }
  };
}
