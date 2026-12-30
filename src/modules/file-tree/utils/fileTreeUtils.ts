import type { TFunction } from 'i18next';

import type { FileTreeNode } from '@/shared/types';

const IMAGE_FILE_EXTENSIONS = new Set([
  'png',
  'jpg',
  'jpeg',
  'gif',
  'svg',
  'webp',
  'ico',
  'bmp',
]);

// Match relative paths without leaking the host's project prefix into a search.
// Keep ancestors to disambiguate duplicate filenames, but don't count them as hits.
export function filterFileTree(items: FileTreeNode[], query: string, filePattern?: RegExp) {
  const needle = query.replace(/\\/g, '/').replace(/^\.\//, '');
  const byPath = needle.includes('/');
  let matches = 0;
  function visit(nodes: FileTreeNode[], parent = ''): FileTreeNode[] {
    const results: FileTreeNode[] = [];
    for (const node of nodes) {
      const relative = byPath ? parent + node.name : node.name;
      const directory = node.type === 'directory';
      const children = directory && node.children ? visit(node.children, relative + '/') : [];
      const match = (!filePattern || (!directory && filePattern.test(node.name)))
        && relative.toLowerCase().includes(needle);
      if (match) matches++;
      if (match || children.length) results.push(directory ? { ...node, children } : node);
    }
    return results;
  }
  const filteredFiles = visit(items);
  return { filteredFiles, matches };
}

// During search we auto-expand every directory present in the filtered subtree.
export function collectExpandedDirectoryPaths(items: FileTreeNode[]): string[] {
  const paths: string[] = [];

  const visit = (nodes: FileTreeNode[]) => {
    nodes.forEach((node) => {
      if (node.type === 'directory' && node.children && node.children.length > 0) {
        paths.push(node.path);
        visit(node.children);
      }
    });
  };

  visit(items);
  return paths;
}

export function formatFileSize(bytes?: number): string {
  if (!bytes || bytes === 0) {
    return '0 B';
  }

  const base = 1024;
  const sizes = ['B', 'KB', 'MB', 'GB'];
  const index = Math.floor(Math.log(bytes) / Math.log(base));

  return `${(bytes / Math.pow(base, index)).toFixed(1).replace(/\.0$/, '')} ${sizes[index]}`;
}

export function formatRelativeTime(date: string | undefined, t: TFunction): string {
  if (!date) {
    return '-';
  }

  const now = new Date();
  const past = new Date(date);
  const diffInSeconds = Math.floor((now.getTime() - past.getTime()) / 1000);

  if (diffInSeconds < 60) {
    return t('fileTree.justNow');
  }

  if (diffInSeconds < 3600) {
    return t('fileTree.minAgo', { count: Math.floor(diffInSeconds / 60) });
  }

  if (diffInSeconds < 86400) {
    return t('fileTree.hoursAgo', { count: Math.floor(diffInSeconds / 3600) });
  }

  if (diffInSeconds < 2592000) {
    return t('fileTree.daysAgo', { count: Math.floor(diffInSeconds / 86400) });
  }

  return past.toLocaleDateString();
}

export function isImageFile(filename: string): boolean {
  const extension = filename.split('.').pop()?.toLowerCase();
  return Boolean(extension && IMAGE_FILE_EXTENSIONS.has(extension));
}

