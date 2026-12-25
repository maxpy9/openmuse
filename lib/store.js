import { randomUUID, randomBytes } from 'node:crypto';
import { seedAgents, seedTeams } from './seed.js';

export const newId = () => randomUUID().slice(0, 13);
export class UserError extends Error {
  constructor(message, status = 400) { super(message); this.status = status; }
}

/** Dati dell'app. `storage` è sincrono: get, set, delete e list(prefisso), su disco o in un Durable Object. */
export class Store {
  constructor(storage) {
    this.storage = storage;
    const saved = storage.get('db.json');
    this.db = saved ? JSON.parse(saved) : { agents: structuredClone(seedAgents), teams: structuredClone(seedTeams), memories: [] };
    // Conservata, così un riavvio non fa uscire chi è già entrato.
    this.db.secret ??= randomBytes(32).toString('hex');
    this.chats = new Map();
    for (const { key } of storage.list('chats/')) {
      const chat = JSON.parse(storage.get(key));
      this.chats.set(chat.id, chat);
      // Un lavoro ancora "in corso" qui è stato troncato da un riavvio.
      const cut = chat.messages.filter((m) => m.status === 'running');
      cut.forEach(closeInterrupted);
      if (cut.length) this.saveChat(chat);
    }
    this.save();
  }
  save() { this.storage.set('db.json', JSON.stringify(this.db)); }

  agent(id) { return this.db.agents.find((a) => a.id === id); }
  team(id) { return this.db.teams.find((t) => t.id === id); }
  upsert(kind, item) {
    const list = this.db[kind];
    const i = list.findIndex((x) => x.id === item.id);
    if (i < 0) list.push(item); else list[i] = item;
    this.save();
    return item;
  }
  remove(kind, id) {
    if (kind === 'agents') {
      const used = this.db.teams.filter((t) => t.leadId === id || t.memberIds.includes(id));
      if (used.length) throw new UserError(`Questo agente lavora in: ${used.map((t) => t.name).join(', ')}. Toglilo prima dalla squadra.`, 409);
    }
    this.db[kind] = this.db[kind].filter((x) => x.id !== id);
    this.save();
  }
  addMemory(text, source) {
    const clean = String(text ?? '').trim().slice(0, 500);
    if (!clean) throw new UserError('Il ricordo è vuoto.');
    const found = this.db.memories.find((m) => m.text === clean);
    if (found) return found;
    if (this.db.memories.length >= 100) throw new UserError('Memoria piena: elimina qualche ricordo.');
    const memory = { id: newId(), text: clean, source, createdAt: Date.now() };
    this.db.memories.push(memory);
    this.save();
    return memory;
  }

  createChat(target) {
    const chat = { id: newId(), title: 'Nuova conversazione', target, createdAt: Date.now(), updatedAt: Date.now(), messages: [] };
    this.chats.set(chat.id, chat);
    this.saveChat(chat);
    return chat;
  }
  chat(id) {
    const chat = this.chats.get(id);
    if (!chat) throw new UserError('Conversazione non trovata.', 404);
    return chat;
  }
  saveChat(chat) {
    // La chat può essere stata eliminata mentre un lavoro si chiudeva.
    if (this.chats.get(chat.id) === chat) this.storage.set(`chats/${chat.id}.json`, JSON.stringify(chat));
  }
  deleteChat(id) {
    this.chat(id);
    this.chats.delete(id);
    this.storage.delete(`chats/${id}.json`);
    for (const { key } of this.storage.list(`files/${id}/`)) this.storage.delete(key);
  }

  fileKey(chatId, name) {
    this.chat(chatId);
    const parts = String(name ?? '').replaceAll('\\', '/').split('/').filter((p) => p && p !== '.');
    const clean = parts.join('/');
    if (!clean || clean.length > 200 || clean.includes('\0') || parts.includes('..')) throw new UserError('Nome di file non valido.');
    return `files/${chatId}/${clean}`;
  }
  listFiles(chatId) {
    const prefix = `files/${this.chat(chatId).id}/`;
    return this.storage.list(prefix).map(({ key, size }) => ({ name: key.slice(prefix.length), size })).sort((a, b) => a.name.localeCompare(b.name));
  }
  readFile(chatId, name) {
    const content = this.storage.get(this.fileKey(chatId, name));
    if (content == null) throw new UserError(`Il file ${name} non esiste.`, 404);
    return content;
  }
  writeFile(chatId, name, content) {
    const text = String(content ?? '');
    if (text.length > 1_000_000) throw new UserError('File troppo grande (massimo 1 MB).');
    const key = this.fileKey(chatId, name);
    if (this.storage.get(key) == null && this.listFiles(chatId).length >= 200) throw new UserError('Troppi file in questa conversazione.');
    this.storage.set(key, text);
  }
}

function closeInterrupted(message) {
  message.status = 'error';
  message.error = 'Lavoro interrotto dal riavvio del server.';
  message.endedAt ??= Date.now();
  for (const node of message.nodes) {
    if (node.status === 'running') { node.status = 'stopped'; node.endedAt ??= Date.now(); }
    for (const s of node.steps) if (s.status === 'running' || s.status === 'waiting') s.status = 'stopped';
  }
}
