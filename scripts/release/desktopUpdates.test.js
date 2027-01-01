import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { mkdtemp, readdir, readFile, rm } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';

import { createDesktopUpdater, desktopRelease, downloadInstaller } from '../../electron/desktopUpdates.js';
import { ServerInstaller } from '../../electron/serverInstaller.js';

const current = '1.37.4-xplore.9';
const win = { current, platform: 'win32', arch: 'x64', previews: false };
const bytes = Buffer.from('fake installer fixture');
const digest = 'sha256:' + createHash('sha256').update(bytes).digest('hex');

function release(revision, prerelease = false, target = 'win-x64') {
  const version = '1.37.4-xplore.' + revision;
  const bundle = 'cloudcli-local-server-' + version + '-' + target + '.tar.gz';
  const exe = 'cloudcli-desktop-' + version + '-' + target + (target.startsWith('win') ? '.exe' : '.dmg');
  return { draft: false, prerelease, tag_name: 'v' + version,
    assets: [exe, bundle, bundle + '.sha256'].map(name => ({
      state: 'uploaded', name, digest, size: bytes.length, browser_download_url: 'https://other.invalid',
    })),
  };
}

test('match platform, architecture, runtime and channel without allowing downgrades', () => {
  const rows = [release(12, true), release(10), release(9), release(15, false, 'mac-arm64'), release(11)];
  const update = desktopRelease(rows, win);
  assert.equal(update.version, '1.37.4-xplore.11');
  assert.equal(update.url, 'https://github.com/Xplore-LAB/claudecodeui/releases/download/v' + update.version + '/' + update.file);
  assert.equal(desktopRelease(rows, { ...win, previews: true }).version, '1.37.4-xplore.12');
  const mac = desktopRelease(rows, { ...win, platform: 'darwin', arch: 'arm64' });
  assert.ok(mac.file.endsWith('-mac-arm64.dmg'));
  assert.equal(desktopRelease(rows, { ...win, platform: 'darwin' }), null);
  const installer = new ServerInstaller({ version: mac.version, arch: 'arm64', platform: 'darwin' });
  assert.equal(installer.getBundleUrl(), mac.url.replace(mac.file, rows[3].assets[1].name));
  const valid = release(14);
  for (const row of [release(8), release(9), { ...valid, draft: true }, { ...valid, tag_name: 'v2.0.0' },
    { ...valid, assets: valid.assets.slice(0, 2) }, { ...valid, assets: valid.assets.slice(1) }]) {
    assert.equal(desktopRelease([row], win), null);
  }
});

test('reject unexpected redirects, corrupt or truncated downloads and clean only the partial download', async t => {
  const root = await mkdtemp(path.join(os.tmpdir(), 'cloudcli-test-'));
  t.after(() => rm(root, { recursive: true, force: true }));
  const update = desktopRelease([release(10)], win);
  for (const response of [new Response('short'), new Response(Buffer.alloc(bytes.length)),
    new Response(Buffer.alloc(bytes.length + 20)), Response.redirect('https://untrusted.invalid')]) {
    await assert.rejects(downloadInstaller(update, root, () => {}, async () => response));
    assert.deepEqual(await readdir(root), []);
  }
});

test('native update asks before download and before opening, suppresses repeated automatic prompts', async t => {
  const root = await mkdtemp(path.join(os.tmpdir(), 'cloudcli-test-'));
  t.after(() => rm(root, { recursive: true, force: true }));
  const events = [];
  const actions = [1, 0, 1, 0, 0];
  const check = createDesktopUpdater({
    ...win, app: { getLocale: () => 'zh', isPackaged: true, getVersion: () => current, getPath: () => root },
    dialog: { showMessageBox: async () => { events.push('ask'); return { response: actions.shift() }; } },
    shell: { openPath: async file => { events.push('open'); assert.deepEqual(await readFile(file), bytes); return ''; } },
    getWindow: () => ({ isFocused: () => true, setProgressBar: () => {} }),
    getPreviews: () => false,
    request: async (url, options) => {
      assert.equal(options.credentials, 'omit');
      if (url.startsWith('https://api.github.com/')) return Response.json([release(11)]);
      if (url.startsWith('https://github.com/')) return Response.redirect('https://release-assets.githubusercontent.com/file');
      events.push('download');
      return new Response(bytes);
    },
  });
  await check();
  await check();
  await check(true);
  await check(true);
  assert.deepEqual(events, ['ask', 'ask', 'download', 'ask', 'ask', 'download', 'ask', 'open']);
});
