import express from 'express';
import type { NextFunction, Request, Response } from 'express';
import type { IncomingMessage, ServerResponse } from 'http';

let cachedApp: express.Express | null = null;

async function getApp(): Promise<express.Express> {
  if (cachedApp) return cachedApp;

  let apiModule: { apiRouter: express.Router };
  try {
    apiModule = await import('../server/api.js');
  } catch (primaryErr: unknown) {
    const code = (primaryErr as { code?: unknown })?.code;
    if (code === 'ERR_MODULE_NOT_FOUND') {
      apiModule = await import('../server/api.ts');
    } else {
      throw primaryErr;
    }
  }

  const app = express();
  app.set('trust proxy', 1);
  app.use(express.json());

  // Mount API routes on both /api (when Vercel preserves the /api prefix)
  // and / (if a proxy strips the /api prefix).
  app.use('/api', apiModule.apiRouter);
  app.use('/', apiModule.apiRouter);

  // Return JSON for malformed payloads or unhandled errors inside /api
  app.use((err: unknown, _req: Request, res: Response, _next: NextFunction) => {
    const rawStatus = (err as { status?: unknown })?.status;
    const status = typeof rawStatus === 'number' && rawStatus >= 400 && rawStatus < 600 ? rawStatus : 500;
    res.status(status).json({
      error: status === 400 ? 'Invalid request payload.' : 'Server error. Please try again.',
    });
  });

  // Always return JSON for unknown /api routes rather than HTML 404s.
  app.use((_req: Request, res: Response) => {
    res.status(404).json({ error: 'API route not found.' });
  });

  cachedApp = app;
  return app;
}

export default async function handler(req: IncomingMessage, res: ServerResponse): Promise<void> {
  try {
    const app = await getApp();
    await new Promise<void>((resolve) => {
      res.once('finish', resolve);
      res.once('close', resolve);
      app(req as Request, res as Response);
    });
  } catch (err: unknown) {
    console.error('[VERCEL API BOOT ERROR]', err);
    if (!res.headersSent) {
      res.statusCode = 500;
      res.setHeader('Content-Type', 'application/json; charset=utf-8');
      res.end(
        JSON.stringify({
          error: 'Server initialization failed.',
          code: typeof (err as { code?: unknown })?.code === 'string' ? (err as { code: string }).code : 'INIT_ERROR',
          detail: err instanceof Error ? err.message : String(err),
        })
      );
    } else if (!res.writableEnded) {
      res.end();
    }
  }
}
