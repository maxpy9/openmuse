import test from 'node:test';
import assert from 'node:assert/strict';
import http from 'node:http';
import { isPrivate, request } from '../lib/net.js';
import { htmlToText } from '../lib/text.js';
import { TOOLS } from '../lib/tools.js';
import { markdown } from '../public/markdown.js';
import { setup } from './helpers.js';

const ok = () => ({ text: 'ok' });

test('password: senza accesso niente API, con cookie sì', async (t) => {
  const app = await setup(t, ok, { password: 'segreta' });
  assert.equal((await app.api('GET', 'state')).status, 401);
  assert.equal((await app.api('POST', 'login', { password: 'no' })).status, 401);
  const login = await app.api('POST', 'login', { password: 'segreta' });
  const cookie = login.headers.get('set-cookie').split(';')[0];
  assert.equal((await app.api('GET', 'state', null, { cookie })).status, 200);
  for (let i = 0; i < 9; i++) await app.api('POST', 'login', { password: 'no' });
  assert.equal((await app.api('POST', 'login', { password: 'no' })).status, 429);
});

test('rifiuta altre origini e host non locali', async (t) => {
  const app = await setup(t, ok);
  assert.equal((await app.api('POST', 'memories', { text: 'x' }, { origin: 'https://evil.example' })).status, 403);
  const status = await new Promise((resolve) => http.get(`${app.base}/api/state`, { headers: { host: 'evil.example' } }, (r) => resolve(r.statusCode)));
  assert.equal(status, 403);
});

test('agenti e squadre: creazione, validazione, eliminazione', async (t) => {
  const app = await setup(t, ok);
  assert.equal((await app.api('POST', 'agents', { name: '' })).status, 400);
  const { data: a } = await app.api('POST', 'agents', { name: 'Nuovo', role: 'r', tools: ['web_fetch', 'x'] });
  assert.deepEqual(a.tools, ['web_fetch']);
  assert.equal((await app.api('POST', 'teams', { name: 'T', leadId: 'regia', memberIds: ['regia'] })).status, 400);
  const { data: team } = await app.api('POST', 'teams', { name: 'T', leadId: 'regia', memberIds: [a.id] });
  assert.equal((await app.api('DELETE', `agents/${a.id}`)).status, 409);
  await app.api('DELETE', `teams/${team.id}`);
  assert.equal((await app.api('DELETE', `agents/${a.id}`)).status, 200);
  const { data: saved } = await app.api('POST', 'draft/save', { name: 'S', mode: 'lead', agents: [{ name: 'Uno', role: 'r', tools: [] }] });
  assert.equal(saved.leadId, 'regia');
  assert.ok(app.store.agent(saved.memberIds[0]));
});

test('i file delle chat sono isolati e non escono dalla cartella', async (t) => {
  const app = await setup(t, ok);
  const chat = await app.run({ type: 'agent', id: 'regia' }, 'x');
  app.store.writeFile(chat.id, 'index.html', '<script>1</script>');
  const res = await fetch(`${app.base}/api/chats/${chat.id}/files/index.html`);
  assert.match(res.headers.get('content-security-policy'), /^sandbox allow-scripts;/);
  assert.equal((await fetch(`${app.base}/api/chats/${chat.id}/files/..%2F..%2Fdb.json`)).status, 400);
  assert.equal((await app.api('DELETE', `chats/${chat.id}`)).status, 200);
  assert.equal((await app.api('GET', `chats/${chat.id}/events`)).status, 404);
});

test('gli eventi iniziano con lo stato completo', async (t) => {
  const app = await setup(t, ok);
  const chat = await app.run({ type: 'agent', id: 'regia' }, 'ciao');
  const res = await fetch(`${app.base}/api/chats/${chat.id}/events`);
  const reader = res.body.getReader();
  const first = JSON.parse(new TextDecoder().decode((await reader.read()).value).slice(6));
  await reader.cancel();
  assert.equal(first.type, 'snapshot');
  assert.equal(first.chat.messages[1].content, 'ok');
});

test('la rete privata è bloccata, anche tramite DNS', async () => {
  for (const ip of ['127.0.0.1', '10.1.1.1', '169.254.169.254', '192.168.1.1', '::1', 'fd00::1', '::ffff:127.0.0.1', '::ffff:10.0.0.1']) assert.ok(isPrivate(ip), ip);
  for (const ip of ['1.1.1.1', '2606:4700::1111']) assert.ok(!isPrivate(ip), ip);
  for (const url of ['http://127.0.0.1/', 'http://localhost/', 'http://[::1]/', 'http://2130706433/', 'file:///etc/passwd']) await assert.rejects(request(url), /non consentito|solo indirizzi/, url);
});

test('markdown: niente HTML o link pericolosi', () => {
  const html = markdown('<img src=x onerror=alert(1)> [a](javascript:alert(1)) `<b>` [ok](https://e.com/?a=1&b=2"x)');
  assert.doesNotMatch(html, /<img|<b>|href="javascript/);
  assert.doesNotMatch(markdown('https://e.com/"onmouseover="x'), /" ?onmouseover="/);
  assert.match(markdown('## T\n- a\n  - b\n\n|x|y|\n|-|-|\n|1|2|'), /<h3>T<\/h3><ul><li>a<ul><li>b<\/li><\/ul><\/li><\/ul>.*<td>2<\/td>/);
  assert.match(markdown('[**A**](https://a.it) e `c*d*e`'), /<a [^>]*><strong>A<\/strong><\/a> e <code>c\*d\*e<\/code>/);
  assert.match(markdown('```js\na < b\n```'), /<code>a &lt; b<\/code>/);
  assert.ok(markdown('```\nnon chiuso') && markdown('#') && markdown('# ') && markdown('>'));
});

test('lettura delle pagine e dei risultati di ricerca', () => {
  assert.equal(htmlToText('<title>T &amp; U</title><script>x</script><p>Perch&#233;</p><p>due</p>'), 'T & U\n\nPerché\ndue');
});

test('la ricerca passa all’inglese e dichiara che la fonte è solo Wikipedia', async () => {
  const fake = async (url) => ({ status: 200, text: JSON.stringify({ query: { search: url.includes('//en.') ? [{ title: 'Coffee cup', snippet: '<b>Hot</b> &amp; good' }] : [] } }) });
  const out = await TOOLS.web_search.run({ query: 'x' }, { request: fake });
  assert.match(out, /Wikipedia \(la ricerca su tutto il web non è configurata/);
  assert.match(out, /https:\/\/en\.wikipedia\.org\/wiki\/Coffee_cup\nHot & good/);
});
