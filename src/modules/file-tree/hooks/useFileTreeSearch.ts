import { useCallback, useLayoutEffect, useMemo, useRef, useState } from 'react';

import { collectExpandedDirectoryPaths, filterFileTree } from '@/modules/file-tree/utils/fileTreeUtils';
import type { FileTreeNode } from '@/shared/types';

const FILE_KINDS = [
  { key: 'all', pattern: undefined },
  { key: 'documents', pattern: /\.(pdf|docx?|pptx?|mdx?|txt|tex|rtf|odt|pages|key)$/i },
  { key: 'tables', pattern: /\.(xlsx?|xlsm|csv|tsv|ods|numbers|parquet)$/i },
  { key: 'images', pattern: /\.(png|jpe?g|svg|webp|gif|avif|bmp|ico|tiff?|heic)$/i },
  { key: 'code', pattern: /\.(py|ipynb|[cm]?[jt]sx?|vue|svelte|html?|s?css|c|cc|cpp|cxx|cs|h|hpp|go|rs|java|kt|swift|rb|php|r|m|sh|ps1|sql|lua|dart|jl)$/i },
] as const;

export function useFileTreeSearch(files: FileTreeNode[]) {
  // Keep text and file type independent so a category can be refined without retyping.
  const [kind, setKind] = useState<(typeof FILE_KINDS)[number]>(FILE_KINDS[0]);
  // Preserve the original spelling in the search input.
  const [searchQuery, setQuery] = useState('');
  // Collapsing during a search affects only this search's results.
  const [collapsedPaths, setCollapsedPaths] = useState(() => new Set<string>());
  const query = searchQuery.trim().toLowerCase();
  const isSearching = Boolean(query || kind.pattern);
  const { filteredFiles, matches } = useMemo(
    () => isSearching ? filterFileTree(files, query, kind.pattern) : { filteredFiles: files, matches: 0 },
    [files, isSearching, kind.pattern, query],
  );
  const resultDirectories = useMemo(
    () => isSearching ? collectExpandedDirectoryPaths(filteredFiles) : [],
    [filteredFiles, isSearching],
  );
  // Capture before the DOM shrinks. Clearing the last filter resumes the unfiltered tree.
  const viewport = useRef<HTMLDivElement>(null);
  const savedTop = useRef<number | null>(null);
  const beginSearch = () => {
    if (!isSearching && viewport.current) savedTop.current = viewport.current.scrollTop;
  };
  useLayoutEffect(() => {
    if (!viewport.current) return;
    if (isSearching) viewport.current.scrollTop = 0;
    else if (savedTop.current !== null) {
      viewport.current.scrollTop = savedTop.current;
      savedTop.current = null;
    }
  }, [isSearching, query, kind]);

  const expandedSearchDirs = useMemo(
    () => new Set(resultDirectories.filter((path) => !collapsedPaths.has(path))),
    [collapsedPaths, resultDirectories],
  );

  const clearSearch = useCallback(() => {
    setKind(FILE_KINDS[0]);
    setQuery('');
    setCollapsedPaths(new Set());
  }, []);

  const selectKind = (next: typeof kind) => {
    if (kind === next) return;
    beginSearch();
    setKind(next);
    setCollapsedPaths(new Set());
  };

  const setSearchQuery = (next: string) => {
    beginSearch();
    setQuery(next);
    setCollapsedPaths(new Set());
  };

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
    isSearching,
    clearSearch,
    matches,
    kinds: FILE_KINDS,
    kind,
    selectKind,
    viewport,
    expandedSearchDirs,
    toggleSearchDirectory,
    collapseSearchResults,
  };
}
