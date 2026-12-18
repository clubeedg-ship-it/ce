import fs from 'node:fs';
import path from 'node:path';
import { it, expect } from 'vitest';
import { project, fixture } from './helpers.ts';
import { json, sha256 } from '../packages/core/src/hash.ts';
import { validate, vertical, circulation, sat } from '../packages/core/src/spatial.ts';
import { footprint, rect, snap } from '../packages/core/src/geometry.ts';
import type { Floorplan, Module, Shell } from '../packages/core/src/schemas.ts';
function prepare() { const p = project(true); p.run('module', 'define', [fixture('modules-actual-couture', 'MOD-BAY-GARMENT-1200.json')]); return p; }
it('rejects vertical overflow atomically; scratch saves diagnostics and prevents completion', () => {
  const p = prepare(); try {
    p.run('phase', 'complete', ['survey']); p.run('phase', 'complete', ['modules']);
    const file = path.join(p.root, 'instance.json'); fs.writeFileSync(file, json({ id: 'bay', module_id: 'MOD-BAY-GARMENT-1200', x: 20000, y: 20, rot_deg: 0, height_override_mm: 2250 }));
    const before = sha256(p.e.plan()), history = p.e.store.list('.ce/history');
    expect(() => p.run('plan', 'place', [file])).toThrow(/ceiling/);
    expect(sha256(p.e.plan())).toBe(before); expect(p.e.store.list('.ce/history')).toEqual(history);
    const result = p.run('plan', 'place', [file], { 'allow-violations': true });
    const error = result.diagnostics!.find(d => d.code === 'vertical_clearance')!;
    expect(error.H_max_mm).toBe(2190); expect(error.Z_min_mm).toBe(2590);
    expect(() => p.run('phase', 'complete', ['floorplan'])).toThrow();
    expect(() => p.run('plan', 'validate')).toThrow();
    expect(p.run('status').diagnostics!.some(d => d.code === 'vertical_clearance')).toBe(true);
    p.run('elev', 'sync', [], { 'allow-violations': true });
    expect(() => p.run('elev', 'validate')).toThrow();
    p.run('elev', 'set', [], { id: 'bay', height: '2100' });
    p.run('plan', 'validate'); p.run('elev', 'validate');
  } finally { p.cleanup(); }
});
it('rejects a conflicting explicit snap and clears snapping on a free move', () => {
  const p = prepare(); try {
    const file = path.join(p.root, 'snap.json');
    const i = { id: 'bay', module_id: p.e.modules()[0].id, x: 1000, y: 0, rot_deg: 0, snap: { wall_id: 'w_left', along_mm: 1000, wall_gap_mm: 20 } };
    fs.writeFileSync(file, json(i)); expect(() => p.run('plan', 'place', [file], { 'allow-violations': true })).toThrow(/disagrees/);
    i.y = 20; fs.writeFileSync(file, json(i)); p.run('plan', 'place', [file]);
    p.run('plan', 'move', [], { id: 'bay', x: '1050', y: '20' }); expect(p.e.plan().instances[0].snap).toBeUndefined();
  } finally { p.cleanup(); }
});
it('evaluates the minimum sloped height over the clipped footprint and uses override plenum once', () => {
  const p = prepare(); try {
    const shell = p.e.shell(), m = p.e.modules()[0];
    const plan: Floorplan = { bound_shell_sha256: shell.shell_sha256, instances: [{ id: 'bay', module_id: m.id, x: 11500, y: 20, rot_deg: 0, height_override_mm: null }], partitions: [] };
    expect(vertical(shell, plan, [m], p.e.project()).some(d => d.Z_min_mm === 2590 && d.H_max_mm === 2190)).toBe(true);
    shell.ceiling_zones.find(z => z.id === 'cz_rear')!.plenum_reserve_override_mm = 400;
    expect(vertical(shell, plan, [m], p.e.project()).some(d => d.H_max_mm === 2040)).toBe(true);
  } finally { p.cleanup(); }
});
it('allows adjacent edge-strip bays, rejects collisions and rolls a failed batch back', () => {
  const p = prepare(); try {
    const file = path.join(p.root, 'batch.json');
    fs.writeFileSync(file, json([{ op: 'place', instance: { id: 'a', module_id: p.e.modules()[0].id, x: 1000, y: 20, rot_deg: 0 } }, { op: 'place', instance: { id: 'b', module_id: p.e.modules()[0].id, x: 2200, y: 20, rot_deg: 0 } }]));
    p.run('plan', 'batch', [file]);
    expect(p.run('plan', 'validate').diagnostics).toHaveLength(0);
    const before = sha256(p.e.plan());
    fs.writeFileSync(file, json([{ op: 'move', id: 'a', x: 2200, y: 20 }]));
    expect(() => p.run('plan', 'batch', [file])).toThrow(/overlap/); expect(sha256(p.e.plan())).toBe(before);
    expect(() => p.run('plan', 'move', [], { id: 'a', x: '-1', y: '0', 'allow-violations': true })).toThrow(/outside/);
    p.run('elev', 'sync'); expect(p.e.store.list('drawings', '.svg')).toHaveLength(5);
  } finally { p.cleanup(); }
});
it('projects anchor-aware wall snaps with correct inward fronts on all four walls', () => {
  const p = prepare(); try {
    const shell = p.e.shell(), m = p.e.modules()[0];
    for (const [wall_id, angle] of [['w_left', 0], ['w_right', 180], ['w_facade', 270], ['w_rear', 90]] as const) {
      const i = snap({ id: 'a', module_id: m.id, x: 0, y: 0, rot_deg: 0, height_override_mm: null, snap: { wall_id, along_mm: 1000, wall_gap_mm: 20 } }, m, shell);
      expect(i.rot_deg).toBe(angle); expect(footprint(i, m)).toHaveLength(5);
    }
    expect(sat(rect(0, 0, 100, 100), rect(100, 0, 100, 100))).toBe(false);
    expect(sat(rect(0, 0, 100, 100), rect(99, 0, 100, 100))).toBe(true);
  } finally { p.cleanup(); }
});
it('connects around an island with one 1250 mm branch but rejects two 1000 mm branches', () => {
  const p = prepare(); try {
    const shell: Shell = { ...p.e.shell(), interior_polygon: rect(0, 0, 10000, 3000), obstacles: [], openings: [], entry_corridor_anchor: [1000, 1500], circulation_targets: [{ id: 'rear', segment: [[9000, 1400], [9000, 1600]], tier: 'main' }] };
    const m: Module = { ...p.e.modules()[0], id: 'island', anchor: 'back_left', category: 'island', dimensions_mm: { width: 2000, depth: 1000, height: 1000 } };
    const plan: Floorplan = { bound_shell_sha256: shell.shell_sha256, partitions: [], instances: [{ id: 'island', module_id: m.id, x: 4000, y: 1000, rot_deg: 0, height_override_mm: null }] };
    expect(circulation(shell, plan, [m], p.e.project()).some(d => d.tier === 'main')).toBe(true);
    plan.instances[0].y = 750;
    const result = circulation(shell, plan, [m], p.e.project());
    expect(result).toHaveLength(0);
  } finally { p.cleanup(); }
});
