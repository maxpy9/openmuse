import { createHash, createHmac, timingSafeEqual } from 'node:crypto';
import { UserError, newId } from './store.js';
import { Engine } from './engine.js';
import { TOOLS } from './tools.js';

const PAGE_CSP = "default-src 'self'; style-src 'self' 'unsafe-inline'; img-src 'self' data:; frame-src 'self'; base-uri 'none'; form-action 'self'; frame-ancestors 'none'";

const COLORS = ['teal', 'blue', 'rose', 'violet', 'amber', 'green'];
export const LOOPBACK = new Set(['127.0.0.1', '::1', 'localhost']);

const text = (v, field, max, required = true) => {
  const s = typeof v === 'string' ? v.trim() : '';
  if (required && !s) throw new UserError(`Compila il campo "${field}".`);
  if (s.length > max) throw new UserError(`"${field}" è troppo lungo (massimo ${max} caratteri).`);
  return s;
};

const json = (status, value, headers = {}) => new Response(JSON.stringify(value ?? { ok: true }), {
  status, headers: { 'content-type': 'application/json; charset=utf-8', 'cache-control': 'no-store', 'x-content-type-options': 'nosniff', ...headers },
});

/** Pagine e risorse statiche: `asset(percorso)` restituisce una Response oppure null. */
export async function page(request, asset) {
  if (request.method !== 'GET') return json(405, { error: 'Metodo non consentito.' });
  const found = await asset(new URL(request.url).pathname);
  if (!found) return json(404, { error: 'Pagina non trovata.' });
  const res = new Response(found.body, found);
  for (const [k, v] of Object.entries({ 'content-security-policy': PAGE_CSP, 'cache-control': 'no-cache', 'x-content-type-options': 'nosniff', 'referrer-policy': 'no-referrer' })) res.headers.set(k, v);
  return res;
}

/** API di OpenMuse, da Request a Response: la stessa su Node e su Cloudflare. */
export function createApp({ store, llm, defaultModel, request, password = '' }) {
  const engine = new Engine(store, llm, defaultModel, request);
  // Cambiare password chiude le sessioni aperte.
  const session = createHmac('sha256', store.db.secret).update(password).digest('hex');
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

  function events(id) {
    const chat = store.chat(id);
    const encoder = new TextEncoder();
    let close;
    return new Response(new ReadableStream({
      start(controller) {
        const write = (text) => { try { controller.enqueue(encoder.encode(text)); } catch { close(); } };
        const listener = (chatId, e) => { if (chatId === id) write(`data: ${JSON.stringify(e)}\n\n`); };
        const ping = setInterval(() => write(': ping\n\n'), 25_000);
        close = () => { clearInterval(ping); engine.off('event', listener); };
        engine.on('event', listener);
        write(`data: ${JSON.stringify({ type: 'snapshot', chat, files: store.listFiles(id) })}\n\n`);
      },
      cancel() { close(); },
    }), { headers: { 'content-type': 'text/event-stream', 'cache-control': 'no-cache', 'x-accel-buffering': 'no' } });
  }

  function chatFile(id, name, download) {
    const html = /\.html?$/i.test(name);
    const headers = {
      'content-type': `${html && !download ? 'text/html' : 'text/plain'}; charset=utf-8`,
      'x-content-type-options': 'nosniff',
      // I file li scrivono i modelli: sandbox li isola dai dati e dalla sessione di OpenMuse.
      'content-security-policy': "sandbox allow-scripts; default-src 'none'; script-src 'unsafe-inline'; style-src 'unsafe-inline'; img-src data:; font-src data:",
    };
    if (download) headers['content-disposition'] = `attachment; filename*=UTF-8''${encodeURIComponent(name.split('/').at(-1)).replace(/[!'()*]/g, (c) => `%${c.charCodeAt(0).toString(16)}`)}`;
    return new Response(store.readFile(id, name), { headers });
  }

  async function body(req) {
    if (!/^application\/json\b/.test(req.headers.get('content-type') ?? '')) throw new UserError('Serve JSON.', 415);
    const decoder = new TextDecoder();
    let size = 0;
    let raw = '';
    for await (const c of req.body ?? []) {
      if ((size += c.length) > 300_000) throw new UserError('Richiesta troppo grande.', 413);
      raw += decoder.decode(c, { stream: true });
    }
    try { return Object(JSON.parse(raw || '{}')); } catch { throw new UserError('JSON non valido.'); }
  }

  async function route(req, ip) {
    const url = new URL(req.url);
    const host = req.headers.get('host') ?? url.host;
    const origin = req.headers.get('origin');
    // Senza password si risponde solo a nomi locali, per bloccare il DNS rebinding.
    if (!password && !LOOPBACK.has(host.replace(/:\d+$/, '').replace(/^\[|\]$/g, ''))) throw new UserError('Host non consentito.', 403);
    if (req.method !== 'GET' && origin && URL.parse(origin)?.host !== host) throw new UserError('Origine non consentita.', 403);

    if (req.method === 'POST' && url.pathname === '/api/login') {
      const b = await body(req);
      attempts = attempts.filter((t) => Date.now() - t.at < 60_000);
      if (attempts.length >= 100 || attempts.filter((t) => t.ip === ip).length >= 10) throw new UserError('Troppi tentativi. Aspetta un minuto.', 429);
      if (!password || !timingSafeEqual(digest(b.password), digest(password))) { attempts.push({ ip, at: Date.now() }); throw new UserError('Password errata.', 401); }
      const secure = url.protocol === 'https:' || req.headers.get('x-forwarded-proto') === 'https' ? '; Secure' : '';
      return json(200, null, { 'set-cookie': `openmuse=${session}; HttpOnly; SameSite=Strict; Path=/; Max-Age=31536000${secure}` });
    }
    if (password) {
      const cookie = /(?:^|;\s*)openmuse=([^;]*)/.exec(req.headers.get('cookie') ?? '')?.[1] ?? '';
      if (!timingSafeEqual(digest(cookie), digest(session))) throw new UserError('Accesso richiesto.', 401);
    }

    const [, , kind, id, ...rest] = url.pathname.split('/').map(decodeURIComponent);
    if (req.method === 'GET' && kind === 'chats' && rest[0] === 'events') return events(id);
    if (req.method === 'GET' && kind === 'chats' && rest[0] === 'files') return chatFile(id, rest.slice(1).join('/'), url.searchParams.has('download'));
    const handler = [url.pathname, `/api/${kind}/:id${rest.length ? `/${rest.join('/')}` : ''}`].map((p) => routes[`${req.method} ${p}`]).find(Boolean);
    if (!handler) throw new UserError('Percorso non trovato.', 404);
    const input = req.method === 'GET' || req.method === 'DELETE' ? {} : await body(req);
    return json(200, await handler(input, id));
  }

  const handle = (req, ip = '') => route(req, ip).catch((err) => {
    const status = err instanceof UserError ? err.status : err instanceof URIError ? 400 : 502;
    if (status === 502) console.error(err);
    return json(status, { error: err.message });
  });
  return { handle, engine };
}
