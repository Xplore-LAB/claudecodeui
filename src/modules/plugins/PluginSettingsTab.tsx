import { useState, type ReactNode } from 'react';
import { useTranslation } from 'react-i18next';
import {
  Activity,
  ArrowUpRight,
  BarChart3,
  BookOpen,
  Calculator,
  Clock,
  Download,
  ExternalLink,
  Github,
  GitBranch,
  Loader2,
  ListTodo,
  RefreshCw,
  ServerCrash,
  ShieldAlert,
  Terminal,
  Trash2,
  type LucideIcon,
} from 'lucide-react';

import { usePaletteOps } from '@/modules/command-palette';
import { ToolSearch } from '@/shared/ui/ToolSearch';
import { usePlugins } from '@/modules/plugins/context/PluginsContext';
import type { Plugin } from '@/shared/types';
import { DshGoPluginPanels } from '@/modules/plugins/DshGoPluginPanels';
import PluginIcon from '@/modules/plugins/PluginIcon';

const STARTER_PLUGIN_URL = 'https://github.com/cloudcli-ai/cloudcli-plugin-starter';
const TERMINAL_PLUGIN_URL = 'https://github.com/cloudcli-ai/cloudcli-plugin-terminal';
const SCHEDULED_PROMPT_PLUGIN_URL = 'https://github.com/grostim/cloudcli-cron';
const PRISM_CLOUDCLI_PLUGIN_URL = 'https://github.com/jakeefr/cloudcli-plugin-prism';
const SESSION_MANAGER_PLUGIN_URL = 'https://github.com/strykereye2/cloudcli-plugin-session-manager';
const TOKEN_COST_CALCULATOR_PLUGIN_URL = 'https://github.com/NightmareAway/cloudcli-plugin-token-cost-calculator';
const TASK_QUEUE_PLUGIN_URL = 'https://github.com/TadMSTR/cloudcli-plugin-task-queue';
const GITHUB_ISSUES_BOARD_PLUGIN_URL = 'https://github.com/szmidtpiotr/claude-github-issue';
const CLAUDE_USAGE_PLUGIN_URL = 'https://github.com/HandyS11/cloudcli-plugin-claude-usage';
const CODEX_USAGE_PLUGIN_URL = 'https://github.com/dongwook-chan/cloudcli-plugin-codex-usage';
const GLM_USAGE_PLUGIN_URL = 'https://github.com/realjustinwu/CloudCLI-GLM-Usage';
const AGENT_MONITOR_PLUGIN_URL = 'https://github.com/notetook/cloudcli-plugin-agent-monitor';

type PluginRecommendation = {
  id: string;
  translationKey: string;
  repoUrl: string;
  installedNames: string[];
  icon: LucideIcon;
  source: 'official' | 'unofficial';
};

const OFFICIAL_PLUGIN_RECOMMENDATIONS: PluginRecommendation[] = [
  {
    id: 'project-stats',
    translationKey: 'starterPlugin',
    repoUrl: STARTER_PLUGIN_URL,
    installedNames: ['project-stats'],
    icon: BarChart3,
    source: 'official',
  },
  {
    id: 'web-terminal',
    translationKey: 'terminalPlugin',
    repoUrl: TERMINAL_PLUGIN_URL,
    installedNames: ['web-terminal'],
    icon: Terminal,
    source: 'official',
  },
];

const UNOFFICIAL_PLUGIN_RECOMMENDATIONS: PluginRecommendation[] = [
  {
    id: 'workspace-scheduled-prompts',
    translationKey: 'scheduledPromptPlugin',
    repoUrl: SCHEDULED_PROMPT_PLUGIN_URL,
    installedNames: ['workspace-scheduled-prompts'],
    icon: Clock,
    source: 'unofficial',
  },
  {
    id: 'prism',
    translationKey: 'prismCloudCLI',
    repoUrl: PRISM_CLOUDCLI_PLUGIN_URL,
    installedNames: ['prism'],
    icon: Activity,
    source: 'unofficial',
  },
  {
    id: 'session-manager',
    translationKey: 'sessionManagerPlugin',
    repoUrl: SESSION_MANAGER_PLUGIN_URL,
    installedNames: ['session-manager'],
    icon: Activity,
    source: 'unofficial',
  },
  {
    id: 'token-cost-calculator',
    translationKey: 'tokenCostCalculatorPlugin',
    repoUrl: TOKEN_COST_CALCULATOR_PLUGIN_URL,
    installedNames: ['token-cost-calculator'],
    icon: Calculator,
    source: 'unofficial',
  },
  {
    id: 'task-queue',
    translationKey: 'taskQueuePlugin',
    repoUrl: TASK_QUEUE_PLUGIN_URL,
    installedNames: ['task-queue'],
    icon: ListTodo,
    source: 'unofficial',
  },
  {
    id: 'claude-github-issue',
    translationKey: 'githubIssuesBoardPlugin',
    repoUrl: GITHUB_ISSUES_BOARD_PLUGIN_URL,
    installedNames: ['claude-github-issue'],
    icon: Github,
    source: 'unofficial',
  },
  {
    id: 'claude-usage',
    translationKey: 'claudeUsagePlugin',
    repoUrl: CLAUDE_USAGE_PLUGIN_URL,
    installedNames: ['claude-usage'],
    icon: BarChart3,
    source: 'unofficial',
  },
  {
    id: 'codex-usage',
    translationKey: 'codexUsagePlugin',
    repoUrl: CODEX_USAGE_PLUGIN_URL,
    installedNames: ['codex-usage'],
    icon: BarChart3,
    source: 'unofficial',
  },
  {
    id: 'glm-usage',
    translationKey: 'glmUsagePlugin',
    repoUrl: GLM_USAGE_PLUGIN_URL,
    installedNames: ['glm-usage'],
    icon: BarChart3,
    source: 'unofficial',
  },
  {
    id: 'agent-monitor',
    translationKey: 'agentMonitorPlugin',
    repoUrl: AGENT_MONITOR_PLUGIN_URL,
    installedNames: ['agent-monitor'],
    icon: Activity,
    source: 'unofficial',
  },
];

function repoSlug(repoUrl: string) {
  return repoUrl.replace(/^https?:\/\/(www\.)?github\.com\//, '');
}

function normalizeRepoUrl(repoUrl: string | null) {
  return repoUrl?.replace(/\.git$/, '').replace(/\/$/, '').toLowerCase() ?? null;
}

function pluginMatchesRecommendation(plugin: Plugin, recommendation: PluginRecommendation) {
  return (
    recommendation.installedNames.includes(plugin.name)
    || normalizeRepoUrl(plugin.repoUrl) === normalizeRepoUrl(recommendation.repoUrl)
  );
}

function catalogEntry(plugin: Plugin) {
  return [...OFFICIAL_PLUGIN_RECOMMENDATIONS, ...UNOFFICIAL_PLUGIN_RECOMMENDATIONS]
    .find(item => pluginMatchesRecommendation(plugin, item));
}

/* ─── Toggle Switch ─────────────────────────────────────────────────────── */
function ToggleSwitch({ checked, disabled, onChange, ariaLabel }: { checked: boolean; disabled: boolean; onChange: (v: boolean) => void; ariaLabel: string }) {
  return (
    <label className="relative inline-flex min-h-11 min-w-11 cursor-pointer select-none items-center justify-center">
      <input
        type="checkbox"
        className="peer sr-only"
        checked={checked} disabled={disabled}
        onChange={(e) => onChange(e.target.checked)}
        aria-label={ariaLabel}
      />
      <div
        className={`
          relative h-5 w-9 rounded-full bg-muted transition-colors
          duration-200 after:absolute
          after:left-[2px] after:top-[2px] after:h-4 after:w-4
          after:rounded-full after:bg-white after:shadow-sm after:transition-transform after:duration-200
          after:content-[''] peer-checked:bg-emerald-500
          peer-checked:after:translate-x-4 peer-focus-visible:ring-2 peer-focus-visible:ring-ring peer-disabled:opacity-50 motion-reduce:after:transition-none
        `}
      />
    </label>
  );
}

/* ─── Server Dot ────────────────────────────────────────────────────────── */
function ServerDot({ running, t }: { running: boolean; t: any }) {
  if (!running) return null;
  return (
    <span className="relative flex items-center gap-1.5">
      <span className="relative flex h-1.5 w-1.5">
        <span className="absolute inline-flex h-full w-full animate-ping rounded-full bg-emerald-400 opacity-75" />
        <span className="relative inline-flex h-1.5 w-1.5 rounded-full bg-emerald-500" />
      </span>
      <span className="font-mono text-xs uppercase tracking-wide text-emerald-600 dark:text-emerald-400">
        {t('pluginSettings.runningStatus')}
      </span>
    </span>
  );
}

/* ─── Plugin Card ───────────────────────────────────────────────────────── */
type PluginCardProps = {
  plugin: Plugin;
  onOpen: () => void;
  toggling: boolean;
  onToggle: (enabled: boolean) => void;
  onUpdate: () => void;
  onUninstall: () => void;
  updating: boolean;
  confirmingUninstall: boolean;
  onCancelUninstall: () => void;
  updateError: string | null;
};

function PluginCard({
  plugin,
  onOpen,
  toggling,
  onToggle,
  onUpdate,
  onUninstall,
  updating,
  confirmingUninstall,
  onCancelUninstall,
  updateError,
}: PluginCardProps) {
  const { t } = useTranslation('settings');
  const localized = catalogEntry(plugin);
  const description = localized ? t('pluginSettings.' + localized.translationKey + '.description', { defaultValue: plugin.description }) : plugin.description;
  const accentColor = plugin.enabled
    ? 'bg-emerald-500'
    : 'bg-muted-foreground/20';

  return (
    <div
      className="relative flex overflow-hidden rounded-2xl border border-border bg-card transition-opacity duration-200"
      aria-busy={toggling || updating}
    >
      {/* Left accent bar */}
      <div className={`w-[3px] flex-shrink-0 ${accentColor} transition-colors duration-300`} />

      <div className="min-w-0 flex-1 p-3 [overflow-wrap:anywhere] sm:p-4">
        {/* Header row */}
        <div className="flex flex-col items-start justify-between gap-2 sm:flex-row sm:gap-3">
          <div className="flex min-w-0 items-center gap-2.5">
            <div className="h-5 w-5 flex-shrink-0 text-foreground/80">
              <PluginIcon
                pluginName={plugin.name}
                iconFile={plugin.icon}
                className="h-5 w-5 [&>svg]:h-full [&>svg]:w-full"
              />
            </div>
            <div className="min-w-0">
              <div className="flex flex-wrap items-center gap-2">
                <span className="text-sm font-semibold leading-snug text-foreground">
                  {plugin.displayName}
                </span>
                <span className="rounded bg-muted px-1.5 py-0.5 text-xs text-muted-foreground">
                  v{plugin.version}
                </span>
                <span className="rounded bg-muted px-1.5 py-0.5 text-xs text-muted-foreground">
                  {t(plugin.enabled ? 'catalog.enabled' : 'catalog.disabled')}
                </span>
                <ServerDot running={!!plugin.serverRunning} t={t} />
              </div>
              {description && (
                <p className="mt-1 text-sm leading-snug text-muted-foreground">
                  {description}
                </p>
              )}
              <div className="mt-1 flex flex-wrap items-center gap-2">
                {plugin.author && (
                  <span className="text-xs text-muted-foreground/60">
                    {plugin.author}
                  </span>
                )}
                {plugin.repoUrl && (
                  <a
                    href={plugin.repoUrl}
                    target="_blank"
                    rel="noopener noreferrer"
                    className="inline-flex min-w-0 max-w-full items-center gap-1 text-xs text-muted-foreground transition-colors hover:text-foreground"
                  >
                    <GitBranch className="h-3 w-3" />
                    <span className="max-w-[200px] truncate">
                      {plugin.repoUrl.replace(/^https?:\/\/(www\.)?github\.com\//, '')}
                    </span>
                  </a>
                )}
              </div>
            </div>
          </div>

          {/* Controls */}
          <div className="flex w-full shrink-0 items-center justify-end gap-1 sm:w-auto">
            {plugin.enabled && <button type="button" className="work-control mr-auto gap-1 px-2 text-sm font-medium text-violet-700 dark:text-violet-300"
              disabled={toggling || updating} onClick={onOpen} aria-label={t('catalog.launchName', { name: plugin.displayName })}>
              {t('catalog.launch')}<ArrowUpRight size={15} />
            </button>}
            <button
              onClick={onUpdate}
              disabled={toggling || updating || !plugin.repoUrl}
              title={plugin.repoUrl ? t('pluginSettings.pullLatest') : t('pluginSettings.noGitRemote')}
              aria-label={t('pluginSettings.pullLatest')}
              className="work-control w-10 text-muted-foreground transition-colors hover:bg-muted hover:text-foreground disabled:opacity-40"
            >
              {updating ? (
                <Loader2 className="h-3.5 w-3.5 animate-spin" />
              ) : (
                <RefreshCw className="h-3.5 w-3.5" />
              )}
            </button>

            <button
              onClick={onUninstall} disabled={toggling || updating}
              title={confirmingUninstall ? t('pluginSettings.confirmUninstall') : t('pluginSettings.uninstallPlugin')}
              aria-label={t('pluginSettings.uninstallPlugin')}
              className={`work-control w-10 transition-colors ${confirmingUninstall
                ? 'bg-red-50 text-red-500 hover:bg-red-100 dark:bg-red-900/20 dark:hover:bg-red-900/30'
                : 'text-muted-foreground hover:bg-muted hover:text-red-500'
                }`}
            >
              <Trash2 className="h-3.5 w-3.5" />
            </button>

            <ToggleSwitch disabled={toggling || updating} checked={plugin.enabled} onChange={onToggle} ariaLabel={`${plugin.enabled ? t('pluginSettings.disable') : t('pluginSettings.enable')} ${plugin.displayName}`} />
          </div>
        </div>

        {/* Confirm uninstall banner */}
        {confirmingUninstall && (
          <div className="mt-3 flex flex-wrap items-center justify-between gap-2 rounded border border-red-200 bg-red-50 px-3 py-2 dark:border-red-800/50 dark:bg-red-950/30">
            <span className="text-sm text-red-600 dark:text-red-400">
              {t('pluginSettings.confirmUninstallMessage', { name: plugin.displayName })}
            </span>
            <div className="flex gap-1.5">
              <button
                onClick={onCancelUninstall}
                className="rounded border border-border px-2.5 py-1 text-sm text-muted-foreground transition-colors hover:bg-muted hover:text-foreground"
              >
                {t('pluginSettings.cancel')}
              </button>
              <button
                onClick={onUninstall} disabled={toggling || updating}
                className="rounded border border-red-300 px-2.5 py-1 text-sm font-medium text-red-600 transition-colors hover:bg-red-100 dark:border-red-700 dark:text-red-400 dark:hover:bg-red-900/30"
              >
                {t('pluginSettings.remove')}
              </button>
            </div>
          </div>
        )}

        {/* Update error */}
        {updateError && (
          <div className="mt-2 flex items-center gap-1.5 text-sm text-red-500">
            <ServerCrash className="h-3.5 w-3.5 flex-shrink-0" />
            <span>{updateError}</span>
          </div>
        )}
      </div>
    </div>
  );
}

/* ─── Recommendation Section ────────────────────────────────────────────── */
function RecommendationSection({
  title,
  description,
  children,
}: {
  title: string;
  description: string;
  children: ReactNode;
}) {
  return (
    <section className="space-y-2">
      <div>
        <h4 className="text-xs font-semibold uppercase tracking-wide text-muted-foreground">
          {title}
        </h4>
        <p className="mt-0.5 text-xs text-muted-foreground/70">
          {description}
        </p>
      </div>
      <div className="space-y-2">
        {children}
      </div>
    </section>
  );
}

/* ─── Plugin Recommendation Card ────────────────────────────────────────── */
function PluginRecommendationCard({
  recommendation,
  onInstall,
  disabled,
  installing,
}: {
  recommendation: PluginRecommendation;
  onInstall: () => void;
  disabled: boolean;
  installing: boolean;
}) {
  const { t } = useTranslation('settings');
  const Icon = recommendation.icon;
  const isOfficial = recommendation.source === 'official';
  const accentClass = isOfficial ? 'bg-blue-500/30' : 'bg-amber-500/40';
  const hoverClass = isOfficial ? 'hover:border-blue-400 dark:hover:border-blue-500' : 'hover:border-amber-400 dark:hover:border-amber-500';
  const iconClass = isOfficial ? 'text-blue-500' : 'text-amber-500';

  return (
    <div className={`relative flex overflow-hidden rounded-lg border border-dashed border-border bg-card transition-all duration-200 ${hoverClass}`}>
      <div className={`w-[3px] flex-shrink-0 ${accentClass}`} />
      <div className="min-w-0 flex-1 p-3 [overflow-wrap:anywhere] sm:p-4">
        <div className="flex flex-col items-start justify-between gap-2 sm:flex-row sm:gap-3">
          <div className="flex min-w-0 items-center gap-2.5">
            <div className={`h-5 w-5 flex-shrink-0 ${iconClass}`}>
              <Icon className="h-5 w-5" />
            </div>
            <div className="min-w-0">
              <div className="flex flex-wrap items-center gap-2">
                <span className="text-sm font-semibold leading-snug text-foreground">
                  {t(`pluginSettings.${recommendation.translationKey}.name`)}
                </span>
                <span className="rounded bg-muted px-1.5 py-0.5 text-xs text-muted-foreground">
                  {t('pluginSettings.tab')}
                </span>
              </div>
              <p className="mt-1 text-sm leading-snug text-muted-foreground">
                {t(`pluginSettings.${recommendation.translationKey}.description`)}
              </p>
              <a
                href={recommendation.repoUrl}
                target="_blank"
                rel="noopener noreferrer"
                className="mt-1 inline-flex max-w-full items-center gap-1 text-xs text-muted-foreground transition-colors hover:text-foreground"
              >
                <GitBranch className="h-3 w-3" />
                {repoSlug(recommendation.repoUrl)}
              </a>
            </div>
          </div>
          <button
            onClick={onInstall}
            disabled={disabled}
            className="flex min-h-11 flex-shrink-0 items-center gap-1.5 rounded-xl bg-foreground px-4 py-2 text-sm font-medium text-background transition-opacity hover:opacity-90 disabled:opacity-50"
          >
            {installing ? (
              <Loader2 className="h-3.5 w-3.5 animate-spin" />
            ) : (
              <Download className="h-3.5 w-3.5" />
            )}
            {installing ? t('pluginSettings.installing') : t(`pluginSettings.${recommendation.translationKey}.install`)}
          </button>
        </div>
      </div>
    </div>
  );
}

/* ─── Main Component ────────────────────────────────────────────────────── */
/** Rendered by the settings module as its Plugins tab, for installing, updating and toggling plugins. */
export default function PluginSettingsTab({ onRunCommand }: { onRunCommand?: () => void } = {}) {
  const { t } = useTranslation('settings');
  const { plugins, loading, pluginsError, refreshPlugins, installPlugin, uninstallPlugin, updatePlugin, togglePlugin } =
    usePlugins();

  const { openPlugin } = usePaletteOps();
  // Search installed manifests and localized catalogue entries with a single query.
  const [query, setQuery] = useState('');
  // Keep installed tools together instead of interleaving them with install actions.
  const [section, setSection] = useState<'installed' | 'discover' | 'bridge'>();
  // Prevent overlapping changes while the plugin host is refreshing its manifests.
  const [toggling, setToggling] = useState<string>();
  // Keep the Git address available until the host confirms installation.
  const [gitUrl, setGitUrl] = useState('');
  const [installing, setInstalling] = useState(false);
  const [installingRecommendation, setInstallingRecommendation] = useState<string | null>(null);
  const [installError, setInstallError] = useState<string | null>(null);
  const [confirmUninstall, setConfirmUninstall] = useState<string | null>(null);
  const [updatingPlugins, setUpdatingPlugins] = useState<Set<string>>(new Set());
  const [updateErrors, setUpdateErrors] = useState<Record<string, string>>({});

  const mutating = Boolean(toggling || installing || installingRecommendation || updatingPlugins.size);

  const handleUpdate = async (name: string) => {
    setUpdatingPlugins((prev) => new Set(prev).add(name));
    setUpdateErrors((prev) => { const next = { ...prev }; delete next[name]; return next; });
    const result = await updatePlugin(name);
    if (!result.success) {
      setUpdateErrors((prev) => ({ ...prev, [name]: result.error || t('pluginSettings.updateFailed') }));
    }
    setUpdatingPlugins((prev) => { const next = new Set(prev); next.delete(name); return next; });
  };

  const handleInstall = async () => {
    if (mutating || !gitUrl.trim()) return;
    setInstalling(true);
    setInstallError(null);
    const result = await installPlugin(gitUrl.trim());
    if (result.success) {
      setGitUrl('');
      setQuery('');
      setSection('installed');
    } else {
      setInstallError(result.error || t('pluginSettings.installFailed'));
    }
    setInstalling(false);
  };

  const handleInstallRecommendation = async (recommendation: PluginRecommendation) => {
    if (mutating) return;
    setInstallingRecommendation(recommendation.id);
    setInstallError(null);
    try {
      const result = await installPlugin(recommendation.repoUrl);
      if (result.success) {
        setQuery('');
        setSection('installed');
      } else {
        setInstallError(result.error || t('pluginSettings.installFailed'));
      }
    } finally {
      setInstallingRecommendation(null);
    }
  };

  const handleUninstall = async (name: string) => {
    if (confirmUninstall !== name) {
      setConfirmUninstall(name);
      return;
    }
    setToggling(name);
    const result = await uninstallPlugin(name);
    setToggling(undefined);
    if (result.success) {
      setConfirmUninstall(null);
    } else {
      setInstallError(result.error || t('pluginSettings.uninstallFailed'));
      setConfirmUninstall(null);
    }
  };

  const isRecommendationInstalled = (recommendation: PluginRecommendation) => {
    return plugins.some((plugin) => pluginMatchesRecommendation(plugin, recommendation));
  };

  const mode = section ?? (plugins.length ? 'installed' : 'discover');
  const words = query.trim().toLowerCase().split(/\s+/);
  const matches = (...values: string[]) => words.every(word => values.join(' ').toLowerCase().includes(word));
  const installed = plugins.filter(plugin => {
    const item = catalogEntry(plugin);
    return matches(plugin.name, plugin.displayName, plugin.description, plugin.author,
      item ? t('pluginSettings.' + item.translationKey + '.name') : '',
      item ? t('pluginSettings.' + item.translationKey + '.description') : '',
      t(plugin.enabled ? 'catalog.enabled' : 'catalog.disabled'));
  });
  const recommended = (item: PluginRecommendation) => !isRecommendationInstalled(item) &&
    matches(item.id, item.repoUrl, t(`pluginSettings.${item.translationKey}.name`), t(`pluginSettings.${item.translationKey}.description`));
  const officialRecommendations = OFFICIAL_PLUGIN_RECOMMENDATIONS.filter(recommended);
  const unofficialRecommendations = UNOFFICIAL_PLUGIN_RECOMMENDATIONS.filter(recommended);

  const renderPluginCard = (plugin: Plugin) => {
    const handleToggle = async (enabled: boolean) => {
      if (mutating) return;
      setToggling(plugin.name);
      setInstallError(null);
      const r = await togglePlugin(plugin.name, enabled);
      setToggling(undefined);
      if (!r.success) {
        setInstallError(r.error || t('pluginSettings.toggleFailed'));
      }
    };

    return (
      <PluginCard
        key={plugin.name}
        plugin={plugin}
        toggling={mutating}
        onOpen={() => {
          if (openPlugin(plugin.name)) onRunCommand?.();
          else setInstallError(t('catalog.noProject'));
        }}
        onToggle={(enabled) => void handleToggle(enabled)}
        onUpdate={() => void handleUpdate(plugin.name)}
        onUninstall={() => void handleUninstall(plugin.name)}
        updating={updatingPlugins.has(plugin.name)}
        confirmingUninstall={confirmUninstall === plugin.name}
        onCancelUninstall={() => setConfirmUninstall(null)}
        updateError={updateErrors[plugin.name] ?? null}
      />
    );
  };

  return (
    <div className="space-y-4">
      <div className="flex items-center justify-between gap-2">
        <h3 className="text-base font-semibold">{t('pluginSettings.title')}</h3>
        <button type="button" className="work-control gap-2 px-2 text-xs text-muted-foreground" disabled={loading || mutating} onClick={() => void refreshPlugins()}>
          <RefreshCw size={14} />{t('catalog.refresh')}
        </button>
      </div>
      <div className="flex gap-1 rounded-2xl bg-muted p-1">
        {(['installed', 'discover', 'bridge'] as const).map(key =>
          <button type="button" key={key} aria-pressed={key === mode}
            className="min-h-11 min-w-0 flex-1 rounded-xl px-1 text-xs font-medium text-muted-foreground aria-pressed:bg-card aria-pressed:text-foreground aria-pressed:shadow-sm sm:text-sm"
            onClick={() => { setSection(key); setQuery(''); setConfirmUninstall(null); }}>
            {t('catalog.' + key)}{key === 'installed' && ' · ' + plugins.length}
          </button>)}
      </div>
      {mode !== 'bridge' && <ToolSearch label={t('catalog.search')} value={query}
        onChange={value => { setQuery(value); setConfirmUninstall(null); }} />}
      {pluginsError && <p role="alert" className="text-sm text-destructive">{pluginsError}</p>}
      {installError && <p role="alert" className="text-sm text-destructive">{installError}</p>}
      {mode === 'bridge' ? <DshGoPluginPanels autoLoad onRunCommand={onRunCommand} /> : <>
      {loading ? <div role="status" className="py-6 text-center text-sm text-muted-foreground">{t('pluginSettings.scanningPlugins')}</div> :
        mode === 'installed' ? <div className="space-y-3">
          {installed.map(renderPluginCard)}
          {!installed.length && <p role="status" className="py-5 text-center text-sm text-muted-foreground">{t(query ? 'catalog.noResults' : 'pluginSettings.noPluginsInstalled')}</p>}
        </div> : <>
          {/* Install from Git — compact */}
          <div className="flex items-center gap-0 overflow-hidden rounded-2xl border border-border bg-card">
            <span className="flex-shrink-0 pl-3 pr-1 text-muted-foreground/40">
              <GitBranch className="h-3.5 w-3.5" />
            </span>
            <input
              type="text"
              value={gitUrl} disabled={mutating}
              onChange={(e) => {
                setGitUrl(e.target.value);
                setInstallError(null);
              }}
              placeholder={t('pluginSettings.installPlaceholder')}
              aria-label={t('pluginSettings.installAriaLabel')}
              className="min-w-0 flex-1 bg-transparent px-2 py-2.5 text-base text-foreground placeholder:text-muted-foreground/70 focus:outline-none md:text-sm"
              onKeyDown={(e) => {
                if (e.key === 'Enter' && !e.nativeEvent.isComposing) void handleInstall();
              }}
            />
            <button
              onClick={handleInstall}
              disabled={mutating || !gitUrl.trim()}
              className="flex-shrink-0 border-l border-border bg-foreground px-4 py-2.5 text-sm font-medium text-background transition-opacity hover:opacity-90 disabled:opacity-30"
            >
              {installing ? (
                <Loader2 className="h-4 w-4 animate-spin" />
              ) : (
                t('pluginSettings.installButton')
              )}
            </button>
          </div>

          <p className="flex items-start gap-1.5 text-xs leading-snug text-muted-foreground">
            <ShieldAlert className="mt-px h-3 w-3 flex-shrink-0" />
            <span>
              {t('pluginSettings.securityWarning')}
            </span>
          </p>

          {!officialRecommendations.length && !unofficialRecommendations.length && <p role="status" className="text-sm text-muted-foreground">{t('catalog.noResults')}</p>}
            <div className="space-y-4">
              {officialRecommendations.length > 0 && (
                <RecommendationSection
                  title={t('pluginSettings.sections.officialTitle')}
                  description={t('pluginSettings.sections.officialDescription')}
                >
                  {officialRecommendations.map((recommendation) => (
                    <PluginRecommendationCard
                      key={recommendation.id}
                      recommendation={recommendation}
                      onInstall={() => void handleInstallRecommendation(recommendation)}
                      disabled={mutating}
                      installing={installingRecommendation === recommendation.id}
                    />
                  ))}
                </RecommendationSection>
              )}

              {unofficialRecommendations.length > 0 && (
                <RecommendationSection
                  title={t('pluginSettings.sections.unofficialTitle')}
                  description={t('pluginSettings.sections.unofficialDescription')}
                >
                  {unofficialRecommendations.map((recommendation) => (
                    <PluginRecommendationCard
                      key={recommendation.id}
                      recommendation={recommendation}
                      onInstall={() => void handleInstallRecommendation(recommendation)}
                      disabled={mutating}
                      installing={installingRecommendation === recommendation.id}
                    />
                  ))}
                </RecommendationSection>
              )}
            </div>

          {/* Starter plugin */}
          <div className="flex flex-wrap items-center justify-center gap-3 border-t border-border/50 pt-2">
            <BookOpen className="h-3.5 w-3.5 flex-shrink-0 text-muted-foreground/40" />
            <span className="text-xs text-muted-foreground/60">
              {t('pluginSettings.starterPluginLabel')}
            </span>
            <span className="text-muted-foreground/20">·</span>
            <a
              href={STARTER_PLUGIN_URL}
              target="_blank"
              rel="noopener noreferrer"
              className="inline-flex min-w-0 max-w-full items-center gap-1 text-xs text-muted-foreground transition-colors hover:text-foreground"
            >
              {t('pluginSettings.starter')} <ExternalLink className="h-2.5 w-2.5" />
            </a>
            <span className="text-muted-foreground/20">·</span>
            <a
              href="https://cloudcli.ai/docs/plugin-overview"
              target="_blank"
              rel="noopener noreferrer"
              className="inline-flex min-w-0 max-w-full items-center gap-1 text-xs text-muted-foreground transition-colors hover:text-foreground"
            >
              {t('pluginSettings.docs')} <ExternalLink className="h-2.5 w-2.5" />
            </a>
          </div>
        </>}
      </>}
    </div>
  );
}
