import { remoteBrowserViewer } from './scripts/remote-browser-viewer.mjs'
import { createRequire } from 'node:module'
import { existsSync, readFileSync } from 'node:fs'
import { fileURLToPath, URL } from 'node:url'
import { defineConfig, loadEnv } from 'vite'
import react from '@vitejs/plugin-react'
import { getConnectableHost, normalizeLoopbackHost } from './shared/networkHosts.js'

// The client shows the installed package version so it can be compared against the
// version the server process is actually running. Reading package.json here and
// injecting it keeps the frontend free of imports that reach outside src/.
const pkg = createRequire(import.meta.url)('./package.json')

export default defineConfig(async ({ mode, command }) => {
  // Load env file based on `mode` in the current working directory.
  const env = loadEnv(mode, process.cwd(), '')
  const localSites = new URL('./config/sites.local.json', import.meta.url)
  const hosts = existsSync(localSites) ? JSON.parse(readFileSync(localSites, 'utf8')).sites : undefined
  // Pass only the public web hostnames to the client, never the Android distribution endpoint.
  const siteHosts = {}
  for (const name of ['workspace', 'tools', 'docs', 'comfy', 'process', 'sensor']) {
    if (!hosts) break
    const host = hosts[name]
    if (typeof host !== 'string' || !/^[a-z0-9.-]+$/i.test(host)) throw new Error('Invalid site host: ' + name)
    siteHosts[name] = host
  }

  const configuredHost = env.HOST || '0.0.0.0'
  // if the host is not a loopback address, it should be used directly. 
  // This allows the vite server to EXPOSE all interfaces when the host 
  // is set to '0.0.0.0' or '::', while still using 'localhost' for browser 
  // URLs and proxy targets.
  const host = normalizeLoopbackHost(configuredHost)
  
  const proxyHost = getConnectableHost(configuredHost)
  // TODO: Remove support for legacy PORT variables in all locations in a future major release, leaving only SERVER_PORT.
  const serverPort = env.SERVER_PORT || env.PORT || 3001

  return {
    base: env.VITE_BASE_PATH || '/',
    plugins: [react(), command === 'build' && env.CLOUDCLI_NOVNC_DIRECTORY
      ? await remoteBrowserViewer(env.CLOUDCLI_NOVNC_DIRECTORY) : null],
    define: {
      __APP_VERSION__: JSON.stringify(pkg.version),
      ...(hosts && { 'import.meta.env.VITE_CLOUDCLI_SITE_HOSTS': JSON.stringify(siteHosts) })
    },
    resolve: {
      alias: {
        '@': fileURLToPath(new URL('./src', import.meta.url))
      }
    },
    server: {
      host,
      port: parseInt(env.VITE_PORT) || 5173,
      proxy: {
        '/api': `http://${proxyHost}:${serverPort}`,
        '/ws': {
          target: `ws://${proxyHost}:${serverPort}`,
          ws: true
        },
        '/shell': {
          target: `ws://${proxyHost}:${serverPort}`,
          ws: true
        },
        '/plugin-ws': {
          target: `ws://${proxyHost}:${serverPort}`,
          ws: true
        }
      }
    },
    build: {
      outDir: 'dist',
      chunkSizeWarningLimit: 1000,
      rollupOptions: {
        output: {
          manualChunks: {
            'vendor-react': ['react', 'react-dom', 'react-router-dom'],
            'vendor-codemirror': [
              '@uiw/react-codemirror',
              '@codemirror/lang-css',
              '@codemirror/lang-html',
              '@codemirror/lang-javascript',
              '@codemirror/lang-json',
              '@codemirror/lang-markdown',
              '@codemirror/lang-python',
              '@codemirror/theme-one-dark'
            ],
            'vendor-xterm': ['@xterm/xterm', '@xterm/addon-fit', '@xterm/addon-clipboard', '@xterm/addon-webgl']
          }
        }
      }
    }
  }
})
