import fs from 'node:fs';
import path from 'node:path';
import os from 'node:os';
import { fileURLToPath } from 'node:url';
import { parseArgs } from 'node:util';
import { Engine } from '../packages/core/src/engine.ts';
import { json } from '../packages/core/src/hash.ts';
import { serve } from '../packages/cli/src/view.ts';

console.log = console.info = (...args) => console.error(...args);
const { values } = parseArgs({ options: { help: { type: 'boolean' }, root: { type: 'string' }, serve: { type: 'boolean' }, port: { type: 'string' } } });
if (values.help) {
  process.stdout.write(json({ usage: 'pnpm demo [--root DIR] [--serve] [--port 4173]', purpose: 'Create a complete synthetic retail project; rejects an existing initialized project. Installs no global tools. --serve starts a local viewer; stop with ce view stop.' }));
} else {
  const repo = fileURLToPath(new URL('..', import.meta.url)), root = path.resolve(values.root ?? path.join(repo, 'examples/synthetic'));
  const e = new Engine(root), input = fs.mkdtempSync(path.join(os.tmpdir(), 'ce-demo-input-'));
  const run = (command: string, action = '', args: string[] = [], options = {}) => e.store.withLock(() => e.run(command, action, args, options));
  try {
    run('init', '', [], { name: 'SYNTHETIC retail test — not the real survey' });
    const fixtures = path.join(repo, 'tests/fixtures');
    run('survey', 'import', [path.join(fixtures, 'survey-synthetic-locked/survey.json')], { skeleton: path.join(fixtures, 'survey-synthetic-locked/skeleton.json') });
    run('survey', 'lock'); run('phase', 'complete', ['survey']);
    for (const file of fs.readdirSync(path.join(fixtures, 'modules-actual-couture')).filter(f => f.endsWith('.json')).sort()) run('module', 'define', [path.join(fixtures, 'modules-actual-couture', file)]);
    run('phase', 'complete', ['modules']);
    const ops = [
      ['bay', 'MOD-BAY-GARMENT-1200', 1000, 20], ['shirt', 'MOD-BAY-SHIRT-GRID', 2400, 20], ['shoe', 'MOD-BAY-SHOE-SLAT', 6000, 20], ['mirror', 'MOD-MIRROR-FULL', 7300, 20], ['glass', 'MOD-ISLAND-GLASS', 10000, 2255], ['table', 'MOD-TABLE-NEST', 13000, 2255], ['lounge', 'MOD-LOUNGE-SET', 20000, 2255], ['pos', 'MOD-POS-COUNTER', 22000, 20],
    ].map(([id, module_id, x, y]) => ({ op: 'place', instance: { id, module_id, x, y, rot_deg: 0 } }));
    const batch = path.join(input, 'batch.json'); fs.writeFileSync(batch, json(ops));
    run('plan', 'batch', [batch]); run('phase', 'complete', ['floorplan']); run('elev', 'sync'); run('phase', 'complete', ['elevations']);
    await e.store.withLock(() => e.build({ 'validate-ids': true })); run('phase', 'complete', ['model3d']);
    const viewer = values.serve ? await serve(e, Number(values.port ?? 4173)) : null;
    process.stdout.write(json({ ok: true, root, viewer, artifacts: ['model/shop.ifc', 'drawings/floorplan.svg'], fixture_kind: 'synthetic' }));
  } catch (error) { process.stdout.write(json({ ok: false, error: error instanceof Error ? error.message : String(error), root })); process.exitCode = 1; }
  finally { fs.rmSync(input, { recursive: true, force: true }); }
}
