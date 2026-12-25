/** Run with tsx --tsconfig server/tsconfig.json; use the same DATABASE_PATH as the server. */
import { closeConnection } from '../server/modules/database/index.js';
import { CodexSessionNames } from '../server/modules/providers/list/codex/codex-session-names.service.js';

try {
  const changed = await new CodexSessionNames().synchronize();
  console.log(JSON.stringify({ updatedTitles: changed.length }));
} finally {
  closeConnection();
}
