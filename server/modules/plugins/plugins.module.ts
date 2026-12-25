import fs from 'node:fs';
import path from 'node:path';

import mime from 'mime-types';

import { AppError } from '@/shared/utils.js';
import { createDshGoBridge } from './dsh-go-bridge.service.js';

import {
  getPluginDir, getPluginsConfig, getPluginsDir, installPluginFromGit,
  resolvePluginAssetPath, savePluginsConfig, scanPlugins, uninstallPlugin, updatePluginFromGit,
} from './plugin-registry.service.js';
import {
  getPluginPort, isPluginRunning, startPluginServer, stopPluginServer,
} from './plugin-process.service.js';
import { createPluginsRouter } from './plugins.routes.js';
import { createPluginsService } from './plugins.service.js';

const pluginsService = createPluginsService({
  scanPlugins, readConfig: getPluginsConfig, saveConfig: savePluginsConfig,
  getPluginDirectory: getPluginDir, getPluginsDirectory: getPluginsDir,
  resolveAsset: resolvePluginAssetPath,
  assetIsFile: (assetPath) => { try { return fs.statSync(assetPath).isFile(); } catch { return false; } },
  contentType: (assetPath) => mime.lookup(assetPath) || 'application/octet-stream',
  install: installPluginFromGit,
  update: updatePluginFromGit,
  uninstall: async (pluginName) => { await uninstallPlugin(pluginName); },
  startServer: startPluginServer,
  stopServer: async (pluginName) => { await stopPluginServer(pluginName); },
  getServerPort: getPluginPort, isServerRunning: isPluginRunning,
  joinPath: path.join,
  logError: (message, error) => console.error(message, error),
});

let dshGoBridge: ReturnType<typeof createDshGoBridge> | undefined;

function requireDshGoBridge() {
  if (dshGoBridge) return dshGoBridge;
  const origin = process.env.DSH_GO_BRIDGE_ORIGIN;
  const token = process.env.DSH_GO_BRIDGE_TOKEN;
  const tokenFile = process.env.DSH_GO_BRIDGE_TOKEN_FILE;
  if (!origin || (!token && !tokenFile)) {
    throw new AppError('The local DSH Go bridge is not configured.', { code: 'DSH_GO_DISABLED', statusCode: 503 });
  }
  try {
    const grants = (process.env.DSH_GO_BRIDGE_ACTIONS ?? '').split(',').map(grant => grant.trim()).filter(Boolean);
    const readToken = token || (async () => (await fs.promises.readFile(tokenFile!, 'utf8')).trim());
    dshGoBridge = createDshGoBridge(origin, readToken, grants);
    return dshGoBridge;
  } catch {
    throw new AppError('The local DSH Go bridge configuration is invalid.', { code: 'DSH_GO_CONFIGURATION', statusCode: 503 });
  }
}

/** Plugin router assembled with filesystem, loader, and process adapters. */
export const pluginsRoutes = createPluginsRouter(pluginsService, requireDshGoBridge);
