import './env.ts';
import express, { type Request, type Response, type NextFunction } from 'express';
import { rateLimit } from 'express-rate-limit';
import { hash, verify } from '@node-rs/argon2';
import { randomUUID } from 'node:crypto';
import { existsSync } from 'node:fs';
import type { Server } from 'node:http';
import { pathToFileURL } from 'node:url';
import { z } from 'zod';
import { openDatabase, type Database } from './db.ts';
import { account, commerce, digest, Problem, token } from './commerce.ts';
import { edit, evalProfile, filter, profile } from './schema.ts';
import { serveMcp } from './mcp.ts';
import { conversation, runGenie } from './genie.ts';
import { transcribeVoice } from './voice.ts';
import { attachLiveVoice } from './liveVoice.ts';

function sessionValue(cookie?: string) {
  return (
    cookie
      ?.split(';')
      .map((part) => part.trim())
      .find((part) => part.startsWith('twiggy_session='))
      ?.slice(15) ?? ''
  );
}

async function credentialOwner(db: Database, value: string, kind: string, now: number) {
  if (!value || value.length > 200)
    throw new Problem('UNAUTHORIZED', 'Valid credentials required.', 401);
  const {
    rows: [row],
  } = await db.query<{ owner: string }>(
    'SELECT owner FROM credentials WHERE digest=$1 AND kind=$2 AND expires>$3',
    [digest(value), kind, now],
  );
  if (!row) throw new Problem('UNAUTHORIZED', 'Valid credentials required.', 401);
  return row.owner;
}

export function enableLiveVoice(server: Server, db: Database) {
  return attachLiveVoice(server, async (request) => {
    const expected =
      process.env.PUBLIC_ORIGIN ?? process.env.RENDER_EXTERNAL_URL ?? 'http://' + request.headers.host;
    if (request.headers.origin !== expected)
      throw new Problem('BAD_ORIGIN', 'Origin is not allowed.', 403);
    return credentialOwner(db, sessionValue(request.headers.cookie), 'session', Date.now());
  });
}

export function makeApp(db: Database, mcpUrl: () => string, now = Date.now) {
  const app = express();
  const api = commerce(db, now);
  const publicOrigin = process.env.PUBLIC_ORIGIN ?? process.env.RENDER_EXTERNAL_URL;
  if (process.env.TRUST_PROXY === '1') app.set('trust proxy', 1);
  app.disable('x-powered-by');
  app.use(express.json({ limit: '24kb' }));
  app.use((req, res, next) => {
    const origin = req.get('origin');
    const expected = publicOrigin ?? req.protocol + '://' + req.get('host');
    if (origin && origin !== expected && (req.method !== 'GET' || req.path === '/mcp'))
      return next(new Problem('BAD_ORIGIN', 'Origin is not allowed.', 403));
    res.set('X-Content-Type-Options', 'nosniff');
    res.set('Referrer-Policy', 'no-referrer');
    if (req.path.startsWith('/api') || req.path === '/mcp') res.set('Cache-Control', 'no-store');
    next();
  });
  const limit = (max: number) =>
    rateLimit({ windowMs: 60_000, limit: max, standardHeaders: 'draft-8', legacyHeaders: false });
  const sessions = new Map<string, ReturnType<typeof conversation>>();
  const raw = (req: Request) => sessionValue(req.headers.cookie);
  const identify = (value: string, kind: string) => credentialOwner(db, value, kind, now());
  async function issue(owner: string, kind: string, ttl: number) {
    const value = token();
    await db.query('INSERT INTO credentials VALUES ($1,$2,$3,$4)', [
      digest(value),
      owner,
      kind,
      now() + ttl,
    ]);
    return value;
  }
  const owner = (req: Request) => identify(raw(req), 'session');
  const cookieOptions = {
    httpOnly: true,
    sameSite: 'lax' as const,
    secure: publicOrigin?.startsWith('https://') ?? false,
    path: '/',
  };
  const loginInput = z.object({ email: z.email().toLowerCase(), password: z.string().min(8).max(128) });
  const day = 86_400_000;
  app.get('/health', async (_req, res) => {
    await db.query('SELECT 1');
    res.json({ ok: true });
  });
  app.get('/api/status', async (_req, res) => {
    await db.query('SELECT 1');
    const revision = process.env.RENDER_GIT_COMMIT?.match(/^[a-f0-9]{7,40}$/i)?.[0];
    res.json({
      ok: true,
      revision: revision ?? null,
      planner: process.env.LLM_API_KEY ? 'configured' : 'local',
    });
  });
  app.post('/api/signup', limit(12), async (req, res) => {
    const input = loginInput.extend({ profile }).parse(req.body);
    const id = randomUUID();
    const result = await db.query(
      'INSERT INTO accounts (id,email,password,profile) VALUES ($1,$2,$3,$4) ON CONFLICT(email) DO NOTHING RETURNING id',
      [id, input.email, await hash(input.password), JSON.stringify(input.profile)],
    );
    if (!result.rows.length)
      throw new Problem('EMAIL_IN_USE', 'This email already has an account.', 409);
    res.cookie('twiggy_session', await issue(id, 'session', day * 7), {
      ...cookieOptions,
      maxAge: day * 7,
    });
    res.status(201).json({ profile: input.profile });
  });
  app.post('/api/login', limit(15), async (req, res) => {
    const input = loginInput.parse(req.body);
    const {
      rows: [user],
    } = await db.query<{ id: string; password: string; profile: unknown }>(
      'SELECT id,password,profile FROM accounts WHERE email=$1',
      [input.email],
    );
    if (!user || !(await verify(user.password, input.password)))
      throw new Problem('BAD_LOGIN', 'Incorrect email or password.', 401);
    res.cookie('twiggy_session', await issue(user.id, 'session', day * 7), {
      ...cookieOptions,
      maxAge: day * 7,
    });
    res.json({ profile: user.profile });
  });
  app.post('/api/logout', async (req, res) => {
    await db.query('DELETE FROM credentials WHERE digest=$1 AND kind=$2', [digest(raw(req)), 'session']);
    res.clearCookie('twiggy_session', cookieOptions).json({ ok: true });
  });
  app.get('/api/profile', async (req, res) =>
    res.json({ profile: (await account(db, await owner(req))).profile }),
  );
  app.put('/api/profile', async (req, res) => {
    const id = await owner(req);
    const value = profile.parse(req.body);
    await db.query('UPDATE accounts SET profile=$2,revision=revision+1 WHERE id=$1', [
      id,
      JSON.stringify(value),
    ]);
    res.json({ profile: value });
  });
  app.post('/api/eval/token', limit(90), async (req, res) => {
    const value = evalProfile.parse(req.body);
    const id = randomUUID();
    await db.query('INSERT INTO accounts (id,profile) VALUES ($1,$2)', [
      id,
      JSON.stringify({ ...value, address: value.city + ' city centre' }),
    ]);
    res.json({ token: await issue(id, 'bearer', day) });
  });
  app.post('/api/mcp/token', limit(12), async (req, res) =>
    res.json({ token: await issue(await owner(req), 'bearer', day * 30) }),
  );
  app.delete('/api/mcp/token', async (req, res) => {
    await db.query('DELETE FROM credentials WHERE owner=$1 AND kind=$2', [await owner(req), 'bearer']);
    res.json({ ok: true });
  });
  app.all('/mcp', async (req, res) => {
    const bearer = req.get('authorization')?.match(/^Bearer (\S+)$/i)?.[1] ?? '';
    let user: string;
    try {
      user = await identify(bearer, 'bearer');
    } catch (error) {
      if (error instanceof Problem) res.set('WWW-Authenticate', 'Bearer realm="Twiggy"');
      throw error;
    }
    await serveMcp(req, res, user, api);
  });
  app.get('/api/cart', async (req, res) => res.json(await api.view(await owner(req))));
  app.post('/api/cart', async (req, res) =>
    res.json(await api.edit(await owner(req), edit.parse(req.body))),
  );
  app.post('/api/restaurants/search', async (req, res) =>
    res.json({ restaurants: await api.search(await owner(req), filter.parse(req.body)) }),
  );
  app.get('/api/restaurants/:id/menu', async (req, res) =>
    res.json({
      restaurants: await api.search(await owner(req), { restaurant_id: req.params.id }, true),
    }),
  );
  app.post('/api/orders/preview', async (req, res) => {
    const input = z
      .object({ approve_budget: z.boolean().optional(), expected_revision: z.number().int().optional() })
      .parse(req.body ?? {});
    res.json(await api.preview(await owner(req), input.approve_budget, input.expected_revision));
  });
  app.post('/api/orders', async (req, res) => {
    const { confirmation_id } = z
      .object({ confirmation_id: z.string().min(1).max(100) })
      .parse(req.body);
    res.json(await api.place(await owner(req), confirmation_id));
  });
  app.get('/api/orders/:id', async (req, res) =>
    res.json(await api.track(await owner(req), req.params.id)),
  );
  app.post('/api/orders/:id/cancel', async (req, res) =>
    res.json(await api.cancel(await owner(req), req.params.id)),
  );
  app.get('/api/orders', async (req, res) => {
    const { limit, offset } = z
      .object({
        limit: z.coerce.number().int().min(1).max(100).default(20),
        offset: z.coerce.number().int().min(0).max(100_000).default(0),
      })
      .parse(req.query);
    res.json(await api.orders(await owner(req), limit, offset));
  });
  app.get('/api/orders/:id/events', async (req, res) => {
    const id = await owner(req);
    const orderId = req.params.id;
    const first = await api.track(id, orderId);
    res.set({ 'Content-Type': 'text/event-stream', 'X-Accel-Buffering': 'no' });
    res.flushHeaders();
    let status = '';
    let running = false;
    const send = (order: typeof first) => {
      if (order.status !== status) res.write('data: ' + JSON.stringify(order) + '\n\n');
      status = order.status;
      if (['DELIVERED', 'CANCELLED'].includes(status)) res.end();
    };
    send(first);
    if (res.writableEnded) return;
    const timer = setInterval(async () => {
      if (running) return;
      running = true;
      try {
        await owner(req);
        send(await api.track(id, orderId));
      } catch {
        res.end();
      } finally {
        running = false;
      }
    }, 1500);
    res.on('close', () => clearInterval(timer));
  });
  app.post(
    '/api/voice/transcribe',
    limit(12),
    async (req, _res, next) => {
      await owner(req);
      next();
    },
    express.raw({ type: 'audio/*', limit: '3mb', inflate: false }),
    async (req, res) => {
      res.json({ text: await transcribeVoice(req.body, req.get('content-type') ?? '') });
    },
  );
  app.post('/api/chat', limit(90), async (req, res) => {
    const supplied = req.get('authorization')?.match(/^Bearer (\S+)$/i)?.[1];
    const evalSecret = process.env.EVAL_CHAT_SECRET;
    const evalAllowed =
      supplied &&
      (evalSecret ? req.get('x-eval-secret') === evalSecret : !publicOrigin && !process.env.LLM_API_KEY);
    const id = evalAllowed ? await identify(supplied, 'bearer') : await owner(req);
    const { text } = z.object({ text: z.string().trim().min(1).max(1000) }).parse(req.body);
    for (const [key, item] of sessions)
      if (!item.running && now() - item.touched > 3_600_000) sessions.delete(key);
    const state = sessions.get(id) ?? conversation();
    if (state.running) throw new Problem('TURN_RUNNING', 'Wait for the current reply.', 409);
    state.running = true;
    state.touched = now();
    sessions.set(id, state);
    let bearer: string | undefined;
    try {
      bearer = await issue(id, 'bearer', 120_000);
      res.set({ 'Content-Type': 'application/x-ndjson', 'X-Accel-Buffering': 'no' });
      res.flushHeaders();
      const emit = (event: string, data: unknown) => {
        if (!res.destroyed) res.write(JSON.stringify({ event, data }) + '\n');
      };
      try {
        await runGenie({
          url: mcpUrl(),
          bearer,
          text,
          state,
          emit,
          orders: () => api.orders(id),
          now,
        });
      } catch {
        emit('text', 'Genie couldn’t connect to the ordering service. Please try again.');
        emit('decision', { action: 'error' });
      }
    } finally {
      state.running = false;
      res.end();
      if (bearer) await db.query('DELETE FROM credentials WHERE digest=$1', [digest(bearer)]);
    }
  });
  app.use(express.static('dist'));
  app.get('/', (_req, res) => {
    if (!existsSync('dist/index.html')) return res.send('Build the web app with npm run build.');
    res.sendFile('dist/index.html', { root: process.cwd() });
  });
  app.use((error: unknown, _req: Request, res: Response, next: NextFunction) => {
    if (res.headersSent) return next(error);
    if (error instanceof Problem)
      return res.status(error.status).json({ code: error.code, message: error.message });
    if (error instanceof z.ZodError)
      return res.status(400).json({
        code: 'INVALID_INPUT',
        message: 'Check the supplied fields.',
        issues: error.issues.map(({ path, message }) => ({ path, message })),
      });
    if (error instanceof SyntaxError && 'status' in error)
      return res.status(400).json({ code: 'INVALID_JSON', message: 'Invalid JSON.' });
    console.error('Request failed', error instanceof Error ? error.name : 'Error');
    res.status(500).json({ code: 'INTERNAL', message: 'Twiggy could not complete this request.' });
  });
  return app;
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  const db = await openDatabase();
  const port = Number(process.env.PORT ?? 3000);
  const server = makeApp(db, () => 'http://127.0.0.1:' + port + '/mcp').listen(port, '0.0.0.0', () => {
    console.log('Twiggy is listening on port ' + port);
  });
  const closeVoice = enableLiveVoice(server, db);
  process.on('SIGTERM', () => {
    closeVoice();
    server.close(() => {
      void db.close();
    });
  });
}
