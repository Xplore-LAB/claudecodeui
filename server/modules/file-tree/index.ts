// fileTreeRoutes: used by the server entrypoint to mount the complete authenticated File Tree API at `/api/file-tree`.
export { browserDownloadRoutes, fileTreeRoutes, openWorkspaceFile } from '@/modules/file-tree/file-tree.module.js';
export { previewWorkspacePdfPage } from '@/modules/file-tree/services/pdf-page-preview.service.js';
