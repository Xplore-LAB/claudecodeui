import { useCallback, useEffect, useMemo, useState } from 'react';

type UseExpandedDirectoriesResult = {
  expandedDirs: Set<string>;
  linkedFolder?: string;
  toggleDirectory: (path: string) => void;
  expandDirectories: (paths: string[], linkedFolder?: string) => void;
  collapseAll: () => void;
};

type ProjectExpansion = {
  projectId: string;
  paths: string[];
  linkedFolder?: string;
};

const STORAGE_KEY = 'file-tree-expansion-v1';
const MAX_REMEMBERED_PROJECTS = 12;
const MAX_REMEMBERED_DIRECTORIES = 128;

function readExpansionCache(): ProjectExpansion[] {
  try {
    const stored: unknown = JSON.parse(localStorage.getItem(STORAGE_KEY) ?? '[]');
    if (!Array.isArray(stored)) return [];

    return stored.flatMap((entry): ProjectExpansion[] => (
      entry && typeof entry.projectId === 'string' && Array.isArray(entry.paths)
        ? [{
            projectId: entry.projectId,
            paths: entry.paths.filter((path: unknown): path is string => typeof path === 'string')
              .slice(-MAX_REMEMBERED_DIRECTORIES),
            linkedFolder: typeof entry.linkedFolder === 'string' ? entry.linkedFolder : undefined,
          }]
        : []
    )).slice(0, MAX_REMEMBERED_PROJECTS);
  } catch {
    return [];
  }
}

export function useExpandedDirectories(projectId?: string): UseExpandedDirectoriesResult {
  // Stores directory navigation state only; file listings are read from the server.
  const [cache, setCache] = useState(readExpansionCache);
  const current = cache.find((entry) => entry.projectId === projectId);
  const expandedDirs = useMemo(() => new Set(current?.paths), [current?.paths]);

  useEffect(() => {
    if (cache.length === 0) return;
    try {
      localStorage.setItem(STORAGE_KEY, JSON.stringify(cache));
    } catch {
      // File browsing still works if the browser disallows local storage.
    }
  }, [cache]);

  const updateExpansion = useCallback((
    edit: (previous: ProjectExpansion) => ProjectExpansion,
  ) => {
    if (!projectId) return;
    setCache((previous) => {
      const project = previous.find((entry) => entry.projectId === projectId) ?? { projectId, paths: [] };
      const next = edit(project);
      return [next, ...previous.filter((entry) => entry.projectId !== projectId)].slice(0, MAX_REMEMBERED_PROJECTS);
    });
  }, [projectId]);

  const toggleDirectory = useCallback((path: string) => {
    updateExpansion((previous) => ({
      ...previous,
      paths: previous.paths.includes(path)
        ? previous.paths.filter((entry) => entry !== path)
        : [...previous.paths, path].slice(-MAX_REMEMBERED_DIRECTORIES),
    }));
  }, [updateExpansion]);

  const expandDirectories = useCallback((paths: string[], linkedFolder?: string) => {
    updateExpansion((previous) => ({
      ...previous,
      paths: Array.from(new Set([...previous.paths, ...paths])).slice(-MAX_REMEMBERED_DIRECTORIES),
      linkedFolder: linkedFolder ?? previous.linkedFolder,
    }));
  }, [updateExpansion]);

  const collapseAll = useCallback(() => {
    updateExpansion((previous) => ({ ...previous, paths: [] }));
  }, [updateExpansion]);

  return {
    expandedDirs,
    linkedFolder: current?.linkedFolder,
    toggleDirectory,
    expandDirectories,
    collapseAll,
  };
}

