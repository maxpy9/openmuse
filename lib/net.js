import dns from 'node:dns';
import http from 'node:http';
import https from 'node:https';
import net from 'node:net';
import zlib from 'node:zlib';

const blocked = new net.BlockList();
for (const [a, p] of [['0.0.0.0', 8], ['10.0.0.0', 8], ['100.64.0.0', 10], ['127.0.0.0', 8], ['169.254.0.0', 16], ['172.16.0.0', 12],
  ['192.0.0.0', 24], ['192.168.0.0', 16], ['198.18.0.0', 15], ['224.0.0.0', 4], ['240.0.0.0', 4]]) blocked.addSubnet(a, p, 'ipv4');
// 64:ff9b e 2002 incapsulano indirizzi IPv4, anche privati.
for (const [a, p] of [['::', 127], ['fc00::', 7], ['fe80::', 10], ['ff00::', 8], ['64:ff9b::', 96], ['2002::', 16]]) blocked.addSubnet(a, p, 'ipv6');

export function isPrivate(ip) {
  const family = net.isIP(ip);
  return !family || blocked.check(ip, family === 6 ? 'ipv6' : 'ipv4');
}

// Il controllo avviene nella stessa risoluzione usata dalla connessione, così il DNS non può cambiare nel mezzo.
function safeLookup(host, options, cb) {
  dns.lookup(host, { ...options, all: true }, (err, list) => {
    if (err) return cb(err);
    if (!list.length || list.some((a) => isPrivate(a.address))) return cb(new Error('Indirizzo di rete privata non consentito.'));
    return options.all ? cb(null, list) : cb(null, list[0].address, list[0].family);
  });
}

function once(url, { method, headers, body, signal, maxBytes, allowPrivate }) {
  return new Promise((resolve, reject) => {
    const host = url.hostname.replace(/^\[|\]$/g, '');
    if (!/^https?:$/.test(url.protocol)) return reject(new Error('Sono ammessi solo indirizzi http e https.'));
    if (!allowPrivate && (net.isIP(host) ? isPrivate(host) : /(^|\.)(localhost|local|internal)\.?$/i.test(host))) return reject(new Error('Indirizzo di rete privata non consentito.'));
    const req = (url.protocol === 'https:' ? https : http).request(url, {
      method, headers, signal, ...(allowPrivate ? {} : { lookup: safeLookup }),
    }, (res) => {
      const enc = res.headers['content-encoding'];
      const unzip = enc === 'gzip' ? zlib.createGunzip() : enc === 'deflate' ? zlib.createInflate() : enc === 'br' ? zlib.createBrotliDecompress() : null;
      const stream = unzip ? res.pipe(unzip) : res;
      const chunks = [];
      let size = 0;
      const done = () => resolve({ status: res.statusCode, headers: res.headers, text: Buffer.concat(chunks).toString('utf8') });
      stream.on('data', (c) => {
        chunks.push(c);
        size += c.length;
        if (size > maxBytes) { done(); req.destroy(); }
      });
      stream.on('end', done);
      stream.on('error', reject);
      res.on('error', reject);
    });
    req.on('error', reject);
    req.end(body);
  });
}

export async function request(target, { method = 'GET', headers = {}, body, signal, maxBytes = 2_000_000, allowPrivate = false } = {}) {
  let url = new URL(target);
  const timeout = AbortSignal.timeout(25_000);
  const sig = signal ? AbortSignal.any([signal, timeout]) : timeout;
  for (let hop = 0; hop < 6; hop++) {
    const res = await once(url, { method, body, signal: sig, maxBytes, allowPrivate,
      headers: { 'user-agent': 'Mozilla/5.0 (compatible; OpenMuse/0.1)', 'accept-encoding': 'gzip, deflate, br', ...headers } });
    // Solo le letture seguono i reindirizzamenti: un invio va esattamente dove è stato approvato.
    if (method !== 'GET' || ![301, 302, 303, 307, 308].includes(res.status) || !res.headers.location) return { ...res, url: url.href };
    url = new URL(res.headers.location, url);
  }
  throw new Error('Troppi reindirizzamenti.');
}

const ENTITIES = { amp: '&', lt: '<', gt: '>', quot: '"', apos: "'", nbsp: ' ', egrave: 'è', agrave: 'à', ograve: 'ò', ugrave: 'ù', igrave: 'ì', eacute: 'é', rsquo: '’', lsquo: '‘', ldquo: '“', rdquo: '”', ndash: '–', mdash: '—', hellip: '…', euro: '€' };
const codePoint = (n) => (n > 0 && n <= 0x10ffff ? String.fromCodePoint(n) : '');
export const decodeEntities = (s) => s.replace(/&(#x[\da-f]+|#\d+|\w+);/gi, (all, e) =>
  e[0] !== '#' ? ENTITIES[e] ?? all : codePoint(/^#x/i.test(e) ? parseInt(e.slice(2), 16) : Number(e.slice(1))));

export function htmlToText(html) {
  const title = /<title[^>]*>([\s\S]*?)<\/title>/i.exec(html)?.[1] ?? '';
  const text = html
    .replace(/<!--[\s\S]*?-->/g, '')
    .replace(/<(title|script|style|noscript|svg|head|nav|footer)\b[\s\S]*?<\/\1>/gi, ' ')
    .replace(/<(br|\/p|\/div|\/li|\/h\d|\/tr|\/section)\b[^>]*>/gi, '\n')
    .replace(/<[^>]+>/g, ' ');
  return `${decodeEntities(title).trim()}\n\n${decodeEntities(text).replace(/[ \t\r]+/g, ' ').replace(/ ?\n[\s]*/g, '\n').trim()}`.trim();
}
