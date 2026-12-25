import fs from 'node:fs';
import path from 'node:path';

/** Archivio su disco: ogni chiave è un file dentro `dir`. */
export class DiskStorage {
  constructor(dir) { this.dir = path.resolve(dir); fs.mkdirSync(this.dir, { recursive: true }); }
  get(key) {
    const file = path.join(this.dir, key);
    return fs.statSync(file, { throwIfNoEntry: false })?.isFile() ? fs.readFileSync(file, 'utf8') : null;
  }
  set(key, value) {
    const file = path.join(this.dir, key);
    fs.mkdirSync(path.dirname(file), { recursive: true });
    fs.writeFileSync(`${file}.tmp~`, value, { mode: 0o600 });
    fs.renameSync(`${file}.tmp~`, file);
  }
  delete(key) { fs.rmSync(path.join(this.dir, key), { force: true }); }
  list(prefix) {
    const root = path.join(this.dir, prefix);
    if (!fs.existsSync(root)) return [];
    return fs.readdirSync(root, { recursive: true, withFileTypes: true }).filter((e) => e.isFile() && !e.name.endsWith('.tmp~')).map((e) => {
      const file = path.join(e.parentPath, e.name);
      return { key: path.relative(this.dir, file).split(path.sep).join('/'), size: fs.statSync(file).size };
    });
  }
}
