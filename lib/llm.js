const RETRYABLE = new Set([408, 429, 500, 502, 503, 504]);
const wait = (ms, signal) => new Promise((resolve, reject) => {
  const t = setTimeout(resolve, ms);
  signal?.addEventListener('abort', () => { clearTimeout(t); reject(signal.reason); }, { once: true });
});

/** Client per l'API compatibile OpenAI di FreeAI: unico punto da cui passano tutti i modelli. */
export class LLM {
  constructor({ baseUrl, apiKey, fetch = globalThis.fetch, idleMs = 120_000, retryMs = 1500, maxParallel = 5 }) {
    Object.assign(this, { baseUrl: baseUrl.replace(/\/+$/, ''), apiKey, fetch: (...args) => fetch(...args), idleMs, retryMs, maxParallel });
    this.active = 0;
    this.queue = [];
  }
  headers() { return { 'content-type': 'application/json', authorization: `Bearer ${this.apiKey}` }; }

  async models() {
    if (this.cache && Date.now() - this.cache.at < 300_000) return this.cache.list;
    const res = await this.fetch(`${this.baseUrl}/models`, { headers: this.headers(), signal: AbortSignal.timeout(15_000) });
    if (!res.ok) throw new Error(await describe(res));
    const list = (await res.json()).data
      .filter((m) => !m.capabilities?.tool_selection_only)
      .map((m) => ({ id: m.id, name: m.name || m.id, description: m.description || '', context: m.context_length, free: !!m.free }));
    this.cache = { at: Date.now(), list };
    return list;
  }

  async chat({ onText, onReset, signal, ...body }) {
    await this.acquire(signal);
    try {
      for (let attempt = 0; ; attempt++) {
        try {
          return await this.stream(body, onText, signal);
        } catch (err) {
          signal?.throwIfAborted();
          if (attempt >= 3 || err.fatal) throw err;
          onReset?.();
          await wait(err.retryAfter ?? this.retryMs * 2 ** attempt, signal);
        }
      }
    } finally {
      this.active--;
      this.queue.shift()?.();
    }
  }
  async acquire(signal) {
    while (this.active >= this.maxParallel) {
      await new Promise((resolve) => {
        this.queue.push(resolve);
        signal?.addEventListener('abort', resolve, { once: true });
      });
      if (signal?.aborted) { this.queue.shift()?.(); signal.throwIfAborted(); }
    }
    signal?.throwIfAborted();
    this.active++;
  }

  async stream(body, onText, signal) {
    const idle = new AbortController();
    let timer;
    const touch = () => { clearTimeout(timer); timer = setTimeout(() => idle.abort(new Error('Il modello non risponde.')), this.idleMs); };
    touch();
    try {
      const res = await this.fetch(`${this.baseUrl}/chat/completions`, {
        method: 'POST', headers: this.headers(), body: JSON.stringify({ ...body, stream: true }),
        signal: signal ? AbortSignal.any([signal, idle.signal]) : idle.signal,
      });
      if (!res.ok) {
        const err = new Error(await describe(res));
        err.fatal = !RETRYABLE.has(res.status);
        const after = Number(res.headers.get('retry-after'));
        if (after > 0) err.retryAfter = Math.min(after, 60) * 1000;
        throw err;
      }
      const out = { content: '', toolCalls: [], model: body.model, tokens: 0 };
      let finished = false;
      const handle = (line) => {
        if (!line.startsWith('data:')) return;
        const data = line.slice(5).trim();
        if (data === '[DONE]') { finished = true; return; }
        const chunk = JSON.parse(data);
        if (chunk.error) throw new Error(chunk.error.message || 'Errore del modello');
        out.model = chunk.model || out.model;
        out.tokens = chunk.usage?.total_tokens ?? out.tokens;
        const choice = chunk.choices?.[0];
        if (!choice) return;
        if (choice.finish_reason) { finished = true; out.finish = choice.finish_reason; }
        if (choice.delta?.content) { out.content += choice.delta.content; onText?.(choice.delta.content); }
        for (const part of choice.delta?.tool_calls ?? []) {
          const call = (out.toolCalls[part.index ?? 0] ??= { id: '', type: 'function', function: { name: '', arguments: '' } });
          if (part.id) call.id = part.id;
          if (part.function?.name) call.function.name = part.function.name;
          call.function.arguments += part.function?.arguments ?? '';
        }
      };
      const decoder = new TextDecoder();
      let buffer = '';
      for await (const chunk of res.body) {
        touch();
        buffer += decoder.decode(chunk, { stream: true });
        const lines = buffer.split(/\r?\n/);
        buffer = lines.pop();
        lines.forEach(handle);
      }
      if (buffer) handle(buffer);
      if (!finished) throw new Error('La risposta del modello si è interrotta.');
      out.toolCalls = out.toolCalls.filter((c) => c?.function.name);
      out.toolCalls.forEach((c, i) => { c.id ||= `call_${Date.now()}_${i}`; });
      if (!out.content.trim() && !out.toolCalls.length) throw new Error('Il modello ha dato una risposta vuota.');
      return out;
    } catch (err) {
      throw idle.signal.aborted ? idle.signal.reason : err;
    } finally {
      clearTimeout(timer);
    }
  }
}

async function describe(res) {
  const text = await res.text().catch(() => '');
  let detail = text;
  try { const e = JSON.parse(text).error; detail = e?.message ?? e ?? text; } catch { /* non è JSON */ }
  if (res.status === 401 || res.status === 403) return `FreeAI rifiuta la chiave (${res.status}). Controlla FREEAI_API_KEY.`;
  if (res.status === 429) return 'FreeAI: troppe richieste, riprova tra poco.';
  return `FreeAI ha risposto ${res.status}: ${String(detail).slice(0, 300)}`;
}
