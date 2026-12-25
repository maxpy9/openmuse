import fs from 'node:fs';
import path from 'node:path';
import { randomUUID } from 'node:crypto';
import { seedAgents, seedTeams } from './seed.js';

export const newId = () => randomUUID().slice(0, 13);
export class UserError extends Error {
  constructor(message, status = 400) { super(message); this.status = status; }
}

function writeJson(file, value) {
  const tmp = `${file}.tmp`;
  fs.writeFileSync(tmp, JSON.stringify(value), { mode: 0o600 });
  fs.renameSync(tmp, file);
}

export class Store {
  constructor(dir) {
    this.dir = path.resolve(dir);
    this.chatDir = path.join(this.dir, 'chats');
    this.fileDir = path.join(this.dir, 'files');
    fs.mkdirSync(this.chatDir, { recursive: true });
    fs.mkdirSync(this.fileDir, { recursive: true });
    this.dbFile = path.join(this.dir, 'db.json');
    this.db = fs.existsSync(this.dbFile)
      ? JSON.parse(fs.readFileSync(this.dbFile, 'utf8'))
      : { agents: structuredClone(seedAgents), teams: structuredClone(seedTeams), memories: [] };
    this.chats = new Map();
    for (const name of fs.readdirSync(this.chatDir)) {
      if (!name.endsWith('.json')) continue;
      const chat = JSON.parse(fs.readFileSync(path.join(this.chatDir, name), 'utf8'));
      // Un lavoro ancora "in corso" qui è stato troncato da un riavvio.
      for (const m of chat.messages) if (m.status === 'running') closeInterrupted(m);
      this.chats.set(chat.id, chat);
    }
    this.save();
  }
  save() { writeJson(this.dbFile, this.db); }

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
    if (this.chats.get(chat.id) === chat) writeJson(path.join(this.chatDir, `${chat.id}.json`), chat);
  }
  deleteChat(id) {
    this.chat(id);
    this.chats.delete(id);
    fs.rmSync(path.join(this.chatDir, `${id}.json`), { force: true });
    fs.rmSync(path.join(this.fileDir, id), { recursive: true, force: true });
  }

  filePath(chatId, name) {
    this.chat(chatId);
    const root = path.join(this.fileDir, chatId);
    const clean = String(name ?? '').replaceAll('\\', '/').replace(/^(\.?\/)+/, '');
    const full = path.resolve(root, clean);
    if (!clean || clean.includes('\0') || clean.length > 200 || !full.startsWith(root + path.sep)) throw new UserError('Nome di file non valido.');
    return full;
  }
  listFiles(chatId) {
    const root = path.join(this.fileDir, this.chat(chatId).id);
    if (!fs.existsSync(root)) return [];
    return fs.readdirSync(root, { recursive: true, withFileTypes: true })
      .filter((e) => e.isFile())
      .map((e) => {
        const full = path.join(e.parentPath, e.name);
        return { name: path.relative(root, full).split(path.sep).join('/'), size: fs.statSync(full).size };
      })
      .sort((a, b) => a.name.localeCompare(b.name));
  }
  readFile(chatId, name) {
    const full = this.filePath(chatId, name);
    if (!fs.existsSync(full) || !fs.statSync(full).isFile()) throw new UserError(`Il file ${name} non esiste.`, 404);
    return fs.readFileSync(full, 'utf8');
  }
  writeFile(chatId, name, content) {
    const text = String(content ?? '');
    if (text.length > 1_000_000) throw new UserError('File troppo grande (massimo 1 MB).');
    const full = this.filePath(chatId, name);
    if (!fs.existsSync(full) && this.listFiles(chatId).length >= 200) throw new UserError('Troppi file in questa conversazione.');
    fs.mkdirSync(path.dirname(full), { recursive: true });
    fs.writeFileSync(full, text);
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
