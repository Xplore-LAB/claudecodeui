import { useCallback, useMemo, useState } from 'react';

import { collectExpandedDirectoryPaths, filterFileTree } from '@/modules/file-tree/utils/fileTreeUtils';
import type { FileTreeNode } from '@/shared/types';

export function useFileTreeSearch(files: FileTreeNode[]) {
  const [searchQuery, setQuery] = useState('');
  // Collapsing during a search affects only this search's results.
  const [collapsedPaths, setCollapsedPaths] = useState(() => new Set<string>());
  const query = searchQuery.trim().toLowerCase();
  const filteredFiles = useMemo(() => query ? filterFileTree(files, query) : files, [files, query]);
  const resultDirectories = useMemo(
    () => query ? collectExpandedDirectoryPaths(filteredFiles) : [],
    [filteredFiles, query],
  );
  const expandedSearchDirs = useMemo(
    () => new Set(resultDirectories.filter((path) => !collapsedPaths.has(path))),
    [collapsedPaths, resultDirectories],
  );

  const setSearchQuery = useCallback((next: string) => {
    setQuery(next);
    setCollapsedPaths(new Set());
  }, []);

  const toggleSearchDirectory = useCallback((path: string) => {
    setCollapsedPaths((previous) => {
      const next = new Set(previous);
      if (!next.delete(path)) next.add(path);
      return next;
    });
  }, []);

  const collapseSearchResults = useCallback(() => {
    setCollapsedPaths(new Set(resultDirectories));
  }, [resultDirectories]);

  return {
    searchQuery,
    setSearchQuery,
    filteredFiles,
    isSearching: Boolean(query),
    expandedSearchDirs,
    toggleSearchDirectory,
    collapseSearchResults,
  };
}
