export const esc = (s) => String(s ?? '').replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[c]);

function inline(src) {
  // I frammenti di codice e i link vengono messi da parte, così il resto non li altera.
  const kept = [];
  const keep = (html) => `\u0000${kept.push(html) - 1}\u0000`;
  const link = (url, label) => keep(`<a href="${url}" target="_blank" rel="noopener noreferrer">${label}</a>`);
  const style = (s) => s
    .replace(/\*\*(.+?)\*\*/g, '<strong>$1</strong>')
    .replace(/(^|[^\w*])\*([^*\s][^*]*?)\*(?!\w)/g, '$1<em>$2</em>');
  let s = esc(src.replaceAll('\u0000', ''))
    .replace(/`([^`]+)`/g, (_, c) => keep(`<code>${c}</code>`))
    .replace(/\[([^\]]+)\]\((https?:\/\/[^\s)]+)\)/g, (_, label, url) => link(url, style(label)))
    .replace(/https?:\/\/[^\s<\u0000]+?(?=[.,;:!?)\]]*(?:\s|$|\u0000|&(?:quot|gt|lt|#39);))/g, (url) => link(url, url));
  s = style(s);
  while (/\u0000\d+\u0000/.test(s)) s = s.replace(/\u0000(\d+)\u0000/g, (_, i) => kept[i]);
  return s;
}

/** Markdown essenziale. Tutto il testo passa da esc(): nessun HTML del modello arriva alla pagina. */
export function markdown(src) {
  const lines = String(src ?? '').replace(/\r/g, '').split('\n');
  const out = [];
  const isTable = (i) => lines[i]?.includes('|') && /^\s*\|?\s*:?-+:?\s*(\|\s*:?-+:?\s*)*\|?\s*$/.test(lines[i + 1] ?? '') && lines[i + 1].includes('-');
  const cells = (l) => l.trim().replace(/^\||\|$/g, '').split('|').map((c) => inline(c.trim()));
  const LIST = /^(\s*)([-*+]|\d+[.)])\s+(.*)$/;
  const BLOCK = /^\s*(```|#{1,6}\s|>|([-*_])(\s*\2){2,}\s*$)/;
  for (let i = 0; i < lines.length;) {
    const line = lines[i];
    if (!line.trim()) { i++; continue; }
    if (/^\s*```/.test(line)) {
      const code = [];
      for (i++; i < lines.length && !/^\s*```\s*$/.test(lines[i]); i++) code.push(lines[i]);
      i++;
      out.push(`<pre tabindex="0"><code>${esc(code.join('\n'))}</code></pre>`);
    } else if (/^\s*#{1,6}\s/.test(line)) {
      const [, h, t] = /^\s*(#{1,6})\s+(.*)$/.exec(line) ?? [, '#', line];
      const n = Math.min(h.length + 1, 5);
      out.push(`<h${n}>${inline(t)}</h${n}>`);
      i++;
    } else if (/^\s*([-*_])(\s*\1){2,}\s*$/.test(line)) { out.push('<hr>'); i++; }
    else if (/^\s*>/.test(line)) {
      const quote = [];
      while (/^\s*>/.test(lines[i] ?? '')) quote.push(lines[i++].replace(/^\s*>\s?/, ''));
      out.push(`<blockquote>${markdown(quote.join('\n'))}</blockquote>`);
    } else if (isTable(i)) {
      const head = cells(line);
      const rows = [];
      for (i += 2; lines[i]?.includes('|'); i++) rows.push(cells(lines[i]));
      out.push(`<div class="table" tabindex="0"><table><thead><tr>${head.map((c) => `<th>${c}</th>`).join('')}</tr></thead><tbody>${rows.map((r) => `<tr>${r.map((c) => `<td>${c}</td>`).join('')}</tr>`).join('')}</tbody></table></div>`);
    } else if (LIST.test(line)) {
      const items = [];
      while (i < lines.length) {
        const m = LIST.exec(lines[i]);
        if (m) items.push({ depth: m[1].length, ordered: /\d/.test(m[2]), start: parseInt(m[2]) || 1, text: m[3] });
        else if (/^\s+\S/.test(lines[i]) && !/^\s*```/.test(lines[i])) items.at(-1).text += ` ${lines[i].trim()}`;
        else if (!lines[i].trim() && LIST.test(lines[i + 1] ?? '')) { i++; continue; }
        else break;
        i++;
      }
      out.push(list(items));
    } else {
      const para = [];
      while (lines[i]?.trim() && !(para.length && (BLOCK.test(lines[i]) || LIST.test(lines[i]) || isTable(i)))) para.push(inline(lines[i++]));
      out.push(`<p>${para.join('<br>')}</p>`);
    }
  }
  return out.join('');
}

function list(items) {
  const { depth, ordered, start } = items[0];
  let html = ordered ? `<ol start="${start}">` : '<ul>';
  for (let i = 0; i < items.length;) {
    const nested = [];
    const item = items[i++];
    while (i < items.length && items[i].depth > depth) nested.push(items[i++]);
    html += `<li>${inline(item.text)}${nested.length ? list(nested) : ''}</li>`;
  }
  return html + (ordered ? '</ol>' : '</ul>');
}
