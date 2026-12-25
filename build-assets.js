// Raccoglie public/ in un modulo, così il Worker contiene anche l'interfaccia. Lo esegue wrangler.
import fs from 'node:fs';
import path from 'node:path';

const TYPES = { '.html': 'text/html; charset=utf-8', '.js': 'text/javascript; charset=utf-8', '.css': 'text/css; charset=utf-8', '.svg': 'image/svg+xml', '.png': 'image/png', '.webmanifest': 'application/manifest+json' };
const dir = path.join(import.meta.dirname, 'public');
const files = Object.fromEntries(fs.readdirSync(dir).map((name) => [`/${name}`, { type: TYPES[path.extname(name)], data: fs.readFileSync(path.join(dir, name)).toString('base64') }]));
fs.writeFileSync(path.join(import.meta.dirname, 'assets.gen.js'), `export default ${JSON.stringify(files)};\n`);
