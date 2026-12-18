import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { Engine, type Options } from '../packages/core/src/engine.ts';
export const fixture = (name: string, file: string) => path.resolve('tests/fixtures', name, file);
export function project(locked = false) {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'ce-test-'));
  const e = new Engine(root);
  const run = (c: string, a = '', args: string[] = [], o: Options = {}) => e.store.withLock(() => e.run(c, a, args, o));
  run('init', '', [], { name: 'synthetic-test' });
  if (locked) { run('survey', 'import', [fixture('survey-synthetic-locked', 'survey.json')], { skeleton: fixture('survey-synthetic-locked', 'skeleton.json') }); run('survey', 'lock'); }
  return { root, e, run, cleanup: () => fs.rmSync(root, { recursive: true, force: true }) };
}
