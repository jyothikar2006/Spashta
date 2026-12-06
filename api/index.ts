import express from 'express';
import type { NextFunction, Request, Response } from 'express';
import { apiRouter } from '../server/api.js';

const app = express();

app.set('trust proxy', 1);
app.use(express.json());

// Mount API routes on both /api (when Vercel preserves the /api prefix)
// and / (if a proxy strips the /api prefix).
app.use('/api', apiRouter);
app.use('/', apiRouter);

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

export default app;
