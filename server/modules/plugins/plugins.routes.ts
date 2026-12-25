import fs from 'node:fs';
import http from 'node:http';

import express from 'express';

import type { createDshGoBridge, DshGoActionSurface } from './dsh-go-bridge.service.js';
import type { createPluginsService } from './plugins.service.js';

const actionRoutes = new Map<string, DshGoActionSurface>([
  ['/dsh-go/composer-action', 'composer.actions'],
  ['/dsh-go/message-action', 'message.actions'],
  ['/dsh-go/session-action', 'session.actions'],
  ['/dsh-go/composer-tool', 'composer.tools'],
]);

function pluginRequestOwner(req: express.Request): string {
  const id = (req as express.Request & { user?: { id?: string | number } }).user?.id;
  return typeof id === 'number' || typeof id === 'string' ? String(id) : '';
}

function wildcardPath(req: express.Request): string {
  return ((req.params as Record<string, string>)['0'] ?? '').trim();
}

function routeParameter(value: string | string[]): string {
  return Array.isArray(value) ? value[0] ?? '' : value;
}

/** Creates plugin routes; transport streaming remains here while decisions live in the service. */
export function createPluginsRouter(service: ReturnType<typeof createPluginsService>,
  requireDshGoBridge?: () => ReturnType<typeof createDshGoBridge>,
): express.Router {
  const router = express.Router();
  const respond = (operation: (req: express.Request) => unknown | Promise<unknown>) =>
    async (req: express.Request, res: express.Response, next: express.NextFunction) => {
      try { res.json(await operation(req)); } catch (error) { next(error); }
    };

  if (requireDshGoBridge) {
    router.use('/dsh-go', (_req, res, next) => {
      res.setHeader('Cache-Control', 'no-store');
      next();
    });
    router.get('/dsh-go/contributions', respond(req =>
      requireDshGoBridge().contributions(
        typeof req.query.locale === 'string' ? req.query.locale : '',
        [...actionRoutes.values()].find(surface => surface === req.query.surfaces),
      )));
    router.get('/dsh-go/panel', respond(req =>
      requireDshGoBridge().panel(
        typeof req.query.pkg === 'string' ? req.query.pkg : '',
        typeof req.query.id === 'string' ? req.query.id : '',
        typeof req.query.locale === 'string' ? req.query.locale : '',
        req.query.sessionId,
      )));
    router.get('/dsh-go/asset', respond(req => requireDshGoBridge().asset(
      typeof req.query.pkg === 'string' ? req.query.pkg : '',
      typeof req.query.path === 'string' ? req.query.path : '',
    )));
    router.get('/dsh-go/panel-caption', async (req, res, next) => {
      const controller = new AbortController();
      const close = () => controller.abort();
      res.once('close', close);
      try {
        const { pkg, id, locale, sessionId } = req.query;
        await requireDshGoBridge().subscribePanelCaption(
          typeof pkg === 'string' ? pkg : '',
          typeof id === 'string' ? id : '',
          typeof locale === 'string' ? locale : '',
          sessionId, controller.signal,
          caption => {
            if (!res.headersSent) {
              res.type('application/x-ndjson').set('X-Accel-Buffering', 'no');
            }
            if (!res.write(JSON.stringify(caption) + '\n')) controller.abort();
          },
        );
        res.end();
      } catch (error) {
        if (res.headersSent) res.end();
        else next(error);
      } finally {
        res.off('close', close);
      }
    });
    router.get('/dsh-go/panel-stream', async (req, res, next) => {
      const controller = new AbortController();
      const close = () => controller.abort();
      res.once('close', close);
      try {
        const { pkg, id, locale, rev, sessionId } = req.query;
        await requireDshGoBridge().subscribePanel(
          typeof pkg === 'string' ? pkg : '',
          typeof id === 'string' ? id : '',
          typeof locale === 'string' ? locale : '',
          typeof rev === 'string' && rev.length <= 64 ? rev : undefined,
          controller.signal,
          event => {
            if (!res.headersSent) {
              res.setHeader('Content-Type', 'application/x-ndjson');
              res.setHeader('X-Accel-Buffering', 'no');
            }
            if (!res.write(JSON.stringify(event) + '\n')) controller.abort();
          },
          sessionId,
        );
        res.end();
      } catch (error) {
        if (res.headersSent) res.end();
        else next(error);
      } finally {
        res.off('close', close);
      }
    });
    router.post([...actionRoutes.keys()], async (req, res, next) => {
      const controller = new AbortController();
      const close = () => controller.abort();
      res.once('close', close);
      try {
        const surface = actionRoutes.get(req.path.toLowerCase().replace(/\/$/, ''));
        if (!surface) return next();
        const result = await requireDshGoBridge().invokeContextAction(surface, req.body ?? {}, controller.signal, pluginRequestOwner(req));
        if (!controller.signal.aborted) res.json(result);
      } catch (error) {
        if (!controller.signal.aborted) next(error);
      } finally {
        res.off('close', close);
      }
    });
    router.get('/dsh-go/audio/:id/caption', async (req, res, next) => {
      const controller = new AbortController();
      const close = () => controller.abort();
      res.once('close', close);
      try {
        res.type('application/x-ndjson').set('X-Accel-Buffering', 'no');
        const subscription = requireDshGoBridge().subscribeAudioCaption(
          pluginRequestOwner(req), routeParameter(req.params.id), controller.signal,
          caption => {
            if (!res.write(JSON.stringify(caption) + '\n')) controller.abort();
          },
        );
        if (!res.headersSent) res.flushHeaders();
        await subscription;
        res.end();
      } catch (error) {
        if (res.headersSent) res.end();
        else next(error);
      } finally {
        res.off('close', close);
      }
    });
    router.get('/dsh-go/audio/:id', async (req, res, next) => {
      try {
        const { mime, bytes } = await requireDshGoBridge().readAudio(pluginRequestOwner(req), routeParameter(req.params.id));
        res.type(mime).set('X-Content-Type-Options', 'nosniff').send(bytes);
      } catch (error) {
        next(error);
      }
    });
    router.post('/dsh-go/audio/:id/event', respond(req => requireDshGoBridge().endAudio(
      pluginRequestOwner(req), routeParameter(req.params.id), req.body?.event,
    )));
    router.post('/dsh-go/files/:id/upload',
      express.raw({ type: 'application/octet-stream', limit: '8mb' }),
      respond(req => requireDshGoBridge().uploadSelectedFile(
        pluginRequestOwner(req), routeParameter(req.params.id),
        typeof req.query.name === 'string' ? req.query.name : '',
        typeof req.query.mediaType === 'string' ? req.query.mediaType : '', req.body,
      )));
    router.post('/dsh-go/files/:id/complete', respond(req => requireDshGoBridge().finishFileSelection(
      pluginRequestOwner(req), routeParameter(req.params.id), req.body?.status,
    )));
    router.post('/dsh-go/action', async (req, res, next) => {
      const controller = new AbortController();
      const close = () => controller.abort();
      res.once('close', close);
      try {
        const { pkg, id, action, value, locale, sessionId, userGesture } = req.body ?? {};
        const result = await requireDshGoBridge().invokePanel(
          typeof pkg === 'string' ? pkg : '',
          typeof id === 'string' ? id : '',
          typeof action === 'string' ? action : '',
          value,
          typeof locale === 'string' ? locale : '',
          controller.signal,
          sessionId,
          userGesture === true ? pluginRequestOwner(req) : undefined,
        );
        if (!controller.signal.aborted) res.json(result);
      } catch (error) {
        if (!controller.signal.aborted) next(error);
      } finally {
        res.off('close', close);
      }
    });
  }

  router.get('/', respond(() => service.list()));
  router.get('/:name/manifest', respond((req) => service.getManifest(routeParameter(req.params.name))));
  router.get('/:name/assets/*', async (req, res, next) => {
    try {
      const asset = service.resolveAsset(routeParameter(req.params.name), wildcardPath(req));
      res.setHeader('Content-Type', asset.contentType);
      res.setHeader('Cache-Control', 'no-store, no-cache, must-revalidate');
      const stream = fs.createReadStream(asset.path);
      stream.on('error', next);
      stream.pipe(res);
    } catch (error) { next(error); }
  });
  router.put('/:name/enable', respond((req) => service.setEnabled(routeParameter(req.params.name), req.body?.enabled)));
  router.post('/install', respond((req) => service.install(req.body?.url)));
  router.post('/:name/update', respond((req) => service.update(routeParameter(req.params.name))));
  router.all('/:name/rpc/*', async (req, res, next) => {
    try {
      const { port, secrets } = await service.prepareRpc(routeParameter(req.params.name));
      const headers: Record<string, string> = {
        'content-type': String(req.headers['content-type'] ?? 'application/json'),
      };
      for (const [key, value] of Object.entries(secrets)) {
        headers[`x-plugin-secret-${key.toLowerCase()}`] = String(value);
      }
      const query = req.url.includes('?') ? `?${req.url.split('?').slice(1).join('?')}` : '';
      const proxyRequest = http.request({
        hostname: '127.0.0.1', port, path: `/${wildcardPath(req)}${query}`, method: req.method, headers,
      }, (proxyResponse) => {
        res.writeHead(proxyResponse.statusCode ?? 502, proxyResponse.headers);
        proxyResponse.pipe(res);
      });
      proxyRequest.on('error', next);
      if (req.headers['content-length'] && req.body !== undefined) {
        const body = JSON.stringify(req.body);
        proxyRequest.setHeader('content-length', Buffer.byteLength(body));
        proxyRequest.write(body);
      }
      proxyRequest.end();
    } catch (error) { next(error); }
  });
  router.delete('/:name', respond((req) => service.uninstall(routeParameter(req.params.name))));
  return router;
}
