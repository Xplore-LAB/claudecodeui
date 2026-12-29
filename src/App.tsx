import { lazy, Suspense } from 'react';
import { BrowserRouter as Router, Navigate, Outlet, Route, Routes, useParams } from 'react-router-dom';
import { I18nextProvider, useTranslation } from 'react-i18next';

import { ThemeProvider } from '@/shared/context/ThemeContext';
import { UiPreferencesProvider } from '@/shared/context/UiPreferencesContext';
import { AuthProvider, ProtectedRoute } from '@/modules/auth';
import { TaskMasterProvider,TasksSettingsProvider } from '@/modules/task-master';
import { WebSocketProvider } from '@/shared/context/WebSocketContext';
import { PluginsProvider } from '@/modules/plugins';
import { ProjectWorkspaceRoute } from '@/modules/project-workspace';
import { i18n } from '@/modules/i18n';
import { DeviceNotificationSync } from '@/modules/device-notifications';
import { OxygenAnalysisPage } from '@/modules/oxygen-analysis';
import { RemoteBrowserProvider } from '@/modules/remote-browser';

const DEPLOYMENT_ASSET_DIRECTORIES = new Set(['assets', 'static', 'icons', 'images']);
const LingerPage = lazy(() => import('@/modules/linger/LingerPage').then(module => ({ default: module.LingerPage })));

function LingerLoading() {
  const { t } = useTranslation('common');
  return <div role="status" className="p-6 text-sm text-muted-foreground">{t('linger.opening')}</div>;
}

/**
 * Detect the router basename from explicit runtime config or deployment hints.
 *
 * CloudCLI can be served from a path prefix by a reverse proxy, for example:
 *   /ai/manifest.json
 *   /ai/assets/index-abc123.js
 *   /ai/icons/icon-192x192.png
 *
 * React Router needs that prefix as its basename, but the packaged app should
 * also keep working when served directly from the domain root. The direct-root
 * case is easy to misread because asset URLs such as /icons/icon-192x192.png
 * contain a directory even though there is no application basename.
 */
function detectRouterBasename() {
  // Deployments can pin the router basename by setting window.__ROUTER_BASENAME__ in
  // index.html, so read it through a local widening instead of augmenting global Window.
  const explicitBasename =
    typeof window !== 'undefined'
      ? (window as Window & { __ROUTER_BASENAME__?: string }).__ROUTER_BASENAME__ || ''
      : '';
  if (explicitBasename) {
    // Keep the deployment escape hatch authoritative. A trailing slash is
    // harmless for humans but React Router expects a normalized basename.
    return explicitBasename.replace(/\/+$/, '');
  }

  if (typeof window === 'undefined' || typeof document === 'undefined') {
    return '';
  }

  const candidatePaths = [
    { kind: 'manifest' as const, value: document.querySelector('link[rel="manifest"]')?.getAttribute('href') },
    { kind: 'script' as const, value: document.querySelector('script[type="module"][src]')?.getAttribute('src') },
    ...Array.from(
      document.querySelectorAll(
        'link[rel~="icon"][href], link[rel="apple-touch-icon"][href], link[rel="apple-touch-icon-precomposed"][href], link[rel="mask-icon"][href]'
      )
    ).map((node) => ({
      kind: 'icon' as const,
      value: node.getAttribute('href'),
    })),
  ].filter((candidate): candidate is { kind: 'manifest' | 'script' | 'icon'; value: string } => Boolean(candidate.value));

  let detectedBasename = '';
  for (const candidate of candidatePaths) {
    try {
      const candidateUrl = new URL(candidate.value, document.baseURI || window.location.href);
      if (candidateUrl.origin !== window.location.origin) {
        continue;
      }

      const pathname = candidateUrl.pathname;
      const normalizedPathname = pathname.replace(/\/+$/, '');

      let normalized = '';
      if (candidate.kind === 'script') {
        const match = normalizedPathname.match(/^(.*)\/assets\//);
        normalized = match?.[1] ? match[1].replace(/\/+$/, '') : '';
      } else {
        const manifestMatch = normalizedPathname.match(/^(.*)\/(?:manifest\.json|site\.webmanifest)$/);
        const iconMatch = normalizedPathname.match(
          /^(.*)\/(?:favicon(?:\.[^/]+)?|apple-touch-icon(?:-[^/]+)?(?:\.[^/]+)?|mask-icon(?:\.[^/]+)?|[^/]*icon[^/]*)$/
        );
        const match = candidate.kind === 'manifest' ? manifestMatch : iconMatch;
        if (match?.[1]) {
          const segments = match[1].split('/').filter(Boolean);

          // Strip directories that describe where static files live, not where
          // the app is mounted. This must also run for a single segment:
          //   /icons/icon-192x192.png       -> ''
          //   /ai/icons/icon-192x192.png    -> '/ai'
          // The previous implementation only stripped while more than one
          // segment remained, which incorrectly turned root deployments into a
          // Router basename of /icons and caused a blank page after login.
          while (segments.length > 0 && DEPLOYMENT_ASSET_DIRECTORIES.has(segments[segments.length - 1])) {
            segments.pop();
          }

          normalized = segments.length > 0 ? `/${segments.join('/')}` : '';
        }
      }

      if (normalized.length > detectedBasename.length) {
        detectedBasename = normalized;
      }
    } catch {
      // Ignore invalid candidate URLs and continue checking other hints.
    }
  }

  return detectedBasename;
}

function LegacyViewerRedirect() {
  const { sessionId } = useParams<{ sessionId?: string }>();
  return <Navigate to={sessionId ? `/session/${encodeURIComponent(sessionId)}` : '/'} replace />;
}

function InteractiveWorkspaceProviders() {
  return (
    <WebSocketProvider>
      <DeviceNotificationSync />
      <PluginsProvider>
        <TasksSettingsProvider>
          <TaskMasterProvider><Outlet /></TaskMasterProvider>
        </TasksSettingsProvider>
      </PluginsProvider>
    </WebSocketProvider>
  );
}

/** Rendered by main.tsx; mounts the shared providers, the auth gate and the project workspace routes. */
export default function App() {
  const routerBasename = detectRouterBasename();

  return (
    <I18nextProvider i18n={i18n}>
      <ThemeProvider>
        <UiPreferencesProvider>
          <AuthProvider>
            <ProtectedRoute>
              <Suspense fallback={<div data-launch-pending role="status" className="flex min-h-screen items-center justify-center bg-background text-sm text-muted-foreground">Loading CloudCLI…</div>}>
                <Router basename={routerBasename}>
                  <Routes>
                    <Route path="/viewer/:sessionId?" element={<LegacyViewerRedirect />} />
                    <Route element={<InteractiveWorkspaceProviders />}>
                      <Route path="/" element={<RemoteBrowserProvider><ProjectWorkspaceRoute /></RemoteBrowserProvider>} />
                      <Route path="/session/:sessionId" element={<RemoteBrowserProvider><ProjectWorkspaceRoute /></RemoteBrowserProvider>} />
                      <Route path="/cpolar-sites" element={<Navigate to="/" replace />} />
                      <Route path="/oxygen-analysis" element={<OxygenAnalysisPage />} />
                      <Route path="/linger/:section?" element={
                        <Suspense fallback={<LingerLoading />}>
                          <LingerPage />
                        </Suspense>
                      } />
                    </Route>
                  </Routes>
                </Router>
              </Suspense>
            </ProtectedRoute>
          </AuthProvider>
        </UiPreferencesProvider>
      </ThemeProvider>
    </I18nextProvider>
  );
}
