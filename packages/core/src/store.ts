import fs from 'node:fs';
import path from 'node:path';
import { randomUUID } from 'node:crypto';
import { json } from './hash.ts';
import { reject } from './errors.ts';

type Change = Record<string, string | Buffer | null>;
type Journal = { before: Record<string, string | null>; committed: boolean };
export class Store {
  constructor(public root: string) { this.root = path.resolve(root); }
  file(name: string) {
    const resolved = path.resolve(this.root, name);
    if (!resolved.startsWith(this.root + path.sep)) reject('unsafe_path', 'Path must stay inside the project');
    return resolved;
  }
  exists(name: string) { return fs.existsSync(this.file(name)); }
  read<T = any>(name: string): T { return JSON.parse(fs.readFileSync(this.file(name), 'utf8')); }
  list(dir: string, suffix = '.json'): string[] { return this.exists(dir) ? fs.readdirSync(this.file(dir)).filter(n => n.endsWith(suffix)).sort() : []; }
  private write(name: string, content: string | Buffer | null) {
    const file = this.file(name);
    if (content === null) { fs.rmSync(file, { force: true }); return; }
    fs.mkdirSync(path.dirname(file), { recursive: true });
    const temp = file + '.tmp-' + randomUUID();
    const fd = fs.openSync(temp, 'wx');
    try { fs.writeFileSync(fd, content); fs.fsyncSync(fd); } finally { fs.closeSync(fd); }
    fs.renameSync(temp, file);
  }
  withLock<T>(fn: () => T): T {
    const lock = this.file('.ce/write.lock');
    fs.mkdirSync(path.dirname(lock), { recursive: true });
    try { fs.mkdirSync(lock); } catch (e: any) {
      if (e.code !== 'EEXIST') throw e;
      let pid: number;
      try { pid = Number(fs.readFileSync(path.join(lock, 'pid'), 'utf8')); } catch { return reject('project_locked', 'Another process is starting a project operation'); }
      try { process.kill(pid, 0); } catch (err: any) {
        if (err.code !== 'ESRCH') throw err;
        fs.rmSync(lock, { recursive: true }); return this.withLock(fn);
      }
      return reject('project_locked', 'Another process is operating on this project');
    }
    fs.writeFileSync(path.join(lock, 'pid'), String(process.pid));
    let deferred = false;
    try {
      this.recover(); const result = fn();
      if (result instanceof Promise) { deferred = true; return result.finally(() => fs.rmSync(lock, { recursive: true, force: true })) as T; }
      return result;
    } finally { if (!deferred) fs.rmSync(lock, { recursive: true, force: true }); }
  }
  recover() {
    if (!this.exists('.ce/journal.json')) return;
    const journal = this.read<Journal>('.ce/journal.json');
    if (!journal.committed) for (const [name, data] of Object.entries(journal.before)) this.write(name, data === null ? null : Buffer.from(data, 'base64'));
    this.write('.ce/journal.json', null);
  }
  commit(changes: Change) {
    const historyId = `${Date.now()}-${randomUUID()}.json`;
    const historyPath = '.ce/history/' + historyId;
    const before: Journal['before'] = {};
    for (const name of Object.keys(changes)) before[name] = this.exists(name) ? fs.readFileSync(this.file(name)).toString('base64') : null;
    const history = json({ before, committed: false });
    const journal: Journal = { before: { ...before, [historyPath]: null }, committed: false };
    this.write('.ce/journal.json', json(journal));
    try {
      for (const [name, content] of Object.entries(changes)) this.write(name, content);
      this.write(historyPath, history);
      this.write('.ce/journal.json', json({ ...journal, committed: true }));
      this.write('.ce/journal.json', null);
    } catch (error) { this.recover(); throw error; }
    return historyId;
  }
  undo() {
    const history = this.list('.ce/history').sort();
    if (!history.length) reject('no_history', 'No previous state to restore');
    const entry = '.ce/history/' + history.at(-1)!;
    const before = this.read<Journal>(entry).before;
    // The undo journal includes the history file, making crash recovery reversible.
    const rollback: Journal['before'] = {};
    for (const name of [...Object.keys(before), entry]) rollback[name] = this.exists(name) ? fs.readFileSync(this.file(name)).toString('base64') : null;
    this.write('.ce/journal.json', json({ before: rollback, committed: false }));
    try {
      for (const [name, data] of Object.entries(before)) this.write(name, data === null ? null : Buffer.from(data, 'base64'));
      this.write(entry, null);
      this.write('.ce/journal.json', json({ before: rollback, committed: true }));
      this.write('.ce/journal.json', null);
    } catch (error) { this.recover(); throw error; }
    return entry;
  }
}
