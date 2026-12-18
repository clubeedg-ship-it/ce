import { surveySchema, skeletonSchema, shellSchema, type Survey, type Expr, type Shell, type Diagnostic } from './schemas.ts';
import { sha256, canonical } from './hash.ts';
import { DomainError } from './errors.ts';
import { simple, signedArea, difference, intersect, union, totalArea, obstaclePolygons } from './geometry.ts';

export function gaps(survey: Survey): Diagnostic[] {
  const result: Diagnostic[] = [];
  const seen = new Set<string>();
  for (const a of survey.assumptions) { if (seen.has(a.id)) result.push({ code: 'duplicate_assumption', message: `Duplicate ${a.id}` }); seen.add(a.id); }
  seen.clear();
  for (const r of survey.records) {
    if (seen.has(r.id)) result.push({ code: 'duplicate_record', message: `Duplicate ${r.id}` }); seen.add(r.id);
    if (r.status === 'superseded') continue;
    if (r.status === 'assumed') {
      const approved = (r.assumption_ids ?? []).map(a => survey.assumptions.find(v => v.id === a && v.target_ref === r.id));
      if (!approved.length || approved.some(v => !v)) result.push({ code: 'unsigned_assumption', message: `${r.id}: missing per-parameter sign-off`, ids: [r.id] });
      if (r.station_x_mm === null && !approved.some(a => a?.param === 'station_x_mm')) result.push({ code: 'unlocated', message: `${r.id}: station has no sign-off`, ids: [r.id] });
    } else if (r.status !== 'verified' || r.station_x_mm === null) result.push({ code: r.status === 'verified' ? 'unlocated' : r.status, message: `${r.id}: ${r.note ?? r.kind}`, ids: [r.id], readings: r.readings });
  }
  return result;
}
export function solve(surveyInput: unknown, skeletonInput: unknown, tolerance: number, old?: Shell): Shell {
  const survey = surveySchema.parse(surveyInput), skeleton = skeletonSchema.parse(skeletonInput);
  const diagnostics = gaps(survey), unconstrained: string[] = [];
  function expression(expr: Expr, path: string): number {
    if (typeof expr === 'number') {
      // Only frame constants are implicit. Every physical nonzero dimension needs provenance.
      if (![0, 1, -1].includes(expr)) unconstrained.push(path);
      return expr;
    }
    if ('assumption' in expr) {
      const a = survey.assumptions.find(a => a.id === expr.assumption);
      if (!a) { unconstrained.push(path); return 0; } return a.value;
    }
    if ('ref' in expr) {
      const r = survey.records.find(r => r.id === expr.ref);
      const field = expr.field ?? 'value_mm';
      if (!r || !['verified', 'assumed'].includes(r.status)) { unconstrained.push(path); return 0; }
      const a = survey.assumptions.find(a => r.assumption_ids?.includes(a.id) && a.param === field && a.target_ref === r.id);
      const value = a?.value ?? field.split('.').reduce((value: any, key) => value && Object.hasOwn(value, key) ? value[key] : undefined, r);
      if (typeof value !== 'number' || !Number.isFinite(value)) { unconstrained.push(path); return 0; } return value;
    }
    const values = expr.args.map((v, i) => expression(v, `${path}.${i}`));
    const value = values.slice(1).reduce((a, b) => expr.op === 'add' ? a + b : expr.op === 'sub' ? a - b : expr.op === 'mul' ? a * b : a / b, values[0]);
    if (!Number.isFinite(value)) { unconstrained.push(path); return 0; } return value;
  }
  function resolve(value: any, path: string): any {
    if (value === null) { unconstrained.push(path); return 0; }
    if (typeof value === 'number' || (value && typeof value === 'object' && ('ref' in value || 'assumption' in value || 'op' in value))) return expression(value, path);
    if (Array.isArray(value)) return value.map((v, i) => resolve(v, `${path}[${i}]`));
    if (value && typeof value === 'object') return Object.fromEntries(Object.entries(value).map(([k, v]) => [k, k === 'plenum_reserve_override_mm' && v === null ? null : resolve(v, `${path}.${k}`)]));
    return value;
  }
  const geometry = resolve(skeleton.geometry, 'geometry');
  for (const c of skeleton.constraints) {
    const left = expression(c.left, c.id + '.left'), right = expression(c.right, c.id + '.right');
    if (Math.abs(left - right) > tolerance) diagnostics.push({ code: 'constraint_residual', message: `${c.id}: spans disagree`, ids: [c.id], residual_mm: left - right, tolerance_mm: tolerance });
  }
  if (unconstrained.length) diagnostics.push({ code: 'unconstrained_dofs', message: 'Geometry has unbound parameters', unconstrained_dofs: unconstrained });
  if (diagnostics.length) throw new DomainError(diagnostics);
  const hash = sha256(geometry);
  const shell = shellSchema.parse(canonical({ ...geometry, shell_rev: old && old.shell_sha256 === hash ? old.shell_rev : (old?.shell_rev ?? 0) + 1, shell_sha256: hash, source_survey_sha256: sha256(survey), source_skeleton_sha256: sha256(skeleton) }));
  const fail = (code: string, message: string, ids?: string[]) => diagnostics.push({ code, message, ids });
  if (!simple(shell.interior_polygon) || signedArea(shell.interior_polygon) <= 0) fail('invalid_boundary', 'Interior polygon must be simple, closed, and CCW');
  for (const objects of [shell.walls, shell.openings, shell.obstacles, shell.ceiling_zones, shell.circulation_targets]) if (new Set(objects.map(o => o.id)).size !== objects.length) fail('duplicate_geometry_id', 'Geometry IDs must be unique within each collection');
  for (const wall of shell.walls) {
    const dx = wall.end[0] - wall.start[0], dy = wall.end[1] - wall.start[1], length = Math.hypot(dx, dy);
    if (!length || Math.hypot(wall.inward_normal[0] + dy / length, wall.inward_normal[1] - dx / length) > 0.002) fail('invalid_normal', 'Wall normal must be the inward unit normal of its CCW edge', [wall.id]);
    if (!shell.interior_polygon.slice(0, -1).some((p, i) => p[0] === wall.start[0] && p[1] === wall.start[1] && shell.interior_polygon[i + 1][0] === wall.end[0] && shell.interior_polygon[i + 1][1] === wall.end[1])) fail('wall_boundary_mismatch', 'Wall must match a CCW clear-boundary edge', [wall.id]);
  }
  if (shell.walls.length !== shell.interior_polygon.length - 1) fail('missing_wall', 'Every boundary edge needs one wall');
  for (const opening of shell.openings) {
    const wall = shell.walls.find(w => w.id === opening.wall_id);
    if (!wall || opening.offset_mm + opening.width_mm > Math.hypot(wall.end[0] - wall.start[0], wall.end[1] - wall.start[1]) || opening.head_z_mm <= opening.sill_z_mm) fail('opening_out_of_host', 'Opening must fit its host wall', [opening.id]);
  }
  for (const zone of shell.ceiling_zones) {
    if (!simple(zone.polygon) || signedArea(zone.polygon) <= 0) fail('invalid_ceiling_polygon', 'Ceiling polygon must be simple and CCW', [zone.id]);
    const min = Math.min(...zone.polygon.map(([x, y]) => zone.plane.a * x + zone.plane.b * y + zone.plane.c));
    if (Math.abs(min - zone.clear_height_mm) > 1 || min <= 0) fail('ceiling_minimum', 'Clear height must equal the minimum plane height within 1 mm', [zone.id]);
    if (totalArea(difference([zone.polygon], [shell.interior_polygon])) >= 1) fail('ceiling_outside', 'Ceiling extends outside the shell', [zone.id]);
  }
  for (let i = 0; i < shell.ceiling_zones.length; i++) for (let j = i + 1; j < shell.ceiling_zones.length; j++) if (totalArea(intersect([shell.ceiling_zones[i].polygon], [shell.ceiling_zones[j].polygon])) > 0.001) fail('ceiling_overlap', 'Ceiling zones overlap', [shell.ceiling_zones[i].id, shell.ceiling_zones[j].id]);
  if (totalArea(difference([shell.interior_polygon], union(shell.ceiling_zones.map(z => z.polygon)))) >= 1) fail('ceiling_uncovered', 'Ceiling zones must cover the entire shell');
  if (!diagnostics.some(d => d.code === 'invalid_normal')) {
    try { for (const o of obstaclePolygons(shell)) {
      if (!simple(o.polygon) || totalArea(difference([o.polygon], [shell.interior_polygon])) > 0.001) fail('obstacle_outside', 'Obstacle must lie inside the shell', [o.id]);
      if (shell.obstacles.find(v => v.id === o.id)?.kind === 'stair_zone') {
        const xs = o.polygon.map(p => p[0]), ys = o.polygon.map(p => p[1]);
        if (o.polygon.length !== 5 || Math.abs(totalArea([o.polygon]) - (Math.max(...xs) - Math.min(...xs)) * (Math.max(...ys) - Math.min(...ys))) > 0.001) fail('unsupported_stair_topology', 'This release requires an axis-aligned rectangular straight stair zone', [o.id]);
      }
    } }
    catch (e) { fail('obstacle_host', String(e)); }
  }
  if (diagnostics.length) throw new DomainError(diagnostics);
  return shell;
}
