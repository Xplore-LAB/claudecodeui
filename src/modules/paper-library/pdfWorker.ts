// Vite's URL query imports the emitted worker asset rather than its exports.
// oxlint-disable-next-line import/default
import workerUrl from 'pdfjs-dist/build/pdf.worker.min.mjs?url';

/** Used by PaperReader to configure PDF.js with the bundled worker asset. */
export const pdfWorkerUrl = workerUrl;
