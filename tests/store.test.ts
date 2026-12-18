import fs from 'node:fs';
import path from 'node:path';
import { it, expect } from 'vitest';
import { project } from './helpers.ts';
import { json } from '../packages/core/src/hash.ts';
it('recovers interrupted multi-file writes before serving another command', () => {
  const p = project(); try {
    const before = fs.readFileSync(p.e.store.file('.ce/project.json'));
    fs.writeFileSync(p.e.store.file('.ce/project.json'), '{}');
    fs.writeFileSync(p.e.store.file('.ce/journal.json'), json({ committed: false, before: { '.ce/project.json': before.toString('base64'), 'model/partial.ifc': null } }));
    fs.writeFileSync(p.e.store.file('model/partial.ifc'), 'partial output');
    p.run('status'); expect(p.e.project().name).toBe('synthetic-test'); expect(p.e.store.exists('model/partial.ifc')).toBe(false); expect(p.e.store.exists('.ce/journal.json')).toBe(false);
  } finally { p.cleanup(); }
});
it('rejects concurrent access and refuses paths outside the project', () => {
  const p = project(); try {
    const lock = p.e.store.file('.ce/write.lock'); fs.mkdirSync(lock); fs.writeFileSync(path.join(lock, 'pid'), String(process.pid));
    expect(() => p.run('status')).toThrow(/Another process/); fs.rmSync(lock, { recursive: true });
    expect(() => p.e.store.file('../outside')).toThrow(/inside/);
  } finally { p.cleanup(); }
});
