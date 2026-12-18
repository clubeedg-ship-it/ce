import fs from 'node:fs';
import path from 'node:path';
import { it, expect } from 'vitest';
import { project, fixture } from './helpers.ts';
import { json, sha256 } from '../packages/core/src/hash.ts';
it('emits HVAC IFC and blocks actual 3D clashes transactionally', async () => {
  const p = project(true); try {
    p.run('phase', 'complete', ['survey']); p.run('module', 'define', [fixture('modules-actual-couture', 'MOD-BAY-GARMENT-1200.json')]); p.run('phase', 'complete', ['modules']);
    const file = path.join(p.root, 'input.json'); fs.writeFileSync(file, json({ id: 'bay', module_id: p.e.modules()[0].id, x: 1000, y: 20, rot_deg: 0 }));
    p.run('plan', 'place', [file]); p.run('phase', 'complete', ['floorplan']); p.run('elev', 'sync'); p.run('phase', 'complete', ['elevations']); await p.e.store.withLock(() => p.e.build({})); p.run('phase', 'complete', ['model3d']); p.run('phase', 'append', [], { scope: 'hvac' });
    fs.writeFileSync(file, json({ id: 'DUCT', category: 'hvac', ifc_class: 'IfcDuctSegment', anchor: 'center', dimensions_mm: { width: 800, depth: 300, height: 200 }, height_constraints: { min_ceiling_mm: 1, top_service_gap_mm: 0 }, clearance_mode: 'inflated_obb', clearances_mm: { front: 0, back: 0, left: 0, right: 0 }, vertical_features: [], materials: {} }));
    p.run('module', 'define', [file]); p.run('phase', 'complete', ['hvac_modules']);
    const state = { bound_shell_sha256: p.e.shell().shell_sha256, bound_floorplan_sha256: sha256(p.e.plan()), instances: [{ id: 'duct_01', module_id: 'DUCT', x: 1500, y: 220, z_mm: 1000, rot_deg: 0 }] };
    fs.writeFileSync(file, json(state)); const before = fs.readFileSync(p.e.store.file('drawings/hvac.state.json'), 'utf8');
    await expect(p.e.store.withLock(() => p.e.hvacCommand('import', [file], {}))).rejects.toThrow(/intersects/);
    expect(fs.readFileSync(p.e.store.file('drawings/hvac.state.json'), 'utf8')).toBe(before);
    state.instances[0] = { ...state.instances[0], x: 8000, y: 2200, z_mm: 2800 }; fs.writeFileSync(file, json(state));
    const checked = await p.e.store.withLock(() => p.e.hvacCommand('import', [file], {})); expect(checked.data.checked_mep_elements).toBe(1);
    p.run('phase', 'complete', ['hvac_plan']); p.run('phase', 'complete', ['hvac_elev']);
    await p.e.store.withLock(() => p.e.build({}));
    expect(fs.readFileSync(p.e.store.file('model/shop.ifc'), 'utf8').includes('IFCDUCTSEGMENT(')).toBe(true);
    p.run('phase', 'complete', ['hvac_3d']);
  } finally { p.cleanup(); }
});
