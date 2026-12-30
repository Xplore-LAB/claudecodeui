import { useCallback, useState, useEffect, useRef } from 'react';
import type { ChangeEvent } from 'react';
import { useTranslation, useTranslation as useUiTranslation } from 'react-i18next';
import { AlertTriangle, Check, X, Loader2, Folder, Upload } from 'lucide-react';

import { cn } from '@/shared/utils';
import { ICON_SIZE_CLASS, getFileIconData } from '@/modules/file-tree/utils/fileIcons';
import { useExpandedDirectories } from '@/modules/file-tree/hooks/useExpandedDirectories';
import { useFileTreeData } from '@/modules/file-tree/hooks/useFileTreeData';
import { useFileTreeOperations } from '@/modules/file-tree/hooks/useFileTreeOperations';
import { useFileTreeSearch } from '@/modules/file-tree/hooks/useFileTreeSearch';
import { useFileTreeViewMode } from '@/modules/file-tree/hooks/useFileTreeViewMode';
import { useFileTreeUpload } from '@/modules/file-tree/hooks/useFileTreeUpload';
import type { DirectoryRevealRequest, FileTreeImageSelection, FileTreeNode,Project } from '@/shared/types';
import { formatFileSize, formatRelativeTime, isImageFile } from '@/modules/file-tree/utils/fileTreeUtils';
import { directoryRevealPaths, relativeDirectoryReference } from '@/modules/file-tree/utils/revealDirectory';
import { ScrollArea, Input } from '@/shared/ui';
import FileTreeBody from '@/modules/file-tree/FileTreeBody';
import FileTreeDetailedColumns from '@/modules/file-tree/FileTreeDetailedColumns';
import FileTreeHeader from '@/modules/file-tree/FileTreeHeader';
import FileTreeLoadingState from '@/modules/file-tree/FileTreeLoadingState';
import FileTreeUploadProgress from '@/modules/file-tree/FileTreeUploadProgress';
import ImageViewer from '@/modules/file-tree/ImageViewer';

import '@/modules/file-tree/FileTree.css';

type FileTreeProps = {
  selectedProject: Project | null;
  onFileOpen?: (filePath: string) => void;
  // Directory to reveal (from an in-chat `path/` reference): its ancestors are
  // expanded so the folder is visible without hunting through the tree.
  revealDirectory?: DirectoryRevealRequest | null;
  onDirectoryRevealed?: (request: DirectoryRevealRequest) => void;
};

/** Exported through the file-tree barrel; the project-workspace module renders it as the Files sidebar tab. */
export default function FileTree({ selectedProject, onFileOpen, revealDirectory, onDirectoryRevealed }: FileTreeProps) {
  const { t: tUi } = useUiTranslation('common');

  const { t } = useTranslation();
  const [selectedImage, setSelectedImage] = useState<FileTreeImageSelection | null>(null);
  const [toast, setToast] = useState<{ message: string; type: 'success' | 'error' } | null>(null);
  const newItemInputRef = useRef<HTMLInputElement>(null);
  const renameInputRef = useRef<HTMLInputElement>(null);

  // Show toast notification
  const showToast = useCallback((message: string, type: 'success' | 'error') => {
    setToast({ message, type });
  }, []);

  // Auto-hide toast
  useEffect(() => {
    if (toast) {
      const timer = setTimeout(() => setToast(null), 3000);
      return () => clearTimeout(timer);
    }
  }, [toast]);

  const { expandedDirs, linkedFolder, toggleDirectory, expandDirectories, collapseAll } = useExpandedDirectories(selectedProject?.projectId);
  const projectRoot = selectedProject?.fullPath || selectedProject?.path;
  const requestedDirectory = revealDirectory && projectRoot
    ? relativeDirectoryReference(projectRoot, revealDirectory.path)
    : null;
  const { files, loading, error, refreshFiles, revealReady, partial } = useFileTreeData(
    selectedProject?.projectId, requestedDirectory ?? linkedFolder, expandedDirs,
  );
  const { viewMode, changeViewMode } = useFileTreeViewMode();
  const { searchQuery, setSearchQuery, filteredFiles, isSearching, expandedSearchDirs,
    toggleSearchDirectory, collapseSearchResults, clearSearch, matches, kinds, kind, selectKind, viewport } = useFileTreeSearch(files);

  // The reveal request already served, so a later tree refresh does not fold
  // the folders open again over a collapse the user has since made.
  const revealedRef = useRef<DirectoryRevealRequest | null>(null);

  // File operations
  const operations = useFileTreeOperations({
    selectedProject,
    onRefresh: refreshFiles,
    showToast,
  });

  // File upload (drag and drop). `treeRef` is pulled out of the returned object
  // so the remaining plain values are not treated as render-time ref reads.
  const { treeRef, ...upload } = useFileTreeUpload({
    selectedProject,
    onRefresh: refreshFiles,
    showToast,
  });
  const operationLoading = operations.operationLoading || upload.operationLoading;

  const scrollToFolder = useCallback((path: string, block: ScrollLogicalPosition) => {
    const rows = treeRef.current?.querySelectorAll<HTMLElement>('[data-folder-path]');
    const row = rows && Array.from(rows).find(entry => entry.dataset.folderPath === path);
    row?.scrollIntoView?.({ block });
  }, [treeRef]);

  useEffect(() => {
    if (!revealDirectory || !projectRoot || !revealReady || revealedRef.current === revealDirectory) {
      return;
    }
    const paths = directoryRevealPaths(files, projectRoot, revealDirectory.path);
    const target = paths.at(-1);
    revealedRef.current = revealDirectory;
    if (!target) {
      onDirectoryRevealed?.(revealDirectory);
      return;
    }

    clearSearch();
    const targetDirectory = relativeDirectoryReference(projectRoot, target);
    expandDirectories(paths, requestedDirectory === targetDirectory ? targetDirectory ?? undefined : undefined);
    // Wait for the expanded rows to mount before scrolling to the target.
    const frame = requestAnimationFrame(() => {
      scrollToFolder(target, 'start');
      onDirectoryRevealed?.(revealDirectory);
    });
    return () => cancelAnimationFrame(frame);
  }, [expandDirectories, files, onDirectoryRevealed, projectRoot, requestedDirectory, revealDirectory,
    revealReady, clearSearch, scrollToFolder]);

  // Folder-targeted uploads (context menu / hover button) share one hidden
  // input; the target path is remembered until the user picks the files.
  const folderUploadInputRef = useRef<HTMLInputElement>(null);
  const folderUploadTargetRef = useRef('');
  const { uploadFiles } = upload;

  const handleUploadToFolder = useCallback((targetPath: string) => {
    folderUploadTargetRef.current = targetPath;
    folderUploadInputRef.current?.click();
  }, []);

  const handleFolderUploadInputChange = useCallback(
    (event: ChangeEvent<HTMLInputElement>) => {
      const { files: pickedFiles } = event.target;
      if (pickedFiles && pickedFiles.length > 0) {
        uploadFiles(Array.from(pickedFiles), folderUploadTargetRef.current);
      }
      event.target.value = '';
    },
    [uploadFiles],
  );

  // Focus input when creating new item
  useEffect(() => {
    if (operations.isCreating && newItemInputRef.current) {
      newItemInputRef.current.focus();
      newItemInputRef.current.select();
    }
  }, [operations.isCreating]);

  // Focus input when renaming
  useEffect(() => {
    if (operations.renamingItem && renameInputRef.current) {
      renameInputRef.current.focus();
      renameInputRef.current.select();
    }
  }, [operations.renamingItem]);

  const renderFileIcon = useCallback((filename: string) => {
    const { icon: Icon, color } = getFileIconData(filename);
    return <Icon className={cn(ICON_SIZE_CLASS, color)} />;
  }, []);

  // Centralized click behavior keeps file actions identical across all presentation modes.
  const handleItemClick = useCallback(
    (item: FileTreeNode) => {
      if (item.type === 'directory') {
        // A directory-only hit has no matching children to expand. Open the original branch.
        if (isSearching && !item.children?.length && projectRoot) {
          const paths = directoryRevealPaths(files, projectRoot, item.path);
          if (paths.at(-1) === item.path) {
            clearSearch();
            expandDirectories(paths);
            requestAnimationFrame(() => scrollToFolder(item.path, 'nearest'));
            return;
          }
        }
        (isSearching ? toggleSearchDirectory : toggleDirectory)(item.path);
        return;
      }

      if (isImageFile(item.name) && selectedProject) {
        setSelectedImage({
          name: item.name,
          path: item.path,
          projectPath: selectedProject.path,
          // Image URL uses the DB projectId so ImageViewer can hit the
          // /api/file-tree/projects/:projectId/files/content endpoint directly.
          projectId: selectedProject.projectId,
        });
        return;
      }

      onFileOpen?.(item.path);
    },
    [clearSearch, expandDirectories, files, isSearching, onFileOpen, projectRoot, selectedProject, toggleDirectory, toggleSearchDirectory, scrollToFolder],
  );

  const formatRelativeTimeLabel = useCallback(
    (date?: string) => formatRelativeTime(date, t),
    [t],
  );

  if (loading) {
    return <FileTreeLoadingState />;
  }

  return (
    <div
      ref={treeRef}
      className="workspace-file-tree relative flex h-full min-w-0 flex-col bg-background"
      onDragEnter={upload.handleDragEnter}
      onDragOver={upload.handleDragOver}
      onDragLeave={upload.handleDragLeave}
      onDrop={upload.handleDrop}
    >
      {/* Hidden input for folder-targeted uploads from the row menu. */}
      <input
        ref={folderUploadInputRef}
        type="file"
        multiple
        className="hidden"
        onChange={handleFolderUploadInputChange}
        tabIndex={-1}
        aria-hidden="true"
      />

      {/* Drag overlay; pointer-events-none keeps folder rows reachable as drop targets */}
      {upload.isDragOver && (
        <div className="pointer-events-none absolute inset-0 z-50 flex items-center justify-center border-2 border-dashed border-blue-500 bg-blue-500/10">
          <div className="flex items-center gap-3 rounded-lg bg-background/95 px-6 py-4 shadow-lg">
            <Upload className="h-6 w-6 text-blue-500" />
            <span className="text-sm font-medium">
              {upload.dropTarget
                ? t('fileTree.dropToUploadTo', 'Drop files to upload to "{{folder}}"', {
                    folder: upload.dropTarget.split(/[\\/]/).pop(),
                  })
                : t('fileTree.dropToUpload', 'Drop files to upload')}
            </span>
          </div>
        </div>
      )}

      <FileTreeHeader
        viewMode={viewMode}
        onViewModeChange={changeViewMode}
        searchQuery={searchQuery}
        onSearchQueryChange={setSearchQuery}
        onUploadFiles={upload.handleFileSelect}
        onNewFile={() => operations.handleStartCreate('', 'file')}
        onNewFolder={() => operations.handleStartCreate('', 'directory')}
        onRefresh={refreshFiles}
        onCollapseAll={isSearching ? collapseSearchResults : collapseAll}
        operationLoading={operationLoading}
        isUploading={upload.uploadProgress?.status === 'uploading'}
        uploadProgress={upload.uploadProgress?.progress ?? null}
      />

      <div className="flex shrink-0 items-center gap-1 border-b px-2 py-1" role="group" aria-label={t('fileTree.filter.label')}>
        <div className="flex min-w-0 gap-0.5 overflow-x-auto">
          {kinds.map(option => (
            <button key={option.key} type="button" aria-pressed={kind === option}
              onClick={() => selectKind(option)}
              className="h-9 shrink-0 rounded-lg px-2 text-[13px] font-medium text-muted-foreground hover:bg-accent focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-ring aria-pressed:bg-[hsl(var(--selected))] aria-pressed:text-foreground motion-safe:transition-colors">
              {t(`fileTree.filter.${option.key}`)}
            </button>
          ))}
        </div>
        {isSearching && <button type="button" onClick={clearSearch} title={t('fileTree.filter.clear')}
          aria-label={t('fileTree.filter.clear')}
          className="ml-auto inline-flex h-9 shrink-0 items-center gap-1 rounded-lg px-1.5 text-xs tabular-nums text-muted-foreground hover:bg-accent">
          <span role="status">{t('fileTree.filter.results', { count: matches })}</span><X aria-hidden size={14} />
        </button>}
      </div>

      <FileTreeUploadProgress upload={upload.uploadProgress} />

      <ScrollArea ref={viewport} className="min-h-0 flex-1">
        {viewMode === 'detailed' && filteredFiles.length > 0 && <FileTreeDetailedColumns />}
        <div className="px-2 py-1">
          {/* New item input */}
          {operations.isCreating && (
            <div
              className="mb-1 flex items-center gap-1.5 py-[3px] pr-2"
              style={{ paddingLeft: `${(operations.newItemParent.split('/').length - 1) * 16 + 4}px` }}
            >
              {operations.newItemType === 'directory' ? (
                <Folder className={cn(ICON_SIZE_CLASS, 'text-blue-500')} />
              ) : (
                <span className="ml-[18px]">{renderFileIcon(operations.newItemName)}</span>
              )}
              <Input
                ref={newItemInputRef}
                type="text"
                value={operations.newItemName}
                onChange={(e) => operations.setNewItemName(e.target.value)}
                onKeyDown={(e) => {
                  e.stopPropagation();
                  if (e.key === 'Enter') operations.handleConfirmCreate();
                  if (e.key === 'Escape') operations.handleCancelCreate();
                }}
                onBlur={() => {
                  setTimeout(() => {
                    if (operations.isCreating) operations.handleConfirmCreate();
                  }, 100);
                }}
                className="h-6 flex-1 text-sm"
                disabled={operationLoading}
              />
            </div>
          )}

          {partial && files.length > 0 && (
            <p className="px-2 py-1 text-xs text-muted-foreground">
              {error ?? t('fileTree.partialTree', 'Large project. Folders load as you open them. Search covers loaded files.')}
            </p>
          )}
          <FileTreeBody
            files={files}
            filteredFiles={filteredFiles}
            error={files.length ? null : error}
            isSearching={isSearching}
            viewMode={viewMode}
            expandedDirs={isSearching ? expandedSearchDirs : expandedDirs}
            onItemClick={handleItemClick}
            renderFileIcon={renderFileIcon}
            formatFileSize={formatFileSize}
            formatRelativeTime={formatRelativeTimeLabel}
            onRename={operations.handleStartRename}
            onDelete={operations.handleStartDelete}
            onNewFile={(path) => operations.handleStartCreate(path, 'file')}
            onNewFolder={(path) => operations.handleStartCreate(path, 'directory')}
            onCopyPath={operations.handleCopyPath}
            onDownload={operations.handleDownload}
            onUpload={handleUploadToFolder}
            onRefresh={refreshFiles}
            dropTarget={upload.dropTarget}
            onItemDragOver={upload.handleItemDragOver}
            // Pass rename state and handlers for inline editing
            renamingItem={operations.renamingItem}
            renameValue={operations.renameValue}
            setRenameValue={operations.setRenameValue}
            handleConfirmRename={operations.handleConfirmRename}
            handleCancelRename={operations.handleCancelRename}
            renameInputRef={renameInputRef}
            operationLoading={operationLoading}
          />
        </div>
      </ScrollArea>

      {selectedImage && (
        <ImageViewer
          file={selectedImage}
          onClose={() => setSelectedImage(null)}
        />
      )}

      {/* Delete Confirmation Dialog */}
      {operations.deleteConfirmation.isOpen && operations.deleteConfirmation.item && (
        <div className="fixed inset-0 z-[9999] flex items-center justify-center bg-black/50">
          <div className="mx-4 max-w-sm rounded-lg border border-border bg-background p-4 shadow-lg">
            <div className="mb-4 flex items-center gap-3">
              <div className="rounded-full bg-red-100 p-2 dark:bg-red-900/30">
                <AlertTriangle className="h-5 w-5 text-red-600 dark:text-red-400" />
              </div>
              <div>
                <h3 className="font-medium text-foreground">
                  {t('fileTree.delete.title', 'Delete {{type}}', {
                    type: operations.deleteConfirmation.item.type === 'directory' ? tUi('interfaceText.folder_30baa', { defaultValue: "Folder" }) : tUi('interfaceText.file_2c3ca', { defaultValue: "File" })
                  })}
                </h3>
                <p className="text-sm text-muted-foreground">
                  {operations.deleteConfirmation.item.name}
                </p>
              </div>
            </div>
            <p className="mb-4 text-sm text-muted-foreground">
              {operations.deleteConfirmation.item.type === 'directory'
                ? t('fileTree.delete.folderWarning', 'This folder and all its contents will be permanently deleted.')
                : t('fileTree.delete.fileWarning', 'This file will be permanently deleted.')}
            </p>
            <div className="flex justify-end gap-2">
              <button
                onClick={operations.handleCancelDelete}
                disabled={operationLoading}
                className="rounded-md px-3 py-1.5 text-sm transition-colors hover:bg-accent"
              >
                {t('common.cancel', 'Cancel')}
              </button>
              <button
                onClick={operations.handleConfirmDelete}
                disabled={operationLoading}
                className="flex items-center gap-2 rounded-md bg-red-600 px-3 py-1.5 text-sm text-white transition-colors hover:bg-red-700 disabled:opacity-50"
              >
                {operationLoading && <Loader2 className="h-4 w-4 animate-spin" />}
                {t('fileTree.delete.confirm', 'Delete')}
              </button>
            </div>
          </div>
        </div>
      )}

      {/* Toast Notification */}
      {toast && (
        <div
          className={cn(
            'fixed bottom-4 right-4 z-[9999] px-4 py-2 rounded-lg shadow-lg flex items-center gap-2 animate-in slide-in-from-bottom-2',
            toast.type === 'success'
              ? 'bg-green-600 text-white'
              : 'bg-red-600 text-white'
          )}
        >
          {toast.type === 'success' ? (
            <Check className="h-4 w-4" />
          ) : (
            <X className="h-4 w-4" />
          )}
          <span className="text-sm">{toast.message}</span>
        </div>
      )}
    </div>
  );
}
