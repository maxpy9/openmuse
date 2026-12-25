import http from 'node:http';
import fs from 'node:fs';
import path from 'node:path';
import { createHash, createHmac, randomBytes, timingSafeEqual } from 'node:crypto';
import { fileURLToPath } from 'node:url';
import { Store, UserError, newId } from './lib/store.js';
import { LLM } from './lib/llm.js';
import { Engine } from './lib/engine.js';
import { TOOLS } from './lib/tools.js';

const ROOT = path.dirname(fileURLToPath(import.meta.url));
const TYPES = { '.html': 'text/html', '.js': 'text/javascript', '.css': 'text/css', '.svg': 'image/svg+xml', '.webmanifest': 'application/manifest+json' };
export const COLORS = ['teal', 'blue', 'rose', 'violet', 'amber', 'green'];
const LOOPBACK = new Set(['127.0.0.1', '::1', 'localhost']);

const text = (v, field, max, required = true) => {
  const s = typeof v === 'string' ? v.trim() : '';
  if (required && !s) throw new UserError(`Compila il campo "${field}".`);
  if (s.length > max) throw new UserError(`"${field}" è troppo lungo (massimo ${max} caratteri).`);
  return s;
};

export function createApp({ store, llm, defaultModel, password = '' }) {
  const engine = new Engine(store, llm, defaultModel);
  const secret = randomBytes(32);
  const session = createHmac('sha256', secret).update('session').digest('hex');
  const digest = (s) => createHash('sha256').update(String(s)).digest();
  let attempts = [];

  const parseAgent = (b, id) => ({
    id, name: text(b.name, 'Nome', 40), role: text(b.role, 'Ruolo', 120), instructions: text(b.instructions, 'Istruzioni', 8000, false),
    color: COLORS.includes(b.color) ? b.color : COLORS[store.db.agents.length % COLORS.length],
    tools: Array.isArray(b.tools) ? b.tools.filter((t) => Object.hasOwn(TOOLS, t)) : [], model: text(b.model, 'Modello', 200, false),
  });
  const parseTeam = (b, id) => {
    const mode = b.mode === 'chain' ? 'chain' : 'lead';
    const leadId = mode === 'lead' ? String(b.leadId ?? '') : '';
    const memberIds = [...new Set(Array.isArray(b.memberIds) ? b.memberIds : [])].filter((m) => m !== leadId);
    if (mode === 'lead' && !store.agent(leadId)) throw new UserError('Scegli chi coordina la squadra.');
    if (!memberIds.length || memberIds.some((m) => !store.agent(m))) throw new UserError('Scegli almeno un agente esistente per la squadra.');
    return { id, name: text(b.name, 'Nome', 60), description: text(b.description, 'Descrizione', 200, false), instructions: text(b.instructions, 'Istruzioni', 4000, false), mode, leadId, memberIds };
  };
  const exists = (kind, id) => { if (!store.db[kind].some((x) => x.id === id)) throw new UserError('Elemento non trovato.', 404); return id; };
  const summary = (c) => ({ id: c.id, title: c.title, target: c.target, updatedAt: c.updatedAt, running: engine.runs.has(c.id) });

  const routes = {
    'GET /api/state': () => ({
      agents: store.db.agents, teams: store.db.teams, memories: store.db.memories, defaultModel,
      chats: [...store.chats.values()].sort((a, b) => b.updatedAt - a.updatedAt).map(summary),
      tools: Object.entries(TOOLS).map(([id, t]) => ({ id, label: t.label, approval: !!t.approval })),
    }),
    'GET /api/models': () => llm.models(),
    'POST /api/agents': (b) => store.upsert('agents', parseAgent(b, newId())),
    'PUT /api/agents/:id': (b, id) => store.upsert('agents', parseAgent(b, exists('agents', id))),
    'DELETE /api/agents/:id': (_, id) => store.remove('agents', id),
    'POST /api/teams': (b) => store.upsert('teams', parseTeam(b, newId())),
    'PUT /api/teams/:id': (b, id) => store.upsert('teams', parseTeam(b, exists('teams', id))),
    'DELETE /api/teams/:id': (_, id) => store.remove('teams', id),
    'POST /api/draft': (b) => engine.draftTeam(text(b.goal, 'Lavoro', 4000)),
    'POST /api/draft/save': (b) => {
      if (!Array.isArray(b.agents) || !b.agents.length || b.agents.length > 5) throw new UserError('Squadra non valida.');
      const agents = b.agents.map((a, i) => parseAgent({ ...a, color: COLORS[(i + 1) % COLORS.length] }, newId()));
      const lead = store.agent('regia') ?? store.db.agents[0];
      const mode = b.mode === 'chain' || !lead ? 'chain' : 'lead';
      const team = { id: newId(), name: text(b.name, 'Nome', 60), description: text(b.description, 'Descrizione', 200, false), instructions: text(b.instructions, 'Istruzioni', 4000, false),
        mode, leadId: mode === 'lead' ? lead.id : '', memberIds: agents.map((a) => a.id) };
      store.db.agents.push(...agents);
      return store.upsert('teams', team);
    },
    'POST /api/memories': (b) => store.addMemory(b.text, 'te'),
    'DELETE /api/memories/:id': (_, id) => store.remove('memories', id),
    'POST /api/chats': (b) => {
      const target = { type: b.target?.type === 'team' ? 'team' : 'agent', id: String(b.target?.id ?? '') };
      engine.resolve(target);
      const content = text(b.text, 'Messaggio', 50_000);
      const chat = store.createChat(target);
      engine.send(chat.id, content);
      return summary(chat);
    },
    'DELETE /api/chats/:id': (_, id) => { engine.stop(id); store.deleteChat(id); },
    'POST /api/chats/:id/messages': (b, id) => { engine.send(id, text(b.text, 'Messaggio', 50_000)); },
    'POST /api/chats/:id/stop': (_, id) => engine.stop(id),
    'POST /api/approvals/:id': (b, id) => engine.answerApproval(id, b.approved === true),
  };

  function events(req, res, id) {
    const chat = store.chat(id);
    res.writeHead(200, { 'content-type': 'text/event-stream', 'cache-control': 'no-cache', 'x-accel-buffering': 'no' });
    const write = (e) => res.write(`data: ${JSON.stringify(e)}\n\n`);
    const listener = (chatId, e) => { if (chatId === id) write(e); };
    write({ type: 'snapshot', chat, files: store.listFiles(id), running: engine.runs.has(id) });
    engine.on('event', listener);
    const ping = setInterval(() => res.write(': ping\n\n'), 25_000);
    res.on('close', () => { clearInterval(ping); engine.off('event', listener); });
  }

  function chatFile(res, id, name, download) {
    const content = store.readFile(id, name);
    const html = /\.html?$/i.test(name);
    const headers = {
      'content-type': `${html && !download ? 'text/html' : 'text/plain'}; charset=utf-8`,
      // I file li scrivono i modelli: sandbox li isola dai dati e dalla sessione di OpenMuse.
      'content-security-policy': "sandbox allow-scripts; default-src 'none'; script-src 'unsafe-inline'; style-src 'unsafe-inline'; img-src data:; font-src data:",
    };
    if (download) headers['content-disposition'] = `attachment; filename*=UTF-8''${encodeURIComponent(path.basename(name)).replace(/[!'()*]/g, (c) => `%${c.charCodeAt(0).toString(16)}`)}`;
    res.writeHead(200, headers);
    res.end(content);
  }

  async function body(req) {
    if (!/^application\/json\b/.test(req.headers['content-type'] ?? '')) throw new UserError('Serve JSON.', 415);
    const chunks = [];
    let size = 0;
    for await (const c of req) { if ((size += c.length) > 300_000) throw new UserError('Richiesta troppo grande.', 413); chunks.push(c); }
    try { return Object(JSON.parse(Buffer.concat(chunks).toString() || '{}')); } catch { throw new UserError('JSON non valido.'); }
  }
  function json(res, status, value, headers = {}) {
    res.writeHead(status, { 'content-type': 'application/json; charset=utf-8', 'cache-control': 'no-store', ...headers });
    res.end(JSON.stringify(value ?? { ok: true }));
  }

  async function handle(req, res) {
    const url = new URL(req.url, 'http://x');
    const host = req.headers.host ?? '';
    res.setHeader('x-content-type-options', 'nosniff');
    res.setHeader('referrer-policy', 'no-referrer');
    // Senza password si risponde solo a nomi locali, per bloccare il DNS rebinding.
    if (!password && !LOOPBACK.has(host.replace(/:\d+$/, '').replace(/^\[|\]$/g, ''))) throw new UserError('Host non consentito.', 403);
    if (req.method !== 'GET' && req.headers.origin && URL.parse(req.headers.origin)?.host !== host) throw new UserError('Origine non consentita.', 403);

    if (!url.pathname.startsWith('/api/')) {
      if (req.method !== 'GET') throw new UserError('Metodo non consentito.', 405);
      const name = url.pathname === '/' ? 'index.html' : url.pathname.slice(1);
      const file = path.join(ROOT, 'public', name);
      if (!/^[\w.-]+$/.test(name) || !fs.existsSync(file)) throw new UserError('Pagina non trovata.', 404);
      res.writeHead(200, {
        'content-type': `${TYPES[path.extname(file)] ?? 'application/octet-stream'}; charset=utf-8`, 'cache-control': 'no-cache',
        'content-security-policy': "default-src 'self'; style-src 'self' 'unsafe-inline'; img-src 'self' data:; frame-src 'self'; base-uri 'none'; form-action 'self'; frame-ancestors 'none'",
      });
      return res.end(fs.readFileSync(file));
    }

    if (req.method === 'POST' && url.pathname === '/api/login') {
      const b = await body(req);
      attempts = attempts.filter((t) => Date.now() - t < 60_000);
      if (attempts.length >= 10) throw new UserError('Troppi tentativi. Aspetta un minuto.', 429);
      if (!password || !timingSafeEqual(digest(b.password), digest(password))) { attempts.push(Date.now()); throw new UserError('Password errata.', 401); }
      const secure = req.headers['x-forwarded-proto'] === 'https' ? '; Secure' : '';
      return json(res, 200, null, { 'set-cookie': `openmuse=${session}; HttpOnly; SameSite=Strict; Path=/; Max-Age=2592000${secure}` });
    }
    if (password) {
      const cookie = /(?:^|;\s*)openmuse=([^;]*)/.exec(req.headers.cookie ?? '')?.[1] ?? '';
      if (!timingSafeEqual(digest(cookie), digest(session))) throw new UserError('Accesso richiesto.', 401);
    }

    const [, , kind, id, ...rest] = url.pathname.split('/').map(decodeURIComponent);
    if (req.method === 'GET' && kind === 'chats' && rest[0] === 'events') return events(req, res, id);
    if (req.method === 'GET' && kind === 'chats' && rest[0] === 'files') return chatFile(res, id, rest.slice(1).join('/'), url.searchParams.has('download'));
    const route = [url.pathname, `/api/${kind}/:id${rest.length ? `/${rest.join('/')}` : ''}`].map((p) => routes[`${req.method} ${p}`]).find(Boolean);
    if (!route) throw new UserError('Percorso non trovato.', 404);
    const input = req.method === 'GET' || req.method === 'DELETE' ? {} : await body(req);
    json(res, 200, await route(input, id));
  }

  const server = http.createServer((req, res) => {
    handle(req, res).catch((err) => {
      if (res.headersSent) return res.destroy();
      const status = err instanceof UserError ? err.status : err instanceof URIError ? 400 : 502;
      if (status === 502) console.error(err);
      json(res, status, { error: err.message });
    });
  });
  return { server, engine };
}

if (process.argv[1] === fileURLToPath(import.meta.url)) {
  const env = process.env;
  const host = env.HOST || '127.0.0.1';
  const port = Number(env.PORT || 3000);
  const fail = (m) => { console.error(m); process.exit(1); };
  if (!env.FREEAI_API_KEY) fail('Manca FREEAI_API_KEY. Copia .env.example in .env e inserisci il tuo token FreeAI.');
  if (!LOOPBACK.has(host) && !env.OPENMUSE_PASSWORD) fail('Per esporre OpenMuse in rete imposta OPENMUSE_PASSWORD: chiunque entri usa la tua chiave.');
  const { server } = createApp({
    store: new Store(env.DATA_DIR || path.join(ROOT, 'data')),
    llm: new LLM({ baseUrl: env.FREEAI_BASE_URL || 'https://www.freeai.com/api/v1', apiKey: env.FREEAI_API_KEY }),
    defaultModel: env.DEFAULT_MODEL || 'auto/coding:free', password: env.OPENMUSE_PASSWORD || '',
  });
  server.listen(port, host, () => console.log(`OpenMuse è pronto: http://${host === '0.0.0.0' ? 'localhost' : host}:${port}`));
}
