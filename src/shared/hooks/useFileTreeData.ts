import { useCallback, useEffect, useState } from 'react';

import { api } from '@/shared/api';
import type { FileTreeNode } from '@/shared/types';

type UseFileTreeDataResult = {
  files: FileTreeNode[];
  loading: boolean;
  error: string | null;
  revealReady: boolean;
  partial: boolean;
  refreshFiles: () => void;
};

const DEFAULT_LOAD_ERROR = 'Unable to load the file tree for this project.';
const EMPTY_TREE: FileTreeNode[] = [];

type LoadedFileTree = {
  projectId: string;
  linkedFolder?: string;
  files: FileTreeNode[];
  error: string | null;
};

// The API reports refusals such as FILE_TREE_TOO_LARGE as { error: message }.
// Surfacing that message tells the user why the tree is missing and what to do
// about it, instead of leaving them with an unexplained empty tree.
function readResponseErrorMessage(responseBody: string): string | null {
  try {
    const parsedBody = JSON.parse(responseBody) as unknown;
    const message = typeof parsedBody === 'object' && parsedBody !== null && 'error' in parsedBody
      ? (parsedBody as { error: unknown }).error
      : null;
    return typeof message === 'string' && message.trim() ? message : null;
  } catch {
    return null;
  }
}

/** Shared by the file browser and project PDF shelf, including the bounded fallback for large projects. */
export function useFileTreeData(
  projectId?: string,
  linkedFolder?: string,
  expandedDirectories?: ReadonlySet<string>,
): UseFileTreeDataResult {
  // Match a response to its request before rendering it as the active tree.
  const [loadedTree, setLoadedTree] = useState<LoadedFileTree | null>(null);
  // Lets mutations and user refreshes revalidate the current tree in place.
  const [refreshKey, setRefreshKey] = useState(0);
  // Large projects retry with only the open branches instead of scanning unrelated subtrees.
  const [largeProject, setLargeProject] = useState<string>();
  const partial = Boolean(projectId && largeProject === projectId);
  const branches = partial ? JSON.stringify(Array.from(expandedDirectories ?? []).slice(-128)) : undefined;

  const refreshFiles = useCallback(() => {
    setRefreshKey((prev) => prev + 1);
  }, []);

  useEffect(() => {
    if (!projectId) return;
    const controller = new AbortController();
    const publishTree = (files: FileTreeNode[], error: string | null = null) => {
      if (!controller.signal.aborted) setLoadedTree(previous => ({
        projectId, linkedFolder,
        files: partial && error && previous?.projectId === projectId && previous.linkedFolder === linkedFolder ? previous.files : files,
        error,
      }));
    };

    const fetchFiles = async () => {
      try {
        const response = branches === undefined
          ? await api.getFiles(projectId, { signal: controller.signal }, linkedFolder)
          : await api.getFiles(projectId, { signal: controller.signal }, linkedFolder, branches);

        if (response.status === 413 && !partial) {
          if (!controller.signal.aborted) setLargeProject(projectId);
          return;
        }

        if (!response.ok) {
          const errorText = await response.text();
          publishTree(EMPTY_TREE, readResponseErrorMessage(errorText) ?? DEFAULT_LOAD_ERROR);
          return;
        }

        const data = (await response.json()) as FileTreeNode[];
        publishTree(data);
      } catch {
        publishTree(EMPTY_TREE, DEFAULT_LOAD_ERROR);
      }
    };

    void fetchFiles();

    return () => controller.abort();
  }, [projectId, refreshKey, linkedFolder, partial, branches]);

  const currentTree = loadedTree?.projectId === projectId && loadedTree?.linkedFolder === linkedFolder
    ? loadedTree
    : null;

  return {
    files: currentTree?.files ?? EMPTY_TREE,
    loading: Boolean(projectId && !currentTree),
    error: currentTree?.error ?? null,
    revealReady: Boolean(currentTree && !currentTree.error),
    partial,
    refreshFiles,
  };
}
