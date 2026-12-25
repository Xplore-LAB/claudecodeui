import { Router, raw } from 'express';
import type { Request } from 'express';
import multer from 'multer';

import { annotatePaper } from '@/modules/paper-library/services/paper-annotate.service.js';
import { downloadPaper } from '@/modules/paper-library/services/paper-download.service.js';
import { reflowPaper } from '@/modules/paper-library/services/paper-reflow.service.js';
import { translatePaperExcerpt } from '@/modules/paper-library/services/paper-translation.service.js';
import { connectZoteroCloud, disconnectZoteroCloud, parseZoteroSync, syncZoteroPaper, zoteroCloudStatus } from '@/modules/paper-library/services/zotero-cloud.service.js';
import { AppError, asyncHandler, createApiSuccessResponse } from '@/shared/utils.js';

/** Mounted by the server behind authentication for the workspace paper library. */
export const paperLibraryRoutes = Router();

function currentUser(request: Request): number {
  const id = Number((request as Request & { user?: { id?: number } }).user?.id);
  if (!Number.isSafeInteger(id) || id < 1) {
    throw new AppError('Sign in to CloudCLI.', { statusCode: 401, code: 'ZOTERO_SIGN_IN' });
  }
  return id;
}

paperLibraryRoutes.get('/zotero', asyncHandler(async (req, res) => {
  res.set('Cache-Control', 'no-store').json(createApiSuccessResponse(zoteroCloudStatus(currentUser(req))));
}));

paperLibraryRoutes.put('/zotero', asyncHandler(async (req, res) => {
  const user = currentUser(req);
  const apiKey = typeof req.body?.apiKey === 'string' ? req.body.apiKey.trim() : '';
  if (!/^[A-Za-z0-9]{16,128}$/.test(apiKey)) {
    throw new AppError('Enter a Zotero cloud API key.', { statusCode: 400, code: 'ZOTERO_BAD_KEY' });
  }
  const controller = new AbortController();
  res.once('close', () => controller.abort());
  const data = await connectZoteroCloud(user, apiKey, controller.signal);
  if (!controller.signal.aborted) res.set('Cache-Control', 'no-store').json(createApiSuccessResponse(data));
}));

paperLibraryRoutes.delete('/zotero', asyncHandler(async (req, res) => {
  res.set('Cache-Control', 'no-store').json(createApiSuccessResponse(disconnectZoteroCloud(currentUser(req))));
}));

paperLibraryRoutes.post('/zotero/sync', asyncHandler(async (req, res) => {
  const user = currentUser(req);
  const input = parseZoteroSync(req.body);
  const controller = new AbortController();
  res.once('close', () => controller.abort());
  const data = await syncZoteroPaper(user, input, controller.signal);
  if (!controller.signal.aborted) res.set('Cache-Control', 'no-store').json(createApiSuccessResponse(data));
}));

paperLibraryRoutes.post('/download', asyncHandler(async (req, res) => {
  const reference = typeof req.body?.reference === 'string' ? req.body.reference.trim() : '';
  if (!reference || reference.length > 2000 || /[\x00-\x1f\x7f]/.test(reference)) {
    throw new AppError('Provide one DOI or complete reference.', { statusCode: 400, code: 'INVALID_PAPER_REFERENCE' });
  }
  const controller = new AbortController();
  res.once('close', () => controller.abort());
  const { pdf, filename } = await downloadPaper(reference, controller.signal);
  if (controller.signal.aborted) return;
  res.set('Cache-Control', 'no-store').set('X-Paper-Filename', encodeURIComponent(filename)).type('application/pdf').send(pdf);
}));

paperLibraryRoutes.post('/translate-excerpt', asyncHandler(async (req, res) => {
  const source = typeof req.body?.source === 'string' ? req.body.source.trim() : '';
  const target = req.body?.target;
  if (!source || source.length > 1200 || (target !== 'zh-CN' && target !== 'zh-TW')) {
    throw new AppError('Provide one excerpt and a supported language.', { statusCode: 400, code: 'INVALID_PAPER_EXCERPT' });
  }
  const controller = new AbortController();
  res.once('close', () => controller.abort());
  const text = await translatePaperExcerpt(source, target, controller.signal);
  if (!controller.signal.aborted) res.set('Cache-Control', 'no-store').json(createApiSuccessResponse({ text }));
}));

paperLibraryRoutes.post('/reflow', raw({ type: 'application/pdf', limit: '50mb' }), asyncHandler(async (req, res) => {
  if (!Buffer.isBuffer(req.body) || req.body.subarray(0, 5).toString() !== '%PDF-') {
    throw new AppError('Provide a valid PDF file.', { statusCode: 400, code: 'INVALID_PAPER_PDF' });
  }
  const controller = new AbortController();
  res.once('close', () => controller.abort());
  const content = await reflowPaper(req.body, controller.signal);
  if (!controller.signal.aborted) res.set('Cache-Control', 'no-store').json(createApiSuccessResponse(content));
}));

const annotationUpload = multer({
  storage: multer.memoryStorage(),
  limits: { files: 1, fields: 1, fileSize: 50 * 1024 * 1024, fieldSize: 1024 * 1024 },
}).single('pdf');

paperLibraryRoutes.post('/annotate', annotationUpload, asyncHandler(async (req, res) => {
  if (!req.file?.buffer || typeof req.body?.notes !== 'string') {
    throw new AppError('Provide a PDF and its selected notes.', { statusCode: 400, code: 'INVALID_PAPER_NOTES' });
  }
  const controller = new AbortController();
  res.once('close', () => controller.abort());
  const output = await annotatePaper(req.file.buffer, req.body.notes, controller.signal);
  if (!controller.signal.aborted) res.set('Cache-Control', 'no-store').type('application/pdf').send(output);
}));
