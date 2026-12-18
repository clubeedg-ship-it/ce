import fs from 'node:fs';
import path from 'node:path';
import { it, expect } from 'vitest';
import { project, fixture } from './helpers.ts';
import { moduleSvgs } from '../packages/core/src/svg.ts';
import { json } from '../packages/core/src/hash.ts';
it('registers all eight modules with byte-stable SVGs and enforces height invariants', () => {
  const p = project(true); try {
    p.run('phase', 'complete', ['survey']);
    for (const f of fs.readdirSync(fixture('modules-actual-couture', ''))) p.run('module', 'define', [fixture('modules-actual-couture', f)]);
    expect(p.e.modules()).toHaveLength(8);
    for (const m of p.e.modules()) for (const [file, text] of Object.entries(moduleSvgs(m))) expect(fs.readFileSync(path.join(p.root, file), 'utf8')).toBe(text);
    p.run('phase', 'complete', ['modules']);
    const m = p.e.modules()[0]; m.height_constraints.parametric_height = { min_mm: 100, max_mm: 200 };
    const input = path.join(p.root, 'bad.json'); fs.writeFileSync(input, json(m));
    expect(() => p.run('module', 'update', [input])).toThrow();
  } finally { p.cleanup(); }
});
it('invalidates spatial phases only when a referenced module geometry changes', () => {
  const p = project(true); try {
    p.run('module', 'define', [fixture('modules-actual-couture', 'MOD-BAY-GARMENT-1200.json')]);
    p.run('phase', 'complete', ['survey']); p.run('phase', 'complete', ['modules']); p.run('plan', 'rebase'); p.run('phase', 'complete', ['floorplan']);
    const baseline = p.e.phases().find(p => p.id === 'floorplan')!.status;
    const m = p.e.modules()[0], input = path.join(p.root, 'module-update.json');
    m.dimensions_mm.depth += 10; fs.writeFileSync(input, json(m)); p.run('module', 'update', [input]);
    expect(p.e.phases().find(p => p.id === 'floorplan')!.status).toBe(baseline);
    const plan = p.e.plan(); plan.instances.push({ id: 'bay', module_id: m.id, x: 600, y: 20, rot_deg: 0, height_override_mm: null });
    fs.writeFileSync(path.join(p.root, 'drawings/floorplan.state.json'), json(plan));
    m.materials.frame = 'white'; fs.writeFileSync(input, json(m)); p.run('module', 'update', [input]);
    expect(p.e.phases().find(p => p.id === 'floorplan')!.status).toBe(baseline);
    m.dimensions_mm.depth += 10; fs.writeFileSync(input, json(m)); p.run('module', 'update', [input]);
    expect(p.e.phases().find(p => p.id === 'floorplan')!.status).toBe('stale');
    expect(() => p.run('module', 'remove', [m.id])).toThrow(/instances/);
  } finally { p.cleanup(); }
});
