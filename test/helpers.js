import http from 'node:http';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { Store } from '../lib/store.js';
import { LLM } from '../lib/llm.js';
import { DiskStorage } from '../lib/disk.js';
import { createApp } from '../lib/app.js';
import { request } from '../lib/net.js';
import { listener } from '../server.js';

export const call = (name, args) => ({ name, arguments: typeof args === 'string' ? args : JSON.stringify(args) });
const listen = (server) => new Promise((r) => server.listen(0, '127.0.0.1', () => r(server.address().port)));

/** Avvia OpenMuse contro un finto FreeAI. `reply(body)` restituisce { text, calls, status, hang, cut }. */
export async function setup(t, reply, { password, dir = fs.mkdtempSync(path.join(os.tmpdir(), 'openmuse-')) } = {}) {
  const requests = [];
  const fake = http.createServer(async (req, res) => {
    let raw = '';
    for await (const c of req) raw += c;
    const body = JSON.parse(raw);
    requests.push(body);
    const r = await reply(body, requests.length);
    if (r.status) { res.writeHead(r.status); return res.end(JSON.stringify({ error: { message: 'guasto' } })); }
    res.writeHead(200, { 'content-type': 'text/event-stream' });
    const send = (delta, finish_reason = null) => res.write(`data: ${JSON.stringify({ model: 'finto', choices: [{ index: 0, delta, finish_reason }] })}\n\n`);
    for (const piece of (r.text ?? '').match(/[\s\S]{1,7}/g) ?? []) send({ content: piece });
    if (r.hang) return;
    if (r.cut) return res.end();
    (r.calls ?? []).forEach((c, index) => {
      send({ tool_calls: [{ index, id: `c${index}`, function: { name: c.name, arguments: c.arguments.slice(0, 5) } }] });
      send({ tool_calls: [{ index, function: { arguments: c.arguments.slice(5) } }] });
    });
    send({}, r.calls ? 'tool_calls' : 'stop');
    res.end('data: [DONE]\n\n');
  });
  const llm = new LLM({ baseUrl: `http://127.0.0.1:${await listen(fake)}`, apiKey: 'x', retryMs: 1 });
  const store = new Store(new DiskStorage(dir));
  const app = createApp({ store, llm, defaultModel: 'base', request, password });
  const { engine } = app;
  const server = listener(app);
  const base = `http://127.0.0.1:${await listen(server)}`;
  t.after(() => { for (const s of [server, fake]) { s.closeAllConnections(); s.close(); } fs.rmSync(dir, { recursive: true, force: true }); });
  const api = async (method, url, body, headers = {}) => {
    const res = await fetch(`${base}/api/${url}`, { method, headers: { 'content-type': 'application/json', ...headers }, body: method === 'GET' || method === 'DELETE' ? undefined : JSON.stringify(body ?? {}) });
    return { status: res.status, data: await res.json(), headers: res.headers };
  };
  const run = async (target, text) => {
    const { data } = await api('POST', 'chats', { target, text });
    await engine.runs.get(data.id)?.done;
    return store.chat(data.id);
  };
  return { api, base, dir, engine, store, requests, run };
}
export async function until(fn) {
  for (let i = 0; i < 300; i++) { const v = fn(); if (v) return v; await new Promise((r) => setTimeout(r, 10)); }
  throw new Error('Condizione mai raggiunta');
}
