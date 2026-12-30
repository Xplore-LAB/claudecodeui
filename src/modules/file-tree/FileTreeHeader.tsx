import { useRef } from 'react';
import type { ChangeEvent } from 'react';
import { Check, ChevronsDownUp, Ellipsis, Eye, FileText, FolderPlus, List, Loader2, RefreshCw, Search, TableProperties, Upload, X } from 'lucide-react';
import { useTranslation } from 'react-i18next';

import { ActionMenu, Button, Input } from '@/shared/ui';
import type { ActionMenuItem } from '@/shared/ui/ActionMenu';
import { MAX_FILE_UPLOAD_SIZE_LABEL } from '@/shared/constants';
import type { FileTreeViewMode } from '@/shared/types';

type FileTreeHeaderProps = {
  viewMode: FileTreeViewMode;
  onViewModeChange: (mode: FileTreeViewMode) => void;
  searchQuery: string;
  onSearchQueryChange: (query: string) => void;
  // Toolbar actions
  onNewFile?: () => void;
  onNewFolder?: () => void;
  onUploadFiles?: (files: FileList) => void;
  onRefresh?: () => void;
  onCollapseAll?: () => void;
  // Loading state
  operationLoading?: boolean;
  isUploading?: boolean;
  uploadProgress?: number | null;
};

const VIEW_MODES = [
  { mode: 'simple', label: 'fileTree.simpleView', icon: List },
  { mode: 'compact', label: 'fileTree.compactView', icon: Eye },
  { mode: 'detailed', label: 'fileTree.detailedView', icon: TableProperties },
] as const;

/** Rendered by FileTree to host the search box, view-mode switch and the create/upload/refresh/collapse actions. */
export default function FileTreeHeader({
  viewMode,
  onViewModeChange,
  searchQuery,
  onSearchQueryChange,
  onNewFile,
  onNewFolder,
  onUploadFiles,
  onRefresh,
  onCollapseAll,
  operationLoading,
  isUploading,
  uploadProgress,
}: FileTreeHeaderProps) {
  const { t } = useTranslation();
  const searchRef = useRef<HTMLInputElement>(null);
  const uploadInputRef = useRef<HTMLInputElement>(null);
  const currentView = VIEW_MODES.find(({ mode }) => mode === viewMode) ?? VIEW_MODES[2];
  const actions: ActionMenuItem[] = [];
  if (onNewFile) actions.push({ key: 'newFile', label: t('fileTree.context.newFile'), icon: FileText, onSelect: onNewFile });
  if (onNewFolder) actions.push({ key: 'newFolder', label: t('fileTree.context.newFolder'), icon: FolderPlus, onSelect: onNewFolder });
  if (onCollapseAll) actions.push({ key: 'collapse', label: t('fileTree.collapseAll'), icon: ChevronsDownUp, onSelect: onCollapseAll });
  const uploadLabel = t('fileTree.uploadFiles', 'Upload files (max {{size}} each)', { size: MAX_FILE_UPLOAD_SIZE_LABEL });

  const handleUploadInputChange = (event: ChangeEvent<HTMLInputElement>) => {
    const { files } = event.target;
    if (files && files.length > 0) {
      onUploadFiles?.(files);
    }
    event.target.value = '';
  };

  return (
    <div className="flex items-center gap-1 border-b border-border bg-background px-2 py-2 sm:gap-2 sm:px-3">
      <div className="relative min-w-0 flex-1">
        <Search aria-hidden className="pointer-events-none absolute left-2.5 top-1/2 h-4 w-4 -translate-y-1/2 text-muted-foreground" />
        <Input
          type="text"
          ref={searchRef}
          onKeyDown={event => {
            if (event.key === 'Escape' && searchQuery && !event.nativeEvent.isComposing) {
              event.stopPropagation();
              onSearchQueryChange('');
            }
          }}
          placeholder={t('fileTree.searchPlaceholder')}
          aria-label={t('fileTree.searchPlaceholder')}
          value={searchQuery}
          onChange={(event) => onSearchQueryChange(event.target.value)}
          className="h-10 w-full pl-8 pr-9 text-base sm:text-sm"
        />
        {searchQuery && (
          <Button
            variant="ghost"
            size="icon"
            className="absolute right-0 top-0 h-10 w-9"
            onClick={() => { onSearchQueryChange(''); searchRef.current?.focus(); }}
            title={t('fileTree.clearSearch')}
            aria-label={t('fileTree.clearSearch')}
          >
            <X className="h-4 w-4" />
          </Button>
        )}
      </div>

      {onRefresh && (
        <Button type="button" variant="ghost" size="icon" className="h-10 w-9 shrink-0"
          onClick={onRefresh} disabled={operationLoading}
          title={t('fileTree.refresh')} aria-label={t('fileTree.refresh')}>
          <RefreshCw className="h-4 w-4" aria-hidden />
        </Button>
      )}
      {onUploadFiles && (
        <>
          <input
            ref={uploadInputRef}
            type="file"
            multiple
            className="hidden"
            onChange={handleUploadInputChange}
            tabIndex={-1}
            aria-hidden="true"
          />
          <Button
            variant="outline"
            size="sm"
            className="relative h-10 min-w-10 shrink-0 gap-2 px-2.5"
            onClick={() => uploadInputRef.current?.click()}
            title={isUploading ? t('fileTree.uploadingFiles', 'Uploading files') : uploadLabel}
            aria-label={uploadLabel}
            disabled={operationLoading}
          >
            {isUploading ? <Loader2 className="h-4 w-4 animate-spin" /> : <Upload className="h-4 w-4" />}
            <span className="file-tree-toolbar-upload-label">{t('fileTree.context.upload')}</span>
            {isUploading && typeof uploadProgress === 'number' && (
              <span className="absolute inset-x-2 bottom-1 h-0.5 overflow-hidden rounded-full bg-primary/20">
                <span
                  className="block h-full rounded-full bg-primary transition-[width] duration-150"
                  style={{ width: `${uploadProgress}%` }}
                />
              </span>
            )}
          </Button>
        </>
      )}

      <ActionMenu
        label={t('fileTree.view', 'View')}
        ariaLabel={`${t('fileTree.view', 'View')} · ${t(currentView.label)}`}
        icon={currentView.icon}
        items={VIEW_MODES.map(({ mode, label, icon }) => ({
          key: mode, label: t(label), icon: mode === viewMode ? Check : icon, onSelect: () => onViewModeChange(mode),
        }))}
        iconOnly
        portal
        variant="ghost"
        triggerClassName="h-10 w-10 p-0"
      />
      {actions.length > 0 && (
        <ActionMenu
          label={t('fileTree.actions', 'File actions')}
          icon={Ellipsis}
          items={actions}
          iconOnly
          portal
          variant="ghost"
          triggerClassName="h-10 w-10 p-0"
          disabled={operationLoading}
        />
      )}
    </div>
  );
}
