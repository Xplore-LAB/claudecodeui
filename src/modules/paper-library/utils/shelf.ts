import type { FileTreeNode, PaperLibraryEntry } from '@/shared/types';

/** Project PDFs are links until the reader bookmarks the verified edition. */
export function projectPapers(files: FileTreeNode[], projectId: string, library: PaperLibraryEntry[]) {
  const saved = new Map(library.filter(entry => entry.workspace?.projectId === projectId)
    .map(entry => [entry.workspace!.path, entry]));
  const entries: PaperLibraryEntry[] = [];
  const visit = (nodes: FileTreeNode[]) => {
    for (const node of nodes) {
      if (node.type === 'directory') visit(node.children ?? []);
      else if (/\.pdf$/i.test(node.name)) entries.push(saved.get(node.path) ?? {
        id: 'preview:' + JSON.stringify([projectId, node.path]), title: node.name.slice(0, -4), read: false,
        workspace: { projectId, path: node.path, anchor: { page: 1 } },
      });
    }
  };
  visit(files);
  return entries;
}

/** Match title fragments, DOI links and folders, including pasted full-width punctuation. */
export function findPapers(entries: PaperLibraryEntry[], query: string) {
  const normalize = (value: string) => value.normalize('NFKC').toLowerCase();
  const words = normalize(query).trim().replace(/^(?:https?:\/\/(?:dx\.)?doi\.org\/|doi:\s*)/, '').split(/\s+/);
  return entries.filter(entry => {
    const text = normalize([entry.title, entry.doi, entry.workspace?.path, entry.file?.name].join(' '));
    return words.every(word => text.includes(word));
  });
}

/** Treat a preview and its saved project bookmark as the same reading position. */
export function readingKey(entry: PaperLibraryEntry) {
  return entry.workspace ? JSON.stringify([entry.workspace.projectId, entry.workspace.path]) : 'local:' + entry.id;
}

/** Refer to project files by path. Browser-only PDFs never become implicit uploads. */
export function paperReference(entry: PaperLibraryEntry, page?: number) {
  return { title: entry.title, doi: entry.doi, page,
    ...(entry.workspace ? { pdf: entry.workspace.path } : { local: true }) };
}
