import { memo, useCallback } from 'react';

import { usePaletteOps } from '@/modules/command-palette';
import { QuickSettingsPanel } from '@/modules/quick-settings-panel';
import { useProjectCommandState } from '@/modules/project-workspace/context/ProjectsStateContext';
import type { SlashCommand } from '@/shared/types';

/** Binds the desktop shell and mobile header's quick settings to the current project and composer. */
function ProjectQuickSettingsRegion({ isMobile = false }: { isMobile?: boolean }) {
  const { selectedProject, setActiveTab } = useProjectCommandState();
  const paletteOps = usePaletteOps();

  // A picked command belongs in the chat composer, which only accepts focus
  // while the Chat tab is showing.
  const handleInsertCommand = useCallback((command: SlashCommand) => {
    setActiveTab('chat');
    paletteOps.insertComposerText(`${command.name} `);
  }, [paletteOps, setActiveTab]);

  return (
    <QuickSettingsPanel
      selectedProject={selectedProject}
      isMobile={isMobile}
      onInsertCommand={handleInsertCommand}
    />
  );
}

export default memo(ProjectQuickSettingsRegion);
