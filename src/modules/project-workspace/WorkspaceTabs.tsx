import { Fragment } from 'react';
import type { Dispatch, KeyboardEvent, SetStateAction } from 'react';
import { useTranslation } from 'react-i18next';

import { Tooltip, PillBar, Pill } from '@/shared/ui';
import type { AppTab } from '@/shared/types';
import { useWorkspaceTabs } from '@/modules/project-workspace/hooks/useWorkspaceTabs';
import { PluginIcon } from '@/modules/plugins';

type WorkspaceTabsProps = {
  activeTab: AppTab;
  placement: 'workspace' | 'general';
  setActiveTab: Dispatch<SetStateAction<AppTab>>;
  shouldShowTasksTab?: boolean;
  shouldShowBrowserTab?: boolean;
  showLabels?: boolean;
  hideLiveTerminal?: boolean;
};

const GENERAL_TAB_IDS = new Set<AppTab>(['shell', 'papers', 'browser', 'plugin:agent-monitor', 'plugin:web-terminal']);

/** Used by WorkspaceHeader and ProjectSidebarRegion to render their respective workspace and general tool tabs. */
export default function WorkspaceTabs({
  activeTab,
  placement,
  setActiveTab,
  shouldShowTasksTab,
  shouldShowBrowserTab,
  showLabels = false,
  hideLiveTerminal = false,
}: WorkspaceTabsProps) {
  const { t } = useTranslation();
  const tabs = useWorkspaceTabs({ shouldShowTasksTab, shouldShowBrowserTab, hideLiveTerminal }).filter(
    (tab) => GENERAL_TAB_IDS.has(tab.id) === (placement === 'general'),
  );
  const selectedIndex = tabs.findIndex(({ id }) => id === activeTab);
  const label = placement === 'general'
    ? t('tabs.generalTools')
    : t('tabs.views', { defaultValue: 'Workspace views' });

  const handleTabKeyDown = (event: KeyboardEvent<HTMLButtonElement>) => {
    const tabList = event.currentTarget.closest('[role="tablist"]');
    if (!tabList) return;

    const tabButtons = Array.from(tabList.querySelectorAll<HTMLButtonElement>('[role="tab"]'));
    const currentIndex = tabButtons.indexOf(event.currentTarget);
    let nextIndex: number;

    if (event.key === 'ArrowRight') nextIndex = (currentIndex + 1) % tabButtons.length;
    else if (event.key === 'ArrowLeft') nextIndex = (currentIndex - 1 + tabButtons.length) % tabButtons.length;
    else if (event.key === 'Home') nextIndex = 0;
    else if (event.key === 'End') nextIndex = tabButtons.length - 1;
    else return;

    event.preventDefault();
    tabButtons[nextIndex]?.focus();
    tabButtons[nextIndex]?.click();
  };

  return (
    <PillBar
      role="tablist"
      aria-label={label}
      className="desktop-workspace-tabs min-w-max border-0 bg-transparent shadow-none"
    >
      {tabs.map((tab, index) => {
        const isActive = tab.id === activeTab;
        const displayLabel = tab.kind === 'builtin' ? t(tab.labelKey) : tab.label;

        return (
          <Fragment key={`${tab.id}-${index}`}>
            {tab.kind === 'plugin' && tabs[index - 1]?.kind === 'builtin' && (
              <span aria-hidden="true" className="mx-1 h-4 w-px shrink-0 bg-border" />
            )}
            <Tooltip content={displayLabel} position="bottom">
              <Pill
                role="tab"
                aria-label={displayLabel}
                aria-selected={isActive}
                tabIndex={index === Math.max(0, selectedIndex) ? 0 : -1}
                isActive={isActive}
                onClick={() => setActiveTab(tab.id)}
                onKeyDown={handleTabKeyDown}
                className="h-8 max-w-44 px-2.5 py-[5px]"
              >
                {tab.kind === 'builtin' ? (
                  <tab.icon className="h-3.5 w-3.5 shrink-0" strokeWidth={isActive ? 2.2 : 1.8} />
                ) : (
                  <PluginIcon
                    pluginName={tab.pluginName}
                    iconFile={tab.iconFile}
                    className="flex h-3.5 w-3.5 shrink-0 items-center justify-center [&>svg]:h-full [&>svg]:w-full"
                  />
                )}
                <span className={`${isActive || showLabels ? 'inline max-w-28' : 'hidden'} truncate sm:max-w-36`}>
                  {displayLabel}
                </span>
              </Pill>
            </Tooltip>
          </Fragment>
        );
      })}
    </PillBar>
  );
}
