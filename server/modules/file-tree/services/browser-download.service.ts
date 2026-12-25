import { randomBytes } from 'node:crypto';
import path from 'node:path';

import type { FileTreeServices } from '@/shared/types.js';
import { AppError } from '@/shared/utils.js';

const START_WINDOW = 120_000;
const RESUME_WINDOW = 60 * 60_000;
const MAX_DOWNLOADS = 512;

type Download = {
  id: string;
  owner: number;
  projectId: string;
  filePath: string;
  etag: string;
  startBy: number;
  expires: number;
  started: boolean;
};

/** File Tree routes exchange a signed-in request for a browser-only grant to one revision. */
export function createBrowserDownloadService(
  files: Pick<FileTreeServices, 'describeDownload' | 'openFile'>,
  activeUser: (id: number) => boolean,
  now = Date.now,
) {
  // The URL contains only a transfer ID. The bearer for this file lives in a scoped HttpOnly cookie.
  const downloads = new Map<string, Download>();

  function expire() {
    const time = now();
    for (const [key, entry] of downloads) {
      if (time >= (entry.started ? entry.expires : entry.startBy)) downloads.delete(key);
    }
  }

  return {
    async prepare(id: string, owner: number, projectId: string, filePath: string) {
      const { size, etag } = await files.describeDownload(projectId, filePath);
      expire();
      if (downloads.size >= MAX_DOWNLOADS) {
        throw new AppError('Too many active downloads', { statusCode: 429, code: 'DOWNLOAD_LIMIT' });
      }
      const key = randomBytes(32).toString('hex');
      const time = now();
      downloads.set(key, { id, owner, projectId, filePath, etag, startBy: time + START_WINDOW,
        expires: time + RESUME_WINDOW, started: false });
      return { key, size, seconds: RESUME_WINDOW / 1000 };
    },

    async open(id: string, key: string, head: boolean, range?: string, ifRange?: string) {
      expire();
      const entry = downloads.get(key);
      if (!entry || entry.id !== id || !activeUser(entry.owner)) {
        throw new AppError('Download authorization required', { statusCode: 401, code: 'DOWNLOAD_DENIED' });
      }
      // Reapply the workspace policy on every request. The browser cannot change the project or path.
      const file = await files.openFile(entry.projectId, entry.filePath, range, ifRange);
      if (file.etag !== entry.etag) {
        downloads.delete(key);
        file.stream.destroy();
        throw new AppError('File changed during download', { statusCode: 412, code: 'DOWNLOAD_CHANGED' });
      }
      if (!head) entry.started = true;
      return { file, filename: path.basename(entry.filePath) };
    },
  };
}
