import type { Shell, Module, Instance, Floorplan, Project, Elevation, Point, Polygon, Diagnostic } from './schemas.ts';
import { footprint, transform, rect, intersect, difference, union, offset, totalArea, contains, signedArea, simple, obstaclePolygons, close } from './geometry.ts';
import { round } from './hash.ts';

export function sat(a: Polygon, b: Polygon): boolean {
  for (const p of [a, b]) for (let i = 0; i < p.length - 1; i++) {
    const axis: Point = [-(p[i + 1][1] - p[i][1]), p[i + 1][0] - p[i][0]];
    const pa = a.map(v => v[0] * axis[0] + v[1] * axis[1]), pb = b.map(v => v[0] * axis[0] + v[1] * axis[1]);
    if (Math.max(...pa) <= Math.min(...pb) + 1e-6 || Math.max(...pb) <= Math.min(...pa) + 1e-6) return false;
  }
  return true;
}
export function clearances(i: Instance, m: Module): Polygon[] {
  const { width: w, depth: d } = m.dimensions_mm, c = m.clearances_mm;
  const shapes = m.clearance_mode === 'inflated_obb' ? difference([rect(-c.left, -c.back, w + c.left + c.right, d + c.back + c.front)], [rect(0, 0, w, d)]) : [c.front ? rect(0, d, w, c.front) : null, c.back ? rect(0, -c.back, w, c.back) : null, c.left ? rect(-c.left, 0, c.left, d) : null, c.right ? rect(w, 0, c.right, d) : null].filter((p): p is Polygon => p !== null);
  return shapes.map(p => p.map(v => transform(v, i, m)));
}
export function doorSweeps(shell: Shell): { id: string; polygon: Polygon }[] {
  return shell.openings.filter(o => o.kind === 'door' && o.swing).map(o => {
    const w = shell.walls.find(w => w.id === o.wall_id)!, [nx, ny] = w.inward_normal, tx = ny, ty = -nx;
    const hingeEnd = o.swing!.hinge === 'end', along = o.offset_mm + (hingeEnd ? o.width_mm : 0), direction = o.swing!.direction === 'inward' ? 1 : -1;
    const hinge: Point = [w.start[0] + tx * along, w.start[1] + ty * along];
    const points: Point[] = [hinge];
    for (let step = 0; step <= 90; step++) { const theta = step / 90 * o.swing!.angle_deg * Math.PI / 180; points.push([hinge[0] + (hingeEnd ? -1 : 1) * tx * Math.cos(theta) * o.width_mm + nx * direction * Math.sin(theta) * o.width_mm, hinge[1] + (hingeEnd ? -1 : 1) * ty * Math.cos(theta) * o.width_mm + ny * direction * Math.sin(theta) * o.width_mm]); }
    return { id: o.id, polygon: close(points) };
  });
}
export function vertical(shell: Shell, plan: Floorplan, modules: Module[], project: Project, elevation?: Elevation): Diagnostic[] {
  const diagnostics: Diagnostic[] = [];
  for (const i of plan.instances) {
    const m = modules.find(m => m.id === i.module_id); if (!m) continue;
    const height = elevation?.overrides.find(o => o.id === i.id)?.height_mm ?? i.height_override_mm ?? m.dimensions_mm.height;
    const range = m.height_constraints.parametric_height;
    if (range && (height < range.min_mm || height > range.max_mm)) diagnostics.push({ code: 'height_range', message: `${i.id}: height outside module range`, ids: [i.id], height_mm: height, range });
    const f = footprint(i, m);
    for (const zone of shell.ceiling_zones) {
      const clipped = intersect([f], [zone.polygon]); if (totalArea(clipped) <= 0.001) continue;
      const zmin = Math.min(...clipped.flatMap(p => p.map(([x, y]) => zone.plane.a * x + zone.plane.b * y + zone.plane.c)));
      const plenum = zone.plenum_reserve_override_mm ?? project.rules.default_plenum_reserve_mm;
      const max = zmin - plenum - m.height_constraints.top_service_gap_mm;
      if (height > max + 0.001 || zmin < m.height_constraints.min_ceiling_mm) diagnostics.push({ code: 'vertical_clearance', message: `${i.id}: exceeds ceiling/service clearance in ${zone.id}`, ids: [i.id, zone.id], Z_min_mm: round(zmin), H_max_mm: round(max), effective_height_mm: height, plenum_mm: plenum, top_service_gap_mm: m.height_constraints.top_service_gap_mm, polygons: clipped });
    }
  }
  for (const a of elevation?.annotations ?? []) {
    const w = shell.walls.find(w => w.id === a.wall_id);
    if (!w) { diagnostics.push({ code: 'unknown_wall', message: `${a.id}: wall missing`, ids: [a.id] }); continue; }
    const length = Math.hypot(w.end[0] - w.start[0], w.end[1] - w.start[1]);
    if (a.along_mm + a.width_mm > length || a.z_max <= a.z_min) diagnostics.push({ code: 'annotation_bounds', message: `${a.id}: invalid elevation bounds`, ids: [a.id] });
    const tx = w.inward_normal[1], ty = -w.inward_normal[0];
    const at = (d: number): Point => [w.start[0] + tx * d, w.start[1] + ty * d];
    const points = [at(a.along_mm), at(a.along_mm + a.width_mm)];
    for (const zone of shell.ceiling_zones) {
      const inside = points.filter(p => contains(zone.polygon, p));
      // Include zone vertices projected on the wall for a crossing ceiling boundary.
      for (const p of zone.polygon) { const d = (p[0] - w.start[0]) * tx + (p[1] - w.start[1]) * ty; if (d >= a.along_mm && d <= a.along_mm + a.width_mm && Math.abs((p[0] - w.start[0]) * w.inward_normal[0] + (p[1] - w.start[1]) * w.inward_normal[1]) < 0.01) inside.push(p); }
      if (inside.length && a.z_max > Math.min(...inside.map(([x, y]) => zone.plane.a * x + zone.plane.b * y + zone.plane.c)) - (zone.plenum_reserve_override_mm ?? project.rules.default_plenum_reserve_mm)) diagnostics.push({ code: 'annotation_vertical', message: `${a.id}: exceeds ceiling/plenum datum`, ids: [a.id, zone.id] });
    }
    if (a.kind === 'ac_keepout') for (const i of plan.instances) {
      const m = modules.find(m => m.id === i.module_id); if (!m) continue;
      const d = footprint(i, m).map(p => (p[0] - w.start[0]) * tx + (p[1] - w.start[1]) * ty);
      const h = elevation?.overrides.find(o => o.id === i.id)?.height_mm ?? i.height_override_mm ?? m.dimensions_mm.height;
      if (Math.min(...d) < a.along_mm + a.width_mm && Math.max(...d) > a.along_mm && h > a.z_min) diagnostics.push({ code: 'ac_keepout', message: `${i.id}: crosses AC keep-out`, ids: [i.id, a.id] });
    }
  }
  return diagnostics;
}
function inRegion(paths: Polygon[], p: Point): boolean {
  return paths.reduce((sum, path) => sum + (contains(path, p) ? Math.sign(signedArea(path)) : 0), 0) > 0;
}
function spine(core: Polygon[], anchor: Point): Polygon[] {
  const outer = core.filter(p => signedArea(p) > 0 && contains(p, anchor)).sort((a, b) => totalArea([a]) - totalArea([b]))[0];
  if (!outer) return [];
  return [outer, ...core.filter(p => signedArea(p) < 0 && contains(outer, p[0]))];
}
function hull(points: Point[]): Polygon {
  const sorted = [...points].sort((a, b) => a[0] - b[0] || a[1] - b[1]);
  const cross = (a: Point, b: Point, c: Point) => (b[0] - a[0]) * (c[1] - a[1]) - (b[1] - a[1]) * (c[0] - a[0]);
  const half = (p: Point[]) => { const result: Point[] = []; for (const v of p) { while (result.length >= 2 && cross(result.at(-2)!, result.at(-1)!, v) <= 0) result.pop(); result.push(v); } return result.slice(0, -1); };
  return close([...half(sorted), ...half(sorted.toReversed())]);
}
function reaches(core: Polygon[], target: [Point, Point], radius: number, free: Polygon[]): boolean {
  if (!core.length) return false;
  const middle: Point = [(target[0][0] + target[1][0]) / 2, (target[0][1] + target[1][1]) / 2];
  const candidates: Point[] = inRegion(core, middle) ? [middle] : [];
  for (const ring of core) for (let i = 0; i < ring.length - 1; i++) {
    const [a, b] = [ring[i], ring[i + 1]], dx = b[0] - a[0], dy = b[1] - a[1], length2 = dx * dx + dy * dy;
    for (const p of [middle, ...target]) { const t = Math.max(0, Math.min(1, ((p[0] - a[0]) * dx + (p[1] - a[1]) * dy) / length2)); candidates.push([a[0] + dx * t, a[1] + dy * t]); }
    const f = (p: Point) => Math.hypot(p[0] - target[0][0], p[1] - target[0][1]) ** 2 - Math.hypot(p[0] - target[1][0], p[1] - target[1][1]) ** 2;
    const fa = f(a), fb = f(b); if (fa * fb < 0) { const t = fa / (fa - fb); candidates.push([a[0] + dx * t, a[1] + dy * t]); }
  }
  return candidates.some(p => target.every(t => Math.hypot(t[0] - p[0], t[1] - p[1]) <= radius + 0.002) && totalArea(difference([hull([...target, p])], free)) <= 0.001);
}
export function circulation(shell: Shell, plan: Floorplan, modules: Module[], project: Project): Diagnostic[] {
  const solids = [...obstaclePolygons(shell).map(o => o.polygon), ...plan.partitions.map(p => p.polygon), ...plan.instances.flatMap(i => { const m = modules.find(m => m.id === i.module_id); return m ? [footprint(i, m)] : []; }), ...doorSweeps(shell).map(o => o.polygon)];
  const free = difference([shell.interior_polygon], union(solids));
  const targets = [...shell.circulation_targets];
  for (const i of plan.instances) {
    const m = modules.find(m => m.id === i.module_id); if (!m) continue;
    const { width, depth } = m.dimensions_mm;
    // A central 300 mm destination segment; the full facade of a wide rack is not a single endpoint.
    const half = Math.min(150, width / 2);
    targets.push({ id: i.id, segment: [transform([width / 2 - half, depth + 150], i, m), transform([width / 2 + half, depth + 150], i, m)], tier: m.category === 'pos' || m.category === 'fitting' ? 'main' : 'secondary' });
  }
  const diagnostics: Diagnostic[] = [];
  for (const [tier, width] of [['main', project.rules.main_aisle_min_mm], ['secondary', project.rules.secondary_aisle_min_mm]] as const) {
    const core = offset(free, -width / 2), component = spine(core, shell.entry_corridor_anchor);
    if (!component.length || !inRegion(component, shell.entry_corridor_anchor)) { diagnostics.push({ code: 'circulation', message: `Entry corridor anchor is outside the ${tier} core`, tier, width_mm: width, polygons: core }); continue; }
    for (const t of targets.filter(t => tier === 'secondary' || t.tier === 'main')) if (!reaches(component, t.segment, width / 2, free)) diagnostics.push({ code: 'circulation', message: `${t.id}: inaccessible from ${tier} spine`, ids: [t.id], tier, width_mm: width, target_segment: t.segment, polygons: core });
  }
  return diagnostics;
}
export function validate(shell: Shell, plan: Floorplan, modules: Module[], project: Project, elevation?: Elevation): Diagnostic[] {
  const diagnostics: Diagnostic[] = [];
  for (const partition of plan.partitions) if (!simple(partition.polygon) || totalArea(difference([partition.polygon], [shell.interior_polygon])) > 0.001) diagnostics.push({ code: 'out_of_shell', message: `${partition.id}: partition must be simple and inside the shell`, ids: [partition.id] });
  for (const opening of shell.openings) if (opening.kind === 'door' && opening.width_mm < project.rules.door_clearance_min_mm) diagnostics.push({ code: 'clearance_violations', message: `${opening.id}: door clear width is below the project minimum`, ids: [opening.id], width_mm: opening.width_mm, required_mm: project.rules.door_clearance_min_mm });
  const solids = obstaclePolygons(shell).concat(plan.partitions.map(p => ({ id: p.id, polygon: p.polygon, height: p.height_mm })));
  const placed = plan.instances.flatMap(i => {
    const m = modules.find(m => m.id === i.module_id);
    if (!m) { diagnostics.push({ code: 'unknown_module', message: `${i.id}: module missing`, ids: [i.id] }); return []; }
    return [{ id: i.id, polygon: footprint(i, m), instance: i, module: m }];
  });
  if (new Set(plan.instances.map(i => i.id)).size !== plan.instances.length) diagnostics.push({ code: 'duplicate_instance', message: 'Instance IDs must be unique' });
  for (const p of placed) {
    if (p.instance.stale_invalid) diagnostics.push({ code: 'stale_invalid', message: `${p.id}: unresolved wall host`, ids: [p.id] });
    if (totalArea(difference([p.polygon], [shell.interior_polygon])) > 0.001) diagnostics.push({ code: 'out_of_shell', message: `${p.id}: footprint outside shell`, ids: [p.id], polygons: [p.polygon] });
    for (const o of [...solids, ...placed.filter(o => o.id !== p.id && o.id > p.id)]) if (totalArea(intersect([p.polygon], [o.polygon])) > 0.001) diagnostics.push({ code: 'hard_collisions', message: `${p.id} overlaps ${o.id}`, ids: [p.id, o.id], polygons: [p.polygon, o.polygon] });
    const envelopes = clearances(p.instance, p.module);
    if (totalArea(difference(envelopes, [shell.interior_polygon])) > 0.001) diagnostics.push({ code: 'clearance_violations', message: `${p.id}: access envelope outside shell`, ids: [p.id], polygons: envelopes });
    for (const o of [...solids, ...placed.filter(o => o.id !== p.id)]) if (totalArea(intersect(envelopes, [o.polygon])) > 0.001) diagnostics.push({ code: 'clearance_violations', message: `${p.id}: access blocked by ${o.id}`, ids: [p.id, o.id], polygons: envelopes });
    for (const o of [...solids.filter(o => o.clearance).map(o => ({ id: o.id, polygon: o.clearance! })), ...doorSweeps(shell)]) if (totalArea(intersect([p.polygon], [o.polygon])) > 0.001) diagnostics.push({ code: 'clearance_violations', message: `${p.id}: blocks ${o.id} access/swing`, ids: [p.id, o.id], polygons: [o.polygon] });
  }
  return [...diagnostics, ...vertical(shell, plan, modules, project, elevation), ...circulation(shell, plan, modules, project)];
}
