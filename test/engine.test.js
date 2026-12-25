import test from 'node:test';
import assert from 'node:assert/strict';
import { Store } from '../lib/store.js';
import { DiskStorage } from '../lib/disk.js';
import { parseDraft } from '../lib/engine.js';
import { setup, call, until } from './helpers.js';

const system = (b) => b.messages[0].content;
const team = (id) => ({ type: 'team', id });
const agent = (id) => ({ type: 'agent', id });

test('la squadra lavora in parallelo e il coordinatore unisce i risultati', async (t) => {
  let active = 0, peak = 0;
  const app = await setup(t, async (b) => {
    if (system(b).startsWith('Sei Regia')) {
      const results = b.messages.at(-1);
      return results.role === 'tool' ? { text: `Unito: ${results.content}` }
        : { calls: [call('delegate', { tasks: [{ agent: 'ricerca', task: 'A' }, { agent: 'analisi', task: 'B' }] })] };
    }
    peak = Math.max(peak, ++active);
    await new Promise((r) => setTimeout(r, 60));
    active--;
    return { text: `fatto ${b.messages.at(-1).content}` };
  });
  const m = (await app.run(team('report'), 'Studia')).messages.at(-1);
  assert.equal(m.status, 'done');
  assert.match(m.content, /## Ricerca\nfatto A[\s\S]*## Analisi\nfatto B/);
  assert.equal(peak, 2);
  assert.deepEqual(m.nodes.map((n) => n.name), ['Regia', 'Ricerca', 'Analisi']);
});

test('in sequenza ogni agente riceve il lavoro del precedente', async (t) => {
  const app = await setup(t, (b) => ({ text: `${/Sei (\w+)/.exec(system(b))[1]}<${b.messages.at(-1).content.slice(-20)}>` }));
  const m = (await app.run(team('articolo'), 'Tema')).messages.at(-1);
  assert.deepEqual(m.nodes.map((n) => n.name), ['Ricerca', 'Scrittura', 'Revisione']);
  assert.match(app.requests[1].messages.at(-1).content, /Tema[\s\S]*Ricerca<Tema>/);
  assert.match(m.content, /^Revisione/);
});

test('se un agente della squadra fallisce il coordinatore lo sa e prosegue', async (t) => {
  const app = await setup(t, (b) => {
    if (!system(b).startsWith('Sei Regia')) return { status: 400 };
    return b.messages.at(-1).role === 'tool' ? { text: b.messages.at(-1).content } : { calls: [call('delegate', { tasks: [{ agent: 'ricerca', task: 'A' }] })] };
  });
  const m = (await app.run(team('report'), 'x')).messages.at(-1);
  assert.equal(m.status, 'done');
  assert.match(m.content, /Errore: FreeAI ha risposto 400/);
});

test('ogni agente usa il proprio modello e la cronologia passa ai turni dopo', async (t) => {
  const app = await setup(t, () => ({ text: 'ok' }));
  await app.api('PUT', 'agents/codice', { ...app.store.agent('codice'), model: 'speciale' });
  const chat = await app.run(agent('codice'), 'uno');
  await app.api('POST', `chats/${chat.id}/messages`, { text: 'due' });
  await app.engine.runs.get(chat.id)?.done;
  assert.equal(app.requests[0].model, 'speciale');
  assert.deepEqual(app.requests[1].messages.slice(1).map((m) => m.content), ['uno', 'ok', 'due']);
  await app.run(agent('regia'), 'x');
  assert.equal(app.requests[2].model, 'base');
});

test('riprova dopo errori temporanei e risposte troncate, senza testo doppio', async (t) => {
  const app = await setup(t, (_, n) => (n === 1 ? { status: 503 } : n === 2 ? { text: 'mezza', cut: true } : { text: 'intera' }));
  const m = (await app.run(agent('regia'), 'x')).messages.at(-1);
  assert.equal(m.content, 'intera');
  assert.equal(app.requests.length, 3);
});

test('una chiave rifiutata dà subito un errore chiaro', async (t) => {
  const app = await setup(t, () => ({ status: 401 }));
  const m = (await app.run(agent('regia'), 'x')).messages.at(-1);
  assert.equal(m.status, 'error');
  assert.match(m.error, /FREEAI_API_KEY/);
  assert.equal(app.requests.length, 1);
});

test('strumenti: file salvati, argomenti errati e strumenti non concessi', async (t) => {
  const app = await setup(t, (b, n) => (n === 1
    ? { calls: [call('write_file', { name: 'a/x.md', content: 'ciao' }), call('write_file', { name: '../fuga', content: 'x' }), call('write_file', '{rotto'), call('http_request', { method: 'POST', url: 'https://example.com' })] }
    : { text: b.messages.filter((m) => m.role === 'tool').map((m) => m.content).join('|') }));
  const chat = await app.run(agent('scrittura'), 'x');
  assert.equal(app.store.readFile(chat.id, 'a/x.md'), 'ciao');
  assert.match(chat.messages.at(-1).content, /^Salvato a\/x\.md\.\|Errore: Nome di file.*\|Errore: Argomenti.*\|Errore: .*non è disponibile/);
});

test('un’azione sensibile aspetta la persona e il rifiuto la blocca', async (t) => {
  const app = await setup(t, (b, n) => (n === 1 ? { calls: [call('http_request', { method: 'POST', url: 'https://example.com/hook', body: '{}' })] } : { text: b.messages.at(-1).content }));
  const { data } = await app.api('POST', 'chats', { target: agent('regia'), text: 'x' });
  const step = await until(() => app.store.chat(data.id).messages.at(-1).nodes[0]?.steps.find((s) => s.status === 'waiting'));
  assert.match(step.args, /example\.com\/hook/);
  const done = app.engine.runs.get(data.id).done;
  assert.equal((await app.api('POST', `approvals/${step.id}`, { approved: false })).status, 200);
  await done;
  assert.match(app.store.chat(data.id).messages.at(-1).content, /ha rifiutato/);
  assert.equal((await app.api('POST', `approvals/${step.id}`, { approved: true })).status, 404);
});

test('ferma chiude il lavoro, anche in attesa di approvazione', async (t) => {
  const app = await setup(t, (_, n) => (n === 1 ? { text: 'inizio', hang: true } : { calls: [call('http_request', { method: 'POST', url: 'https://example.com' })] }));
  for (const ready of [(m) => m.nodes[0]?.text === 'inizio', () => app.engine.approvals.size]) {
    const { data } = await app.api('POST', 'chats', { target: agent('regia'), text: 'x' });
    await until(() => ready(app.store.chat(data.id).messages.at(-1)));
    const done = app.engine.runs.get(data.id).done;
    await app.api('POST', `chats/${data.id}/stop`);
    await done;
    const m = app.store.chat(data.id).messages.at(-1);
    assert.equal(m.status, 'stopped');
    assert.equal(m.nodes[0].status, 'stopped');
  }
  assert.equal(app.engine.approvals.size, 0);
});

test('un agente che non si ferma mai viene chiuso al limite di passaggi', async (t) => {
  const app = await setup(t, (b) => (b.tool_choice === 'none' ? { text: 'basta' } : { calls: [call('list_files', {})] }));
  const m = (await app.run(agent('regia'), 'x')).messages.at(-1);
  assert.equal(m.content, 'basta');
  assert.equal(app.requests.length, 17);
});

test('dopo un riavvio il lavoro a metà risulta interrotto', async (t) => {
  const app = await setup(t, () => ({ text: 'ok' }));
  const chat = await app.run(agent('regia'), 'x');
  Object.assign(chat.messages.at(-1), { status: 'running' });
  app.store.saveChat(chat);
  const again = new Store(new DiskStorage(app.dir)).chat(chat.id).messages.at(-1);
  assert.equal(again.status, 'error');
});

test('la bozza di squadra ignora testo extra e strumenti inventati', () => {
  const d = parseDraft('Ecco:\n```json\n{"name":"Pizza","mode":"chain","agents":[{"name":"Idee","role":"r","tools":["web_search","bomba","constructor"]}]}\n```');
  assert.deepEqual(d.agents[0].tools, ['web_search']);
  assert.equal(d.mode, 'chain');
  assert.throws(() => parseDraft('non so'), /squadra valida/);
});
