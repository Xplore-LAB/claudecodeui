import express from 'express';
import type { NextFunction, Request, RequestHandler, Response } from 'express';

import type {
  FileTreeLogger,
  FileTreeServices,
  FileTreeUploadedFile,
} from '@/shared/types.js';
import type { createBrowserDownloadService } from '@/modules/file-tree/services/browser-download.service.js';
import { previewWorkspacePdfPage } from '@/modules/file-tree/services/pdf-page-preview.service.js';
import { renderPresentationPreview } from '@/modules/file-tree/services/presentation-preview.service.js';
import { AppError } from '@/shared/utils.js';

type FileTreeUploadLimits = {
  maximumFileSizeMegabytes: number;
  maximumFileCount: number;
};

type UploadedRequest = Request & {
  files?: Express.Multer.File[];
};

function readBody(request: Request): Record<string, unknown> {
  return typeof request.body === 'object' && request.body !== null
    ? request.body as Record<string, unknown>
    : {};
}

function readRequiredString(value: unknown, fieldName: string, message?: string): string {
  if (typeof value !== 'string' || !value.trim()) {
    throw new AppError(message ?? `${fieldName} is required`, {
      code: 'INVALID_FILE_TREE_REQUEST',
      statusCode: 400,
    });
  }
  return value;
}

function readOptionalString(value: unknown): string | null {
  return typeof value === 'string' ? value : null;
}

// Citation rectangles use fractions of the displayed page, including rotated pages.
function readCitationRegion(raw: unknown): string {
  const parts = readOptionalString(raw)?.slice(0, 121).split(',') ?? [];
  if (parts.length !== 4 || parts.some((part) => !part.trim())) return '';
  const [left, top, width, height] = parts.map(Number);
  if (![left, top, width, height].every(Number.isFinite) || left < 0 || top < 0
    || width <= 0 || height <= 0 || left + width > 1.000001 || top + height > 1.000001) return '';
  return [left, top, width, height].join(',');
}

function readProjectId(request: Request): string {
  return readRequiredString(request.params.projectId, 'projectId');
}

function readEntryType(value: unknown): 'file' | 'directory' {
  if (value !== 'file' && value !== 'directory') {
    throw new AppError('Type must be "file" or "directory"', {
      code: 'INVALID_FILE_TREE_ENTRY_TYPE',
      statusCode: 400,
    });
  }
  return value;
}

function readRelativePaths(value: unknown): string[] {
  if (typeof value !== 'string' || !value) {
    return [];
  }

  try {
    const parsed = JSON.parse(value) as unknown;
    return Array.isArray(parsed)
      ? parsed.filter((entry): entry is string => typeof entry === 'string')
      : [];
  } catch {
    return [];
  }
}

function readRequestedFileCount(value: unknown, fallbackCount: number): number {
  const parsedCount = typeof value === 'string' ? Number.parseInt(value, 10) : Number.NaN;
  return Number.isFinite(parsedCount) && parsedCount > 0 ? parsedCount : fallbackCount;
}

function normalizeUploadedFiles(request: UploadedRequest): FileTreeUploadedFile[] {
  return Array.isArray(request.files)
    ? request.files.map((file) => ({
        originalName: file.originalname,
        temporaryPath: file.path,
        size: file.size,
        mimeType: file.mimetype,
      }))
    : [];
}

function createRouteHandler(
  operation: (request: Request, response: Response) => void | Promise<void>,
  logger: FileTreeLogger,
): RequestHandler {
  return async (request, response) => {
    try {
      await operation(request, response);
    } catch (error) {
      if (response.destroyed) return;
      if (error instanceof AppError) {
        if (error.code === 'FILE_RANGE_UNSATISFIABLE' && typeof error.details === 'number') {
          response.setHeader('Content-Range', `bytes */${error.details}`);
          response.setHeader('Cache-Control', 'no-store');
        }
        response.status(error.statusCode).json({ error: error.message });
        return;
      }

      const message = error instanceof Error ? error.message : String(error);
      logger.error('File Tree API error', error);
      response.status(500).json({ error: message });
    }
  };
}

function streamFile(request: Request, response: Response, file: Awaited<ReturnType<FileTreeServices['openFile']>>,
  logger: FileTreeLogger, filename?: string) {
  if (filename) {
    response.attachment(filename);
    response.setHeader('X-Content-Type-Options', 'nosniff');
    response.setHeader('Cross-Origin-Resource-Policy', 'same-origin');
  }
  response.setHeader('Content-Type', filename ? 'application/octet-stream' : file.contentType);
  response.setHeader('Accept-Ranges', 'bytes');
  response.setHeader('Cache-Control', 'no-store, no-transform');
  if (file.etag) response.setHeader('ETag', file.etag);
  if (file.range) {
    const { start, end } = file.range;
    response.status(206);
    response.setHeader('Content-Range', `bytes ${start}-${end}/${file.size}`);
    response.setHeader('Content-Length', end - start + 1);
  } else if (filename || file.contentType === 'application/pdf') {
    response.setHeader('Content-Length', file.size);
  }
  // Keep open-ended previews for growing files. Downloads advertise the exact length.
  response.setHeader('X-CloudCLI-File-Size', file.size);
  response.on('close', () => file.stream.destroy());
  file.stream.on('error', (error) => {
    logger.error('Error streaming File Tree content', error);
    if (response.destroyed || response.writableEnded) return;
    if (!response.headersSent) {
      response.removeHeader('Content-Disposition');
      response.removeHeader('Content-Length');
      response.removeHeader('Content-Range');
      response.status(500).json({ error: 'Error reading file' });
    } else {
      response.destroy();
    }
  });
  if (response.destroyed || request.method === 'HEAD') {
    file.stream.destroy();
    response.end();
    return;
  }
  file.stream.pipe(response);
}

/** Mounted by File Tree before the normal bearer-only routes so a browser can use its file-scoped cookie. */
export function createBrowserDownloadRouter(
  downloads: ReturnType<typeof createBrowserDownloadService>,
  authenticate: RequestHandler,
  logger: FileTreeLogger,
): express.Router {
  const router = express.Router();
  router.use((request, response, next) => {
    response.setHeader('Cache-Control', 'no-store');
    const site = request.get('Sec-Fetch-Site');
    if (site && site !== 'same-origin' && site !== 'none') {
      response.sendStatus(403);
      return;
    }
    next();
  });
  router.post('/:id/prepare', authenticate, createRouteHandler(async (request, response) => {
    const id = readRequiredString(request.params.id, 'id');
    const owner = (request as Request & { user?: { id?: number } }).user?.id;
    if (!owner || request.query.token !== undefined) {
      response.sendStatus(401);
      return;
    }
    if (!/^[a-f0-9]{32}$/.test(id)) {
      response.sendStatus(400);
      return;
    }
    const body = readBody(request);
    const grant = await downloads.prepare(id, owner, readRequiredString(body.projectId, 'projectId'),
      readRequiredString(body.path, 'path'));
    const secure = request.secure || request.get('Origin')?.startsWith('https://')
      || request.get('X-Forwarded-Proto')?.split(',')[0]?.trim() === 'https';
    // Omit Path so the browser scopes this to the unique transfer directory, including any proxy prefix.
    response.setHeader('Set-Cookie', `cloudcli_download=${grant.key}; HttpOnly; SameSite=Strict; Max-Age=${grant.seconds}${secure ? '; Secure' : ''}`);
    response.json({ size: grant.size });
  }, logger));
  router.get('/:id/file', createRouteHandler(async (request, response) => {
    const id = readRequiredString(request.params.id, 'id');
    const key = /(?:^|;\s*)cloudcli_download=([a-f0-9]{64})(?:;|$)/.exec(request.headers.cookie ?? '')?.[1] ?? '';
    const { file, filename } = await downloads.open(id, key, request.method === 'HEAD',
      request.get('Range'), request.get('If-Range'));
    streamFile(request, response, file, logger, filename);
  }, logger));
  return router;
}

/**
 * Builds the File Tree HTTP router for the server composition root and route tests.
 * Paths are relative to the module's `/api/file-tree` mount point so the
 * complete HTTP surface has one feature-owned namespace.
 */
export function createFileTreeRouter(
  services: FileTreeServices,
  uploadFilesMiddleware: RequestHandler,
  uploadLimits: FileTreeUploadLimits,
  logger: FileTreeLogger,
): express.Router {
  const router = express.Router();

  router.get('/browse-filesystem', createRouteHandler(async (request, response) => {
    response.json(await services.browseWorkspace(readOptionalString(request.query.path)));
  }, logger));

  router.post('/create-folder', createRouteHandler(async (request, response) => {
    const body = readBody(request);
    const folderPath = readRequiredString(body.path, 'path', 'Path is required');
    response.json(await services.createWorkspaceFolder(folderPath));
  }, logger));

  router.get('/projects/:projectId/file', createRouteHandler(async (request, response) => {
    const filePath = readRequiredString(request.query.filePath, 'filePath', 'Invalid file path');
    response.json(await services.readTextFile(readProjectId(request), filePath));
  }, logger));

  router.get('/projects/:projectId/files/pdf-page', createRouteHandler(async (request, response) => {
    const filePath = readRequiredString(request.query.path, 'path', 'Invalid file path');
    const page = readRequiredString(request.query.page, 'page', 'Invalid page number');
    if (!/^[1-9][0-9]{0,8}$/.test(page)) {
      throw new AppError('Invalid page number.', { statusCode: 400, code: 'INVALID_PDF_PAGE' });
    }
    const controller = new AbortController();
    response.once('close', () => controller.abort());
    const file = await services.openFile(readProjectId(request), filePath);
    const preview = await previewWorkspacePdfPage(file, {
      page: Number(page),
      quote: (readOptionalString(request.query.quote) ?? '').slice(0, 1000).replace(/\0/g, ''),
      region: readCitationRegion(request.query.rect),
    }, controller.signal);
    if (!controller.signal.aborted) response.setHeader('Cache-Control', 'no-store').json(preview);
  }, logger));

  router.get('/projects/:projectId/files/presentation-preview', createRouteHandler(async (request, response) => {
    const filePath = readRequiredString(request.query.path, 'path', 'Invalid file path');
    const controller = new AbortController();
    response.once('close', () => controller.abort());
    const file = await services.openFile(readProjectId(request), filePath);
    const pdf = await renderPresentationPreview(file, controller.signal);
    if (!controller.signal.aborted) response.setHeader('Cache-Control', 'no-store').type('application/pdf').send(pdf);
  }, logger));

  router.get('/projects/:projectId/files/content', createRouteHandler(async (request, response) => {
    const filePath = readRequiredString(request.query.path, 'path', 'Invalid file path');
    const file = await services.openFile(readProjectId(request), filePath, request.get('Range'), request.get('If-Range'));
    streamFile(request, response, file, logger);
  }, logger));

  router.put('/projects/:projectId/file', createRouteHandler(async (request, response) => {
    const body = readBody(request);
    const filePath = readRequiredString(body.filePath, 'filePath', 'Invalid file path');
    if (body.content === undefined) {
      throw new AppError('Content is required', {
        code: 'FILE_CONTENT_REQUIRED',
        statusCode: 400,
      });
    }
    if (typeof body.content !== 'string') {
      throw new AppError('Content must be a string', {
        code: 'INVALID_FILE_CONTENT',
        statusCode: 400,
      });
    }
    response.json(await services.saveTextFile(readProjectId(request), filePath, body.content));
  }, logger));

  router.get('/projects/:projectId/files', createRouteHandler(async (request, response) => {
    const revealDirectory = readOptionalString(request.query.revealDirectory);
    response.json(await services.listProjectFiles(readProjectId(request), {
      respectGitignore: request.query.respectGitignore === 'true',
      ...(revealDirectory ? { revealDirectory } : {}),
      ...(typeof request.query.expandedDirectories === 'string'
        ? { expandedDirectories: readRelativePaths(request.query.expandedDirectories).slice(0, 128) }
        : {}),
    }));
  }, logger));

  router.post('/projects/:projectId/files/create', createRouteHandler(async (request, response) => {
    const body = readBody(request);
    if (!body.name || !body.type) {
      throw new AppError('Name and type are required', {
        code: 'FILE_TREE_ENTRY_FIELDS_REQUIRED',
        statusCode: 400,
      });
    }
    const name = readRequiredString(body.name, 'name');
    const type = readEntryType(body.type);
    const parentPath = readOptionalString(body.path) ?? '';
    response.json(await services.createEntry({
      projectId: readProjectId(request),
      parentPath,
      type,
      name,
    }));
  }, logger));

  router.put('/projects/:projectId/files/rename', createRouteHandler(async (request, response) => {
    const body = readBody(request);
    if (!body.oldPath || !body.newName) {
      throw new AppError('oldPath and newName are required', {
        code: 'FILE_TREE_RENAME_FIELDS_REQUIRED',
        statusCode: 400,
      });
    }
    response.json(await services.renameEntry({
      projectId: readProjectId(request),
      oldPath: readRequiredString(body.oldPath, 'oldPath'),
      newName: readRequiredString(body.newName, 'newName'),
    }));
  }, logger));

  router.delete('/projects/:projectId/files', createRouteHandler(async (request, response) => {
    const body = readBody(request);
    const targetPath = readRequiredString(body.path, 'path', 'Path is required');
    response.json(await services.deleteEntry({
      projectId: readProjectId(request),
      targetPath,
    }));
  }, logger));

  const uploadHandler = createRouteHandler(async (request, response) => {
    const uploadedRequest = request as UploadedRequest;
    const body = readBody(request);
    const files = normalizeUploadedFiles(uploadedRequest);
    response.json(await services.storeUploadedFiles({
      projectId: readProjectId(request),
      targetPath: readOptionalString(body.targetPath) ?? '',
      relativePaths: readRelativePaths(body.relativePaths),
      requestedFileCount: readRequestedFileCount(body.requestedFileCount, files.length),
      files,
    }));
  }, logger);

  router.post(
    '/projects/:projectId/files/upload',
    (request: Request, response: Response, next: NextFunction) => {
      uploadFilesMiddleware(request, response, (error?: unknown) => {
        if (!error) {
          void uploadHandler(request, response, next);
          return;
        }

        const errorCode = typeof error === 'object' && error !== null && 'code' in error
          ? String(error.code)
          : null;
        if (errorCode === 'LIMIT_FILE_SIZE') {
          response.status(400).json({
            error: `File too large. Maximum size is ${uploadLimits.maximumFileSizeMegabytes}MB.`,
          });
          return;
        }
        if (errorCode === 'LIMIT_FILE_COUNT') {
          response.status(400).json({
            error: `Too many files. Maximum is ${uploadLimits.maximumFileCount} files.`,
          });
          return;
        }

        const message = error instanceof Error ? error.message : String(error);
        response.status(500).json({ error: message });
      });
    },
  );

  return router;
}
