import http from 'node:http';
import fs from 'node:fs';
import path from 'node:path';
import { Readable } from 'node:stream';
import { pipeline } from 'node:stream/promises';
import { fileURLToPath } from 'node:url';
import { createApp, page, LOOPBACK } from './lib/app.js';
import { DiskStorage } from './lib/disk.js';
import { LLM } from './lib/llm.js';
import { request } from './lib/net.js';
import { Store } from './lib/store.js';

const ROOT = path.dirname(fileURLToPath(import.meta.url));
const TYPES = { '.html': 'text/html; charset=utf-8', '.js': 'text/javascript; charset=utf-8', '.css': 'text/css; charset=utf-8', '.svg': 'image/svg+xml', '.png': 'image/png', '.webmanifest': 'application/manifest+json' };

function asset(pathname) {
  const name = pathname === '/' ? 'index.html' : pathname.slice(1);
  const file = path.join(ROOT, 'public', name);
  if (!/^\w[\w.-]*$/.test(name) || !fs.existsSync(file)) return null;
  return new Response(fs.readFileSync(file), { headers: { 'content-type': TYPES[path.extname(file)] ?? 'application/octet-stream' } });
}

/** Collega l'app (Request/Response) al server HTTP di Node. */
export function listener(app) {
  return http.createServer(async (req, res) => {
    try {
      const hasBody = !['GET', 'HEAD'].includes(req.method);
      const input = new Request(new URL(req.url, 'http://localhost'), {
        method: req.method, headers: Object.entries(req.headersDistinct).flatMap(([k, list]) => list.map((v) => [k, v])),
        ...(hasBody ? { body: Readable.toWeb(req), duplex: 'half' } : {}),
      });
      const out = await (new URL(input.url).pathname.startsWith('/api/') ? app.handle(input, req.socket.remoteAddress) : page(input, asset));
      res.writeHead(out.status, Object.fromEntries(out.headers));
      await pipeline(Readable.fromWeb(out.body), res);
    } catch (err) {
      if (err.code === 'ERR_STREAM_PREMATURE_CLOSE') return;
      if (res.headersSent) return res.destroy();
      res.writeHead(400).end();
    }
  });
}

if (process.argv[1] === fileURLToPath(import.meta.url)) {
  const env = process.env;
  const host = env.HOST || '127.0.0.1';
  const port = Number(env.PORT || 3000);
  const fail = (m) => { console.error(m); process.exit(1); };
  if (!env.FREEAI_API_KEY) fail('Manca FREEAI_API_KEY. Copia .env.example in .env e inserisci il tuo token FreeAI.');
  if (!LOOPBACK.has(host) && !env.OPENMUSE_PASSWORD) fail('Per esporre OpenMuse in rete imposta OPENMUSE_PASSWORD: chiunque entri usa la tua chiave.');
  const app = createApp({
    request,
    store: new Store(new DiskStorage(env.DATA_DIR || path.join(ROOT, 'data'))),
    llm: new LLM({ baseUrl: env.FREEAI_BASE_URL || 'https://www.freeai.com/api/v1', apiKey: env.FREEAI_API_KEY }),
    defaultModel: env.DEFAULT_MODEL || 'auto/coding:free', password: env.OPENMUSE_PASSWORD || '',
  });
  listener(app).listen(port, host, () => console.log(`OpenMuse è pronto: http://${host === '0.0.0.0' ? 'localhost' : host}:${port}`));
}
