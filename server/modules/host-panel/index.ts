import type { Express, RequestHandler } from 'express';

import { cockpitTransport } from './cockpit.service.js';
import { readHostMetrics } from './metrics.service.js';

export { readHostMetrics } from './metrics.service.js';

/** Register owner-only monitoring and the separately authenticated Cockpit gateway at server startup. */
export function installHostPanel(app: Express, authenticate: RequestHandler, owner: () => number | undefined) {
  const gateway = cockpitTransport();
  const guard: RequestHandler = (req, res, next) => {
    const id = (req as typeof req & { user?: { id?: number } }).user?.id;
    if (!id || id !== owner() || !req.headers.authorization?.startsWith('Bearer ')) { res.sendStatus(403); return; }
    res.set('Cache-Control', 'no-store');
    next();
  };
  app.get('/api/host-metrics', authenticate, guard, async (_req, res) => {
    try { res.json(await readHostMetrics()); } catch { res.sendStatus(503); }
  });
  app.post(gateway.mount + '/_session/:action', authenticate, guard, (req, res) => {
    const action = String(req.params.action);
    if (!['open', 'renew', 'close'].includes(action)) { res.sendStatus(404); return; }
    gateway.authorize(req, res, action);
  });
  app.use((req, res, next) => {
    if (req.url.startsWith(gateway.mount + '/')) gateway.handle(req, res);
    else next();
  });
  return gateway;
}
