import { esc, markdown } from './markdown.js';

const $ = (sel, root = document) => root.querySelector(sel);
const app = $('#app');
const dialog = $('#dialog');
const S = { view: 'new', state: null, models: null, target: null, chat: null, files: [], open: new Set(), draft: '' };
let source;

class ApiError extends Error { constructor(m, status) { super(m); this.status = status; } }
async function api(method, path, body) {
  const res = await fetch(`/api/${path}`, { method, ...(body ? { headers: { 'content-type': 'application/json' }, body: JSON.stringify(body) } : method === 'POST' ? { headers: { 'content-type': 'application/json' }, body: '{}' } : {}) })
    .catch(() => { throw new ApiError('Il server non risponde. Controlla che OpenMuse sia acceso.', 0); });
  const data = await res.json().catch(() => ({}));
  if (!res.ok) {
    if (res.status === 401 && path !== 'login') { source?.close(); login(); }
    throw new ApiError(data.error || `Errore ${res.status}`, res.status);
  }
  return data;
}
let toastTimer;
function toast(text) {
  const el = $('#toast');
  // Un dialog modale copre tutto il resto: il messaggio va mostrato al suo interno.
  (dialog.open ? dialog : document.body).append(el);
  el.textContent = text;
  el.classList.add('on');
  clearTimeout(toastTimer);
  toastTimer = setTimeout(() => el.classList.remove('on'), 4500);
}
const attempt = (fn) => async (...args) => { try { return await fn(...args); } catch (err) { if (err.status !== 401) toast(err.message); } };
const refresh = async () => { S.state = await api('GET', 'state'); };
const agentOf = (id) => S.state.agents.find((a) => a.id === id);
const targetName = (t) => (t.type === 'team' ? S.state.teams : S.state.agents).find((x) => x.id === t.id)?.name ?? 'Eliminato';
const crewOf = (team) => [team.leadId, ...team.memberIds].map(agentOf).filter(Boolean);
const voices = (agents) => `<span class="voices" aria-hidden="true">${agents.map((a) => `<i class="${a.color}"></i>`).join('')}</span>`;

/* ---------- Struttura ---------- */
function login() {
  app.innerHTML = `<main class="login"><div class="brand"><img src="/icon.svg" alt="">OpenMuse</div>
    <form><label class="field"><span>Password</span><input type="password" name="password" autocomplete="current-password" required></label><button class="btn primary">Entra</button></form></main>`;
  $('form').onsubmit = async (e) => {
    e.preventDefault();
    try { await api('POST', 'login', { password: e.target.password.value }); await boot(); } catch (err) { toast(err.message); }
  };
}
function layout() {
  app.innerHTML = `<div class="shell">
    <button class="scrim" data-act="menu" aria-label="Chiudi menu"></button>
    <aside class="side"></aside>
    <main class="main"><div class="top"><button class="icon" data-act="menu" aria-label="Apri menu">☰</button><strong></strong><button class="icon" data-act="go" data-view="new" aria-label="Nuova conversazione">＋</button></div>
    <div class="scroll"><div class="wrap"></div></div><div class="composer"></div></main></div>`;
}
function renderSide() {
  const nav = [['new', 'Nuova conversazione'], ['teams', 'Squadre'], ['agents', 'Agenti'], ['memory', 'Memoria']];
  $('.side').innerHTML = `<div class="brand"><img src="/icon.svg" alt="">OpenMuse</div>
    <nav class="nav">${nav.map(([v, l]) => `<button data-act="go" data-view="${v}" ${S.view === v ? 'aria-current="page"' : ''}>${l}</button>`).join('')}</nav>
    <div class="chats">${S.state.chats.length ? '<h2>Conversazioni</h2>' : ''}${S.state.chats.map((c) => `<div class="chat-row ${S.view === 'chat' && S.chat?.id === c.id ? 'on' : ''}">
      <button class="chat-link" data-act="chat" data-id="${c.id}">${c.running ? '<span class="live" title="In corso"></span>' : ''}${esc(c.title)}</button>
      <button class="icon" data-act="del-chat" data-id="${c.id}" aria-label="Elimina ${esc(c.title)}">×</button></div>`).join('')}</div>`;
}
function render() {
  if (!S.state) return;
  if (!$('.shell')) layout();
  renderSide();
  $('.top strong').textContent = { new: 'OpenMuse', teams: 'Squadre', agents: 'Agenti', memory: 'Memoria' }[S.view] ?? S.chat?.title ?? '';
  const wrap = $('.wrap');
  wrap.className = `wrap ${S.view === 'new' ? 'start' : ''}`;
  if (S.view === 'chat') renderChat(true); else { wrap.innerHTML = VIEWS[S.view](); $('.scroll').scrollTop = 0; }
  renderComposer();
}
function go(view) {
  if (view !== 'chat') { source?.close(); S.chat = null; history.replaceState(null, '', '#'); }
  S.view = view;
  $('.shell')?.classList.remove('open');
  render();
}

const pickCard = (type, x, sub, agents) => `<button data-act="pick" data-type="${type}" data-id="${x.id}" aria-pressed="${S.target?.type === type && S.target.id === x.id}">${voices(agents)}<span class="label">${esc(x.name)}</span><small>${esc(sub)}</small></button>`;
const VIEWS = {
  new: () => `<h1>Chi ci lavora?</h1>
    <h2 class="label">Squadre</h2><div class="pick">${S.state.teams.map((t) => pickCard('team', t, t.description, crewOf(t))).join('')}
      <button data-act="draft"><span class="label">Crea una squadra</span><small>Descrivi il lavoro, gli agenti li propone OpenMuse</small></button></div>
    <h2 class="label">Un solo agente</h2><div class="pick">${S.state.agents.map((a) => pickCard('agent', a, a.role, [a])).join('')}</div>`,
  teams: () => `<div class="head"><div><h1>Squadre</h1><p>Un coordinatore divide il lavoro tra gli agenti, oppure ognuno riprende da dove ha finito il precedente.</p></div>
      <div class="row"><button class="btn" data-act="edit-team">Componi a mano</button><button class="btn primary" data-act="draft">Crea da un obiettivo</button></div></div>
    <div class="list">${S.state.teams.map((t) => `<article class="item"><div>${voices(crewOf(t))}<h2>${esc(t.name)}</h2><p>${esc(t.description)}</p><p>${t.mode === 'chain' ? 'In sequenza' : `Coordina ${esc(agentOf(t.leadId)?.name)}`}: ${t.memberIds.map((m) => esc(agentOf(m)?.name)).join(', ')}</p></div>
      <div class="row"><button class="btn" data-act="use" data-type="team" data-id="${t.id}">Usa</button><button class="btn" data-act="edit-team" data-id="${t.id}">Modifica</button></div></article>`).join('')}</div>`,
  agents: () => `<div class="head"><div><h1>Agenti</h1><p>Ogni agente ha un ruolo, le sue istruzioni, gli strumenti che può usare e un modello.</p></div><button class="btn primary" data-act="edit-agent">Nuovo agente</button></div>
    <div class="list">${S.state.agents.map((a) => `<article class="item ${a.color}"><div><h2 class="c">${esc(a.name)}</h2><p>${esc(a.role)}</p><p>${esc(a.model || S.state.defaultModel)}</p></div>
      <div class="row"><button class="btn" data-act="use" data-type="agent" data-id="${a.id}">Usa</button><button class="btn" data-act="edit-agent" data-id="${a.id}">Modifica</button></div></article>`).join('')}</div>`,
  memory: () => `<div class="head"><div><h1>Memoria</h1><p>Questi ricordi arrivano a tutti gli agenti, in ogni conversazione.</p></div></div>
    <form data-form="memory"><label class="field"><span>Aggiungi un ricordo</span><input name="text" maxlength="500" placeholder="Preferisco risposte brevi" required></label><button class="btn primary">Ricorda</button></form>
    <div class="list" style="margin-top:24px">${S.state.memories.map((m) => `<article class="item"><div>${esc(m.text)}<p>Aggiunto da ${esc(m.source)}</p></div><button class="icon" data-act="del-memory" data-id="${m.id}" aria-label="Elimina ricordo">×</button></article>`).join('') || '<p class="muted">Nessun ricordo per ora.</p>'}</div>`,
};

/* ---------- Conversazione ---------- */
const running = () => S.chat?.messages.at(-1)?.status === 'running';
const clock = (ms) => { const s = Math.max(0, Math.round(ms / 1000)); return s < 60 ? `${s} s` : `${Math.floor(s / 60)}:${String(s % 60).padStart(2, '0')}`; };
const STATUS = { waiting: 'da approvare', error: 'errore', denied: 'rifiutata', stopped: 'fermata', running: 'in corso' };

function laneTimes(m) {
  const end = m.endedAt ?? Date.now();
  const span = Math.max(end - m.startedAt, 1000);
  return m.nodes.map((n) => ({ left: ((n.startedAt - m.startedAt) / span) * 100, width: (((n.endedAt ?? end) - n.startedAt) / span) * 100, time: clock((n.endedAt ?? end) - n.startedAt) }));
}
function score(m) {
  if (!m.nodes.length) return '';
  const times = laneTimes(m);
  const tokens = m.nodes.reduce((t, n) => t + n.tokens, 0);
  const label = { running: 'Al lavoro', done: 'Completato', stopped: 'Fermato', error: 'Non completato' }[m.status];
  return `<section class="score" aria-label="Lavoro degli agenti"><header><span>${label}</span><span>${tokens ? `${tokens.toLocaleString('it')} token` : ''}</span></header>
    ${m.nodes.map((n, i) => `<div class="lane ${n.color}"><button data-act="lane" data-id="${n.id}" aria-expanded="${S.open.has(n.id)}">
      <span class="who">${esc(n.name)}</span><span class="track"><span class="bar ${n.status}" style="left:${times[i].left}%;width:${times[i].width}%"></span></span><span class="time">${times[i].time}</span></button>
      ${S.open.has(n.id) ? detail(n, n.text === m.content || (m.status === 'running' && !i)) : ''}</div>`).join('')}</section>`;
}
// `shown`: il testo è già visibile sotto, come risposta della conversazione.
function detail(n, shown) {
  return `<div class="detail">${n.task ? `<div class="task">${esc(n.task)}</div>` : ''}
    ${n.steps.length ? `<div>${n.steps.map((s) => `<details class="step"><summary>${esc(s.label)} ${s.args ? `<span class="tag">${esc(s.args.slice(0, 140))}</span>` : ''} ${STATUS[s.status] ? `<span class="tag ${s.status === 'error' ? 'bad' : ''}">(${STATUS[s.status]})</span>` : ''}</summary>${s.result ? `<pre>${esc(s.result)}</pre>` : ''}</details>`).join('')}</div>` : ''}
    ${n.error ? `<p class="bad">${esc(n.error)}</p>` : ''}
    ${shown ? '' : `<div class="md" data-node="${n.id}">${markdown(n.text)}</div>`}${n.model ? `<p class="tag">Modello: ${esc(n.model)}</p>` : ''}</div>`;
}
const approvals = (m) => m.nodes.flatMap((n) => n.steps.filter((s) => s.status === 'waiting').map((s) => `<section class="approval"><h3>${esc(n.name)} chiede il permesso: ${esc(s.label.toLowerCase())}</h3><pre>${esc(s.args)}</pre>
  <div class="row"><button class="btn primary" data-act="approve" data-id="${s.id}">Approva</button><button class="btn" data-act="deny" data-id="${s.id}">Rifiuta</button></div></section>`)).join('');
function answer(m) {
  // Mentre lavora si mostra ciò che scrive il primo agente, cioè chi coordina o risponde.
  const live = m.status === 'running' ? m.nodes[0]?.text ?? '' : m.content;
  return `${score(m)}${approvals(m)}<div class="md" data-answer="${m.id}">${markdown(live)}</div>${m.error ? `<p class="bad">${esc(m.error)}</p>` : ''}${m.status === 'stopped' ? '<p class="muted">Hai fermato il lavoro.</p>' : ''}`;
}
function renderChat(full) {
  const scroll = $('.scroll');
  const stick = full || scroll.scrollHeight - scroll.scrollTop - scroll.clientHeight < 90;
  const list = S.chat.messages;
  if (full) {
    $('.wrap').innerHTML = `${list.map((m) => `<div class="msg ${m.role === 'user' ? 'me' : ''}" data-msg="${m.id}">${m.role === 'user' ? esc(m.content) : answer(m)}</div>`).join('')}<div data-files></div>`;
  } else {
    const m = list.at(-1);
    const el = $(`[data-msg="${m.id}"]`);
    const openSteps = [...el.querySelectorAll('details')].map((d) => d.open);
    const focus = document.activeElement?.closest?.(`[data-msg="${m.id}"] [data-act]`)?.dataset;
    el.innerHTML = answer(m);
    el.querySelectorAll('details').forEach((d, i) => { d.open = openSteps[i] ?? false; });
    if (focus) $(`[data-act="${focus.act}"][data-id="${focus.id}"]`, el)?.focus({ preventScroll: true });
  }
  $('[data-files]').innerHTML = S.files.length ? `<section class="files"><h2 class="label">File</h2><div class="row">${S.files.map((f) => `<button class="btn" data-act="file" data-name="${esc(f.name)}">${esc(f.name)}</button>`).join('')}</div></section>` : '';
  if (stick) scroll.scrollTop = scroll.scrollHeight;
}
let deltaFrame;
const dirty = new Set();
function onDelta(e) {
  const m = S.chat.messages.at(-1);
  const node = m?.id === e.messageId && m.nodes.find((n) => n.id === e.nodeId);
  if (!node) return;
  node.text += e.text;
  dirty.add(node.id);
  deltaFrame ??= setTimeout(() => {
    deltaFrame = null;
    if (S.view !== 'chat' || !S.chat) return dirty.clear();
    const msg = S.chat.messages.at(-1);
    const scroll = $('.scroll');
    const stick = scroll.scrollHeight - scroll.scrollTop - scroll.clientHeight < 90;
    for (const id of dirty) {
      const n = msg.nodes?.find((x) => x.id === id);
      if (!n) continue;
      const html = markdown(n.text);
      const box = $(`[data-node="${id}"]`);
      if (box) box.innerHTML = html;
      if (msg.nodes[0].id === id && msg.status === 'running') $(`[data-answer="${msg.id}"]`).innerHTML = html;
    }
    dirty.clear();
    if (stick) scroll.scrollTop = scroll.scrollHeight;
  }, 80);
}
setInterval(() => {
  if (S.view !== 'chat' || !running()) return;
  const m = S.chat.messages.at(-1);
  const lanes = document.querySelectorAll(`[data-msg="${m.id}"] .lane`);
  laneTimes(m).forEach((t, i) => {
    if (!lanes[i]) return;
    Object.assign($('.bar', lanes[i]).style, { left: `${t.left}%`, width: `${t.width}%` });
    $('.time', lanes[i]).textContent = t.time;
  });
}, 1000);

// Le altre conversazioni avanzano in background: aggiorna i loro indicatori.
setInterval(() => {
  if (document.hidden || !S.state?.chats.some((c) => c.running) || !$('.side') || $('.side').contains(document.activeElement)) return;
  refresh().then(renderSide).catch(() => {});
}, 8000);

function openChat(id) {
  source?.close();
  S.open.clear();
  S.chat = null;
  source = new EventSource(`/api/chats/${encodeURIComponent(id)}/events`);
  const mine = source;
  let first = true;
  mine.onmessage = ({ data }) => {
    if (mine !== source) return;
    const e = JSON.parse(data);
    if (e.type === 'delta') return onDelta(e);
    if (e.type === 'snapshot' || e.type === 'chat') {
      S.chat = e.chat;
      if (e.files) S.files = e.files;
      if (first) { first = false; history.replaceState(null, '', `#${id}`); return go('chat'); }
      return render();
    }
    if (e.type === 'message') {
      const i = S.chat.messages.findIndex((m) => m.id === e.message.id);
      if (i < 0) return;
      S.chat.messages[i] = e.message;
      S.files = e.files;
      return renderChat(false);
    }
    if (e.type === 'idle') attempt(async () => { await refresh(); renderSide(); renderComposer(); })();
  };
  // Il browser si ricollega da solo se la rete cade; chiude solo se il server rifiuta.
  mine.onerror = () => { if (mine === source && mine.readyState === EventSource.CLOSED && first) { toast('Conversazione non trovata.'); go('new'); } };
}
// iOS può chiudere la connessione quando l'app va in secondo piano.
document.addEventListener('visibilitychange', () => {
  if (!document.hidden && S.view === 'chat' && S.chat && source?.readyState === EventSource.CLOSED) openChat(S.chat.id);
});
function renderComposer() {
  const box = $('.composer');
  box.hidden = !['new', 'chat'].includes(S.view);
  if (box.hidden) return;
  const busy = S.view === 'chat' && running();
  const who = S.view === 'chat' ? targetName(S.chat.target) : targetName(S.target);
  S.draft = $('textarea', box)?.value ?? S.draft;
  const focused = document.activeElement === $('textarea', box);
  box.innerHTML = `<form class="box" data-form="send"><textarea name="text" rows="1" maxlength="50000" aria-label="Messaggio per ${esc(who)}" placeholder="Scrivi a ${esc(who)}"></textarea>
    ${busy ? '<button type="button" class="btn" data-act="stop">Ferma</button>' : '<button class="btn primary">Invia</button>'}</form>`;
  const area = $('textarea', box);
  area.value = S.draft;
  grow(area);
  if (focused) area.focus();
}
const grow = (t) => { t.style.height = 'auto'; t.style.height = `${Math.min(t.scrollHeight, 200)}px`; };

/* ---------- Finestre ---------- */
function show(html, wide = false) {
  document.body.append($('#toast'));
  dialog.className = wide ? 'wide' : '';
  dialog.innerHTML = html;
  if (!dialog.open) dialog.showModal();
  dialog.scrollTop = 0;
}
dialog.addEventListener('close', () => { document.body.append($('#toast')); dialog.innerHTML = ''; });
const field = (label, input, hint = '') => `<label class="field"><span>${label}</span>${input}${hint ? `<small>${hint}</small>` : ''}</label>`;
const actions = (save, del = '') => `<div class="actions">${del}<button type="button" class="btn" data-act="close">Annulla</button><button class="btn primary">${save}</button></div>`;
const toolChecks = (on) => `<fieldset class="field"><legend>Strumenti</legend><div class="checks">${S.state.tools.map((t) => `<label><input type="checkbox" name="tools" value="${t.id}" ${on.includes(t.id) ? 'checked' : ''}>${esc(t.label)}${t.approval ? ' (con approvazione)' : ''}</label>`).join('')}</div></fieldset>`;

async function editAgent(id) {
  const a = agentOf(id) ?? { name: '', role: '', instructions: '', tools: ['web_search', 'web_fetch', 'list_files', 'read_file', 'write_file'], model: '' };
  S.models ??= await api('GET', 'models').catch((err) => { toast(err.message); return null; });
  const models = S.models ?? [];
  const known = !a.model || models.some((m) => m.id === a.model);
  show(`<h2>${id ? 'Modifica agente' : 'Nuovo agente'}</h2><form data-form="agent" data-id="${id ?? ''}">
    ${field('Nome', `<input name="name" maxlength="40" required value="${esc(a.name)}">`)}
    ${field('Ruolo', `<input name="role" maxlength="120" required value="${esc(a.role)}" placeholder="Confronta preventivi">`, 'Chi coordina lo usa per scegliere a chi affidare il lavoro.')}
    ${field('Istruzioni', `<textarea name="instructions" rows="6" maxlength="8000">${esc(a.instructions)}</textarea>`)}
    ${field('Modello', `<select name="model"><option value="">Predefinito (${esc(S.state.defaultModel)})</option>${known ? '' : `<option selected>${esc(a.model)}</option>`}${models.map((m) => `<option value="${esc(m.id)}" ${m.id === a.model ? 'selected' : ''}>${esc(m.name)}${m.free ? ' (gratis)' : ''}</option>`).join('')}</select>`)}
    ${toolChecks(a.tools)}${actions('Salva agente', id ? `<button type="button" class="btn danger" data-act="del-agent" data-id="${id}">Elimina</button>` : '')}</form>`);
}
let order = [];
function editTeam(id) {
  const t = S.state.teams.find((x) => x.id === id) ?? { name: '', description: '', instructions: '', mode: 'lead', leadId: agentOf('regia')?.id ?? S.state.agents[0]?.id, memberIds: [] };
  order = [...t.memberIds];
  show(`<h2>${id ? 'Modifica squadra' : 'Nuova squadra'}</h2><form data-form="team" data-id="${id ?? ''}">
    ${field('Nome', `<input name="name" maxlength="60" required value="${esc(t.name)}">`)}
    ${field('A cosa serve', `<input name="description" maxlength="200" value="${esc(t.description)}">`)}
    <fieldset class="field"><legend>Come lavora</legend><div class="checks"><label><input type="radio" name="mode" value="lead" ${t.mode === 'lead' ? 'checked' : ''}>Con un coordinatore</label><label><input type="radio" name="mode" value="chain" ${t.mode === 'chain' ? 'checked' : ''}>In sequenza</label></div></fieldset>
    <div data-lead>${field('Coordina', `<select name="leadId">${S.state.agents.map((a) => `<option value="${a.id}" ${a.id === t.leadId ? 'selected' : ''}>${esc(a.name)}</option>`).join('')}</select>`)}</div>
    <fieldset class="field"><legend>Agenti</legend><ol class="order"></ol><div class="checks" data-members></div></fieldset>
    ${field('Istruzioni per la squadra', `<textarea name="instructions" rows="4" maxlength="4000">${esc(t.instructions)}</textarea>`)}
    ${actions('Salva squadra', id ? `<button type="button" class="btn danger" data-act="del-team" data-id="${id}">Elimina</button>` : '')}</form>`);
  syncTeam();
}
function syncTeam() {
  const form = $('form', dialog);
  const chain = form.mode.value === 'chain';
  $('[data-lead]', form).hidden = chain;
  if (!chain) order = order.filter((m) => m !== form.leadId.value);
  $('[data-members]', form).innerHTML = S.state.agents.filter((a) => chain || a.id !== form.leadId.value)
    .map((a) => `<label><input type="checkbox" data-member="${a.id}" ${order.includes(a.id) ? 'checked' : ''}>${esc(a.name)}</label>`).join('');
  $('.order', form).innerHTML = chain ? order.map((m, i) => { const a = agentOf(m); return `<li class="${a.color}"><span>${i + 1}. ${esc(a.name)}</span><button type="button" class="icon" data-act="move" data-i="${i}" data-d="-1" ${i ? '' : 'disabled'} aria-label="Sposta su ${esc(a.name)}">↑</button><button type="button" class="icon" data-act="move" data-i="${i}" data-d="1" ${i < order.length - 1 ? '' : 'disabled'} aria-label="Sposta giù ${esc(a.name)}">↓</button></li>`; }).join('') : '';
}
let proposal;
function draftForm(goal = '') {
  show(`<h2>Crea una squadra</h2><form data-form="draft">${field('Che lavoro deve fare?', `<textarea name="goal" rows="5" maxlength="4000" required placeholder="Ogni settimana preparo i post per una pizzeria: idee, testi e controllo finale">${esc(goal)}</textarea>`, 'Vedrai la proposta prima di salvarla.')}${actions('Proponi la squadra')}</form>`);
}
function showProposal(goal) {
  const label = (id) => S.state.tools.find((t) => t.id === id)?.label;
  show(`<h2>${esc(proposal.name)}</h2><p class="muted">${esc(proposal.description)}</p><p style="margin:12px 0">${proposal.mode === 'chain' ? 'Gli agenti lavorano in sequenza.' : 'Un coordinatore assegna gli incarichi.'}</p>
    <div class="list">${proposal.agents.map((a) => `<details class="item" style="display:block"><summary><strong>${esc(a.name)}</strong> <span class="muted">${esc(a.role)}</span></summary><p style="margin-top:8px">${esc(a.instructions)}</p><p style="margin-top:8px">Strumenti: ${a.tools.map((t) => esc(label(t))).join(', ') || 'nessuno'}</p></details>`).join('')}</div>
    <div class="actions"><button class="btn" data-act="redraft" data-goal="${esc(goal)}">Cambia richiesta</button><button class="btn primary" data-act="save-draft">Crea squadra</button></div>`);
}
async function showFile(name) {
  const path = `/api/chats/${S.chat.id}/files/${name.split('/').map(encodeURIComponent).join('/')}`;
  const html = /\.html?$/i.test(name);
  let content = html ? `<iframe sandbox="allow-scripts" src="${path}" title="${esc(name)}"></iframe>` : '';
  if (!html) {
    const res = await fetch(path);
    if (!res.ok) throw new Error('Il file non si può aprire.');
    const text = await res.text();
    content = /\.md$/i.test(name) ? `<div class="md">${markdown(text)}</div>` : `<div class="code">${esc(text)}</div>`;
  }
  show(`<h2>${esc(name)}</h2>${content}<div class="actions"><button class="btn" data-act="close">Chiudi</button><a class="btn primary" style="text-decoration:none" href="${path}?download" download>Scarica</a></div>`, true);
}

/* ---------- Eventi ---------- */
const reload = async () => { await refresh(); if (!S.target || !(S.target.type === 'team' ? S.state.teams : S.state.agents).some((x) => x.id === S.target.id)) defaultTarget(); render(); };
const defaultTarget = () => { S.target = S.state.agents[0] ? { type: 'agent', id: S.state.agents[0].id } : { type: 'team', id: '' }; };
const ACT = {
  menu: () => $('.shell').classList.toggle('open'),
  go: (d) => go(d.view),
  chat: (d) => openChat(d.id),
  pick: (d) => { S.target = { type: d.type, id: d.id }; document.querySelectorAll('.pick [data-id]').forEach((b) => b.setAttribute('aria-pressed', b.dataset.type === d.type && b.dataset.id === d.id)); renderComposer(); },
  use: (d) => { S.target = { type: d.type, id: d.id }; go('new'); $('textarea').focus(); },
  lane: (d) => { if (!S.open.delete(d.id)) S.open.add(d.id); const m = S.chat.messages.find((x) => x.nodes?.some((n) => n.id === d.id)); const top = $('.scroll').scrollTop; $(`[data-msg="${m.id}"]`).innerHTML = answer(m); $('.scroll').scrollTop = top; $(`[data-act="lane"][data-id="${d.id}"]`).focus({ preventScroll: true }); },
  approve: (d) => api('POST', `approvals/${d.id}`, { approved: true }),
  deny: (d) => api('POST', `approvals/${d.id}`, { approved: false }),
  stop: () => api('POST', `chats/${S.chat.id}/stop`),
  file: (d) => showFile(d.name),
  close: () => dialog.close(),
  draft: () => draftForm(),
  redraft: (d) => draftForm(d.goal),
  'save-draft': async () => { const t = await api('POST', 'draft/save', proposal); dialog.close(); await refresh(); S.target = { type: 'team', id: t.id }; go('new'); toast(`Squadra "${t.name}" pronta.`); },
  'edit-agent': (d) => editAgent(d.id),
  'edit-team': (d) => editTeam(d.id),
  move: (d) => { const i = +d.i, j = i + +d.d; [order[i], order[j]] = [order[j], order[i]]; syncTeam(); $(`[data-act="move"][data-i="${j}"][data-d="${d.d}"]`)?.focus(); },
  'del-agent': async (d) => { if (confirm('Eliminare questo agente?')) { await api('DELETE', `agents/${d.id}`); dialog.close(); await reload(); } },
  'del-team': async (d) => { if (confirm('Eliminare questa squadra? Gli agenti restano.')) { await api('DELETE', `teams/${d.id}`); dialog.close(); await reload(); } },
  'del-memory': async (d) => { await api('DELETE', `memories/${d.id}`); await reload(); },
  'del-chat': async (d) => {
    if (!confirm('Eliminare questa conversazione e i suoi file?')) return;
    const current = S.chat?.id === d.id;
    if (current) source?.close();
    await api('DELETE', `chats/${d.id}`);
    await refresh();
    if (current) go('new'); else renderSide();
  },
};
const FORM = {
  async send(f) {
    const text = f.text.value.trim();
    if (!text || (S.view === 'chat' && running())) return;
    if (S.view === 'chat') { await api('POST', `chats/${S.chat.id}/messages`, { text }); S.draft = f.text.value = ''; $('.composer textarea').value = ''; } else {
      const chat = await api('POST', 'chats', { target: S.target, text });
      S.draft = f.text.value = '';
      openChat(chat.id);
    }
    await refresh();
    renderSide();
  },
  async memory(f) { await api('POST', 'memories', { text: f.text.value }); await reload(); },
  async agent(f) {
    const d = new FormData(f);
    const old = agentOf(f.dataset.id);
    await api(old ? 'PUT' : 'POST', `agents${old ? `/${old.id}` : ''}`, { ...Object.fromEntries(d), tools: d.getAll('tools'), color: old?.color });
    dialog.close();
    await reload();
  },
  async team(f) {
    const id = f.dataset.id;
    const d = Object.fromEntries(new FormData(f));
    await api(id ? 'PUT' : 'POST', `teams${id ? `/${id}` : ''}`, { ...d, memberIds: order });
    dialog.close();
    await reload();
  },
  async draft(f) {
    const goal = f.goal.value;
    f.querySelector('.primary').textContent = 'Sto componendo la squadra…';
    try { proposal = await api('POST', 'draft', { goal }); } finally { if (f.isConnected) f.querySelector('.primary').textContent = 'Proponi la squadra'; }
    if (f.isConnected) showProposal(goal);
  },
};
document.addEventListener('click', (e) => {
  const el = e.target.closest('[data-act]');
  if (el) attempt(ACT[el.dataset.act])(el.dataset);
  else if (e.target === dialog && !$('form', dialog)) dialog.close();
});
document.addEventListener('submit', (e) => {
  const f = e.target;
  if (!f.dataset.form) return;
  e.preventDefault();
  const button = f.querySelector('button.primary');
  if (!button || button.disabled) return;
  button.disabled = true;
  attempt(FORM[f.dataset.form])(f).finally(() => { button.disabled = false; });
});
document.addEventListener('change', (e) => {
  const { member } = e.target.dataset;
  if (member) order = e.target.checked ? [...order, member] : order.filter((m) => m !== member);
  if (member || ['mode', 'leadId'].includes(e.target.name)) syncTeam();
  if (member) $(`[data-member="${member}"]`)?.focus();
});
document.addEventListener('input', (e) => { if (e.target.closest('.composer')) grow(e.target); });
document.addEventListener('keydown', (e) => {
  // Sul telefono Invio va a capo; con mouse e tastiera invia.
  if (e.key === 'Enter' && !e.shiftKey && !e.isComposing && e.target.closest('.composer textarea') && matchMedia('(pointer:fine)').matches) { e.preventDefault(); e.target.form.requestSubmit(); }
  if (e.key === 'Escape') $('.shell')?.classList.remove('open');
});

async function boot() {
  await refresh();
  defaultTarget();
  layout();
  const id = location.hash.slice(1);
  render();
  if (id) openChat(id);
}
boot().catch((err) => { if (err.status !== 401) { app.innerHTML = `<main class="login"><p>${esc(err.message)}</p></main>`; } });
