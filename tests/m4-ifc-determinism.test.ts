import fs from 'node:fs';
import path from 'node:path';
import { setTimeout } from 'node:timers/promises';
import { it, expect } from 'vitest';
import { project, fixture } from './helpers.ts';
import { ifcGuid, json } from '../packages/core/src/hash.ts';
import { verifyIfc } from '../packages/core/src/ifc/compile.ts';
it('builds actual IFC4 with mm units, stable logical GUIDs and SDK completeness/IDS checks', async () => {
  const p = project(true); try {
    p.run('phase', 'complete', ['survey']);
    p.run('module', 'define', [fixture('modules-actual-couture', 'MOD-BAY-GARMENT-1200.json')]); p.run('phase', 'complete', ['modules']);
    const instance = path.join(p.root, 'instance.json'); fs.writeFileSync(instance, json({ id: 'bay', module_id: p.e.modules()[0].id, x: 1000, y: 20, rot_deg: 0 }));
    p.run('plan', 'place', [instance]); p.run('phase', 'complete', ['floorplan']); p.run('elev', 'sync'); p.run('phase', 'complete', ['elevations']);
    const first = await p.e.store.withLock(() => p.e.build({ 'validate-ids': true }));
    expect(first.data.verification.completeness).toBe('complete');
    const content = fs.readFileSync(path.join(p.root, 'model/shop.ifc'), 'utf8');
    for (const text of ['.MILLI.,.METRE.', 'IFCFURNITURETYPE(', 'IFCFURNITURE(', 'IFCSTAIRFLIGHT(', 'IFCOPENINGELEMENT(', 'Pset_CE_Instance']) expect(content).toContain(text);
    expect(content).toContain(ifcGuid(p.e.project().project_namespace, 'inst:bay'));
    const svg = fs.readFileSync(path.join(p.root, 'drawings/floorplan.svg'), 'utf8');
    await setTimeout(2100); await p.e.store.withLock(() => p.e.build({}));
    expect(fs.readFileSync(path.join(p.root, 'model/shop.ifc'), 'utf8')).toBe(content);
    expect(fs.readFileSync(path.join(p.root, 'drawings/floorplan.svg'), 'utf8')).toBe(svg);
    p.run('phase', 'complete', ['model3d']);
    // The IDS rule must detect a missing property, rather than passing an empty applicability set.
    await expect(verifyIfc(content.replace("'instance_id'", "'broken_identity'"), true)).rejects.toThrow(/IDS/);
  } finally { p.cleanup(); }
});
