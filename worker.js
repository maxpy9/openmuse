import { Buffer } from 'node:buffer';
import { DurableObject, WorkerEntrypoint } from 'cloudflare:workers';
import assets from './assets.gen.js';
import { createApp, page } from './lib/app.js';
import { LLM } from './lib/llm.js';
import { Store } from './lib/store.js';

const PART = 500_000; // Un valore SQLite può pesare al massimo 2 MB: i testi lunghi si dividono.

class SqlStorage {
  constructor(sql) {
    this.sql = sql;
    sql.exec('CREATE TABLE IF NOT EXISTS docs (key TEXT, part INTEGER, value TEXT, size INTEGER, PRIMARY KEY (key, part)) WITHOUT ROWID');
  }
  get(key) {
    const rows = this.sql.exec('SELECT value FROM docs WHERE key = ? ORDER BY part', key).toArray();
    return rows.length ? rows.map((r) => r.value).join('') : null;
  }
  set(key, value) {
    const parts = Math.max(1, Math.ceil(value.length / PART));
    for (let i = 0; i < parts; i++) {
      const text = value.slice(i * PART, (i + 1) * PART);
      this.sql.exec('INSERT OR REPLACE INTO docs VALUES (?, ?, ?, ?)', key, i, text, new TextEncoder().encode(text).length);
    }
    this.sql.exec('DELETE FROM docs WHERE key = ? AND part >= ?', key, parts);
  }
  delete(key) { this.sql.exec('DELETE FROM docs WHERE key = ?', key); }
  list(prefix) {
    return this.sql.exec('SELECT key, SUM(size) AS size FROM docs WHERE substr(key, 1, ?) = ? GROUP BY key', prefix.length, prefix).toArray();
  }
}

/**
 * Uscita verso internet. Il piano gratuito concede 50 richieste esterne per esecuzione:
 * passando da qui ognuna ha un'esecuzione propria e una squadra non esaurisce il limite.
 */
export class Outbound extends WorkerEntrypoint {
  fetch(req) { return fetch(req); }
}

/** Richieste web degli agenti. Da Cloudflare la rete privata non è raggiungibile. */
const webRequest = (fetch) => async (target, { method = 'GET', headers = {}, body, signal, maxBytes = 2_000_000 } = {}) => {
  const url = new URL(target);
  if (!/^https?:$/.test(url.protocol)) throw new Error('Sono ammessi solo indirizzi http e https.');
  const { 'content-length': _, ...rest } = headers;
  const timeout = AbortSignal.timeout(25_000);
  const res = await fetch(url, {
    method, body, headers: { 'user-agent': 'Mozilla/5.0 (compatible; OpenMuse/0.1)', ...rest },
    // Un invio va esattamente dove è stato approvato.
    redirect: method === 'GET' ? 'follow' : 'manual', signal: signal ? AbortSignal.any([signal, timeout]) : timeout,
  });
  const decoder = new TextDecoder();
  let text = '';
  let size = 0;
  for await (const chunk of res.body ?? []) {
    text += decoder.decode(chunk, { stream: true });
    if ((size += chunk.length) > maxBytes) break;
  }
  return { status: res.status, headers: Object.fromEntries(res.headers), text, url: res.url || url.href };
};

/** Tutta l'app di una persona: un solo oggetto con dati, agenti e lavori in corso. */
export class Home extends DurableObject {
  constructor(ctx, env) {
    super(ctx, env);
    const outbound = (input, init) => ctx.exports.Outbound.fetch(new Request(input, init));
    this.app = createApp({
      store: new Store(new SqlStorage(ctx.storage.sql)), request: webRequest(outbound), password: env.OPENMUSE_PASSWORD,
      llm: new LLM({ baseUrl: env.FREEAI_BASE_URL || 'https://www.freeai.com/api/v1', apiKey: env.FREEAI_API_KEY, fetch: outbound }),
      defaultModel: env.DEFAULT_MODEL || 'auto/coding:free',
    });
  }
  async fetch(req) {
    const res = await this.app.handle(req, req.headers.get('cf-connecting-ip') ?? '');
    await this.stayAwake();
    return res;
  }
  // Senza richieste in arrivo Cloudflare spegne l'oggetto: la sveglia lo tiene acceso finché c'è un lavoro.
  async stayAwake() {
    if (this.app.engine.runs.size) await this.ctx.storage.setAlarm(Date.now() + 20_000);
  }
  alarm() { return this.stayAwake(); }
}

export default {
  fetch(req, env) {
    if (!env.OPENMUSE_PASSWORD || !env.FREEAI_API_KEY) return new Response('Imposta i segreti OPENMUSE_PASSWORD e FREEAI_API_KEY.', { status: 503 });
    const url = new URL(req.url);
    if (url.pathname.startsWith('/api/')) return env.HOME.get(env.HOME.idFromName('home')).fetch(req);
    return page(req, (pathname) => {
      const name = pathname === '/' ? '/index.html' : pathname;
      if (!Object.hasOwn(assets, name)) return null;
      return new Response(Buffer.from(assets[name].data, 'base64'), { headers: { 'content-type': assets[name].type } });
    });
  },
};
