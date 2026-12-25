import { constants, promises as fs } from 'node:fs';
import path from 'node:path';

import { sessionsDb } from '@/modules/database/index.js';
import { AppError, isWorkspaceProjectVisible, isWorkspaceSessionVisible } from '@/shared/utils.js';

export async function saveDshGoSessionNote(sessionId: string, message: string, locale: string, signal: AbortSignal) {
  const session = sessionsDb.getSessionById(sessionId);
  const projectPath = session?.project_path;
  if (!session || session.isArchived || !projectPath || !path.isAbsolute(projectPath) ||
      !isWorkspaceSessionVisible(session.provider, projectPath, session.agent_id)) {
    throw new AppError('DSH Go could not find the conversation workspace.', { code: 'DSH_GO_NOTE_WORKSPACE', statusCode: 404 });
  }

  const english = locale.toLowerCase().startsWith('en');
  // Match the pinned quick plugin's Markdown and date format.
  const markdown = message.trim().replace(/^```dsh-ui[^\n]*\n[\s\S]*?^```[ \t]*$/gm, '')
    .replace(/[ \t]+$/gm, '').replace(/\n{3,}/g, '\n\n').trim();
  if (!markdown) return { accepted: true, toastText: english ? 'Nothing to save in this reply' : '这条消息没有可保存的文字' };

  const now = new Date();
  const pad = (value: number) => String(value).padStart(2, '0');
  const date = `${now.getFullYear()}-${pad(now.getMonth() + 1)}-${pad(now.getDate())}`;
  const time = `${pad(now.getHours())}:${pad(now.getMinutes())}`;
  const filename = `${date}.md`;
  const root = await fs.realpath(projectPath);
  if (!isWorkspaceProjectVisible(root)) {
    throw new AppError("Invalid DSH Go note workspace.", { code: "DSH_GO_NOTE_WORKSPACE", statusCode: 404 });
  }
  const notes = path.join(root, 'notes');
  signal.throwIfAborted();
  await fs.mkdir(notes, { recursive: true });
  const directory = await fs.open(notes, constants.O_RDONLY | constants.O_DIRECTORY | constants.O_NOFOLLOW);
  try {
    // Resolve the filename relative to the open directory even if it is moved.
    const file = await fs.open(`/proc/self/fd/${directory.fd}/${filename}`,
      constants.O_WRONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK | constants.O_APPEND | constants.O_CREAT, 0o600);
    try {
      if (!(await file.stat()).isFile()) {
        throw new AppError('Invalid DSH Go note target.', { code: 'DSH_GO_NOTE_TARGET', statusCode: 409 });
      }
      signal.throwIfAborted();
      await file.appendFile(`\n## ${time}\n\n${markdown}\n`);
    } finally {
      await file.close();
    }
  } finally {
    await directory.close();
  }
  return { accepted: true, toastText: english ? `Saved to notes/${filename}` : `已存到 notes/${filename}` };
}
