import { useState } from 'react';
import type { ReactNode } from 'react';
import { LayoutGrid, Settings, ArrowUpCircle, AlertTriangle, MoreHorizontal, Bug, ExternalLink, LayoutList } from 'lucide-react';
import type { TFunction } from 'i18next';

import { PopupDetails } from '@/shared/ui';
import { LingerNavLink } from '@/modules/linger';
import { useServerHealth } from '@/shared/hooks/useServerHealth';
import { HostPanelButton } from '@/modules/host-panel';
import type { ReleaseInfo } from '@/shared/types';
import { CpolarSitesButton } from '@/modules/cpolar-sites';
import SidebarAgyQuota from '@/modules/sidebar/SidebarAgyQuota';
import SidebarCodexQuota from '@/modules/sidebar/SidebarCodexQuota';
import { SidebarRemoteBrowserButton } from '@/modules/sidebar/SidebarRemoteBrowserButton';
import SidebarServerButton from '@/modules/sidebar/SidebarServerButton';

type SidebarFooterProps = {
  compactTools?: boolean;
  generalTools?: ReactNode;
  selectedCodexSessionId?: string | null;
  updateAvailable: boolean;
  restartRequired: boolean;
  releaseInfo: ReleaseInfo | null;
  latestVersion: string | null;
  currentVersion: string;
  onShowVersionModal: () => void;
  onShowSettings: () => void;
  onOpenWorkbench: () => void;
  t: TFunction;
};

/** Used by SidebarContent for compact settings, release status and secondary links. */
export default function SidebarFooter({ selectedCodexSessionId = null, updateAvailable, restartRequired, latestVersion, currentVersion,
  onShowVersionModal, onShowSettings, onOpenWorkbench, t, compactTools, generalTools,
}: SidebarFooterProps) {
  const { hostPanel } = useServerHealth();
  // Keep account polling mounted when the compact drawer hides secondary tools.
  const [toolsOpen, setToolsOpen] = useState(false);
  const quotas = <>
    <SidebarAgyQuota />
    <SidebarCodexQuota selectedCodexSessionId={selectedCodexSessionId} />
  </>;
  return (
    <footer className="desktop-sidebar-footer shrink-0 border-t border-border/50 px-2 pt-1.5" style={{ paddingBottom: 'max(6px, env(safe-area-inset-bottom, 0px))' }}>
      {restartRequired && <p className="mb-2 flex items-center gap-2 px-2 text-xs text-amber-600"><AlertTriangle className="h-3.5 w-3.5" />{t('version.restartRequired')}</p>}
      {updateAvailable && <button type="button" onClick={onShowVersionModal} className="mb-2 flex w-full items-center gap-2 rounded-lg px-2 py-1 text-left text-xs text-muted-foreground hover:bg-accent">
        <ArrowUpCircle className="h-3.5 w-3.5" /><span className="truncate">{t('version.updateAvailable')} {latestVersion}</span>
      </button>}
      {compactTools ? (
        <div hidden={!toolsOpen} className="sidebar-tool-panel">
          <div className="flex items-center justify-between gap-2">
            {generalTools}<LingerNavLink />
          </div>
          {quotas}
        </div>
      ) : quotas}
      <div className="sidebar-utilities flex items-center gap-0.5">
        {compactTools && <button type="button" aria-expanded={toolsOpen} onClick={() => setToolsOpen(open => !open)}
          title={t('actions.toolsAndUsage', { defaultValue: 'Tools and usage' })}
          aria-label={t('actions.toolsAndUsage', { defaultValue: 'Tools and usage' })}
          className="flex h-10 min-w-0 flex-1 items-center justify-center gap-1 rounded-lg text-sm text-foreground aria-expanded:bg-accent">
          <LayoutGrid size={17} aria-hidden /><span className="truncate">{t('actions.tools', { defaultValue: 'Tools' })}</span>
        </button>}
        <button type="button" onClick={onShowSettings} title={t('actions.settings')} className="flex h-9 min-w-0 flex-1 items-center gap-1.5 rounded-lg px-1.5 text-sm text-foreground hover:bg-accent">
          <Settings className="h-[18px] w-[18px] text-muted-foreground" strokeWidth={1.7} /><span className="truncate">{t('actions.settings')}</span>
        </button>
        {hostPanel && <HostPanelButton compact />}
        <SidebarServerButton compact t={t} />
        <SidebarRemoteBrowserButton compact t={t} />
        <CpolarSitesButton compact />
        <PopupDetails closeOnSelect className="group relative">
          <summary aria-label={t('actions.more')} className="flex h-8 w-8 cursor-pointer list-none items-center justify-center rounded-lg text-muted-foreground hover:bg-accent [&::-webkit-details-marker]:hidden"><MoreHorizontal className="h-4 w-4" /></summary>
          <div className="absolute bottom-full right-0 z-50 mb-2 w-52 rounded-xl border border-border bg-popover p-1.5 text-sm shadow-lg">
            <button type="button" aria-haspopup="dialog" className="flex w-full items-center gap-2 rounded-lg px-3 py-2 text-left hover:bg-accent"
              onClick={onOpenWorkbench}>
              <LayoutList className="h-4 w-4" aria-hidden="true" />{t('workbench.title')}
            </button>
            <a href="https://github.com/siteboon/claudecodeui/issues/new" target="_blank" rel="noopener noreferrer" className="flex items-center gap-2 rounded-lg px-3 py-2 hover:bg-accent"><Bug className="h-4 w-4" />{t('actions.reportIssue')}</a>
            <a href="https://discord.gg/buxwujPNRE" target="_blank" rel="noopener noreferrer" className="flex items-center gap-2 rounded-lg px-3 py-2 hover:bg-accent"><ExternalLink className="h-4 w-4" />{t('actions.joinCommunity')}</a>
            <button type="button" onClick={onShowVersionModal} className="w-full rounded-lg px-3 py-2 text-left text-xs text-muted-foreground hover:bg-accent">CloudCLI · v{currentVersion}</button>
          </div>
        </PopupDetails>
      </div>
    </footer>
  );
}
