import { lstat, realpath } from 'node:fs/promises';
import path from 'node:path';

import {
  appendFilesInputTag, appendImagesInputTag, getGlobalImageAssetsDir,
  isImageAttachmentDescriptor, normalizeAttachmentDescriptors,
} from '@/shared/image-attachments.js';
import { AppError } from '@/shared/utils.js';

function invalidAttachment(): AppError {
  return new AppError('Attachments must be existing uploaded files (up to 10 files).', {
    code: 'INVALID_TERMINAL_ATTACHMENTS', statusCode: 400,
  });
}

/** Used by sessionsService to reference verified uploads in retained CLI prompts; the existing history parsers restore the same image/file cards. */
export async function buildTerminalAttachmentPrompt(message: string, attachments: unknown, assetsRoot = getGlobalImageAssetsDir()): Promise<string> {
  if (attachments === undefined) return message;
  if (!Array.isArray(attachments) || attachments.length > 10) throw invalidAttachment();
  const descriptors = normalizeAttachmentDescriptors(attachments);
  if (descriptors.length !== attachments.length) throw invalidAttachment();
  if (descriptors.length === 0) return message;
  const root = path.resolve(assetsRoot);
  for (const descriptor of descriptors) {
    const resolved = path.resolve(root, descriptor.path);
    // Reject subdirectories, traversal and symlinks rather than silently
    // sending the text without the attachment the user expected.
    if (path.dirname(resolved) !== root) throw invalidAttachment();
    try {
      const stat = await lstat(resolved);
      if (!stat.isFile()
        || path.dirname(await realpath(resolved)) !== await realpath(root)) throw invalidAttachment();
    } catch {
      throw invalidAttachment();
    }
    descriptor.path = resolved;
  }
  return appendFilesInputTag(
    appendImagesInputTag(message, descriptors.filter(isImageAttachmentDescriptor)),
    descriptors.filter((descriptor) => !isImageAttachmentDescriptor(descriptor)),
  );
}
