import { z } from 'zod';

export const num = z.number().finite();
export const positive = num.positive();
export const nonnegative = num.nonnegative();
export const id = z.string().regex(/^[A-Za-z0-9][A-Za-z0-9_-]*$/);
export const point = z.tuple([num, num]);
export const polygon = z.array(point).min(4);
export const phaseNames = ['survey', 'modules', 'floorplan', 'elevations', 'model3d'] as const;
export const phaseSchema = z.object({ id, status: z.enum(['pending', 'active', 'completed', 'stale']), depends_on: z.array(id) });
export const projectSchema = z.object({
  name: z.string().min(1), units: z.literal('mm'), scopes: z.array(id).min(1), active_scope: id,
  ifc_epoch_unix: nonnegative.int(), project_namespace: z.uuid(),
  rules: z.object({ main_aisle_min_mm: positive, secondary_aisle_min_mm: positive, door_clearance_min_mm: positive, default_plenum_reserve_mm: nonnegative, wall_snap_gap_mm: nonnegative, tolerance_mm: nonnegative }),
  decisions_log: z.array(z.object({ ts: z.iso.datetime(), phase: z.string(), note: z.string() })),
});
export const assumptionSchema = z.object({
  id, param: z.string().min(1), axis: z.enum(['X', 'Y', 'Z', 'XY', 'none']), datum_ref: z.string().min(1), target_ref: z.string().min(1),
  value: num, unit: z.enum(['mm', 'deg', 'ratio']), rationale: z.string().min(1), approved_by: z.string().min(1), approved_at_iso: z.iso.datetime(), verify_on_site: z.literal(true),
});
export const recordSchema = z.object({
  id, axis: z.enum(['X', 'Y', 'Z', 'XY', 'X|Y']), kind: z.string().min(1),
  value_mm: num.optional(), size_mm: z.tuple([positive, positive]).optional(), station_x_mm: num.nullable().optional(),
  status: z.enum(['verified', 'unlocated', 'conflict', 'unmapped', 'assumed', 'superseded']),
  source_ref: z.string().min(1), raw_text: z.string(), note: z.string().optional(), conflict_group: z.string().optional(),
  readings: z.array(z.object({ value_mm: num, source_ref: z.string(), raw_text: z.string() })).optional(),
  assumption_ids: z.array(id).optional(),
});
export const surveySchema = z.object({ records: z.array(recordSchema), assumptions: z.array(assumptionSchema), fixture_kind: z.enum(['real', 'synthetic']).optional() });
export type Expr = number | { ref: string; field?: string } | { assumption: string } | { op: 'add' | 'sub' | 'mul' | 'div'; args: Expr[] };
export const exprSchema: z.ZodType<Expr> = z.lazy(() => z.union([num, z.object({ ref: id, field: z.string().optional() }), z.object({ assumption: id }), z.object({ op: z.enum(['add', 'sub', 'mul', 'div']), args: z.array(exprSchema).min(2) })]));
export const skeletonSchema = z.object({ geometry: z.record(z.string(), z.unknown()), constraints: z.array(z.object({ id, left: exprSchema, right: exprSchema, rationale: z.string().optional() })).default([]) });
export const wallSchema = z.object({ id, side: z.enum(['left', 'right', 'facade', 'rear', 'other']), start: point, end: point, thickness_mm: positive, structural: z.boolean(), inward_normal: point });
export const openingSchema = z.object({ id, wall_id: id, kind: z.enum(['door', 'window', 'opening']), offset_mm: nonnegative, width_mm: positive, sill_z_mm: nonnegative, head_z_mm: positive, swing: z.object({ direction: z.enum(['inward', 'outward']), hinge: z.enum(['start', 'end']), angle_deg: num.min(0).max(180) }).optional() });
export const obstacleSchema = z.discriminatedUnion('kind', [
  z.object({ id, kind: z.literal('service_cabinet'), wall_id: id, offset_mm: nonnegative, width_mm: positive, depth_mm: positive, height_mm: positive, front_clearance_mm: nonnegative }),
  z.object({ id, kind: z.literal('column'), min_corner: point, size_mm: z.tuple([positive, positive]), rot_deg: num, height_mm: positive }),
  z.object({ id, kind: z.literal('stair_zone'), polygon, access_sides: z.array(z.string()), height_mm: positive, risers: positive.int() }),
  z.object({ id, kind: z.literal('enclosed_block'), polygon, height_mm: positive }),
]);
export const ceilingSchema = z.object({ id, polygon, clear_height_mm: positive, plane: z.object({ a: num, b: num, c: num }), plenum_reserve_override_mm: nonnegative.nullable() });
export const targetSchema = z.object({ id, segment: z.tuple([point, point]), tier: z.enum(['main', 'secondary']) });
export const shellSchema = z.object({
  shell_rev: positive.int(), shell_sha256: z.string(), source_survey_sha256: z.string(), source_skeleton_sha256: z.string(),
  interior_polygon: polygon, walls: z.array(wallSchema).min(3), openings: z.array(openingSchema), obstacles: z.array(obstacleSchema), ceiling_zones: z.array(ceilingSchema).min(1),
  entry_corridor_anchor: point, circulation_targets: z.array(targetSchema),
});
export const moduleSchema = z.object({
  id, category: z.string(), ifc_class: z.enum(['IfcFurnitureType', 'IfcDuctSegment', 'IfcAirTerminal']),
  anchor: z.enum(['back_left', 'back_center', 'center']), dimensions_mm: z.object({ width: positive, depth: positive, height: positive }),
  height_constraints: z.object({ min_ceiling_mm: positive, top_service_gap_mm: nonnegative, parametric_height: z.object({ min_mm: positive, max_mm: positive }).optional() }),
  clearance_mode: z.enum(['edge_strips', 'inflated_obb']), clearances_mm: z.object({ front: nonnegative, back: nonnegative, left: nonnegative, right: nonnegative }),
  vertical_features: z.array(z.object({ type: z.string(), z_min: nonnegative, z_max: positive })), materials: z.record(z.string(), z.string()), module_sha256: z.string().optional(), provenance: z.string().optional(),
}).superRefine((m, ctx) => {
  const range = m.height_constraints.parametric_height;
  if (range && (range.min_mm > range.max_mm || m.dimensions_mm.height < range.min_mm || m.dimensions_mm.height > range.max_mm)) ctx.addIssue({ code: 'custom', message: 'Invalid parametric height range' });
  for (const f of m.vertical_features) if (f.z_min >= f.z_max || f.z_max > m.dimensions_mm.height) ctx.addIssue({ code: 'custom', message: 'Vertical feature outside module height' });
});
export const instanceSchema = z.object({ id, module_id: id, x: num, y: num, rot_deg: num, height_override_mm: positive.nullable().default(null), snap: z.object({ wall_id: id, along_mm: nonnegative, wall_gap_mm: nonnegative }).optional(), stale_invalid: z.boolean().optional() });
export const floorplanSchema = z.object({ bound_shell_sha256: z.string(), instances: z.array(instanceSchema), partitions: z.array(z.object({ id, polygon, height_mm: positive })).default([]) });
export const annotationSchema = z.object({ id, wall_id: id, kind: z.enum(['signage', 'mirror', 'ac_keepout', 'datum']), along_mm: nonnegative, width_mm: positive, z_min: nonnegative, z_max: positive, text: z.string().optional() });
export const elevationSchema = z.object({ bound_floorplan_sha256: z.string(), overrides: z.array(z.object({ id, height_mm: positive })), annotations: z.array(annotationSchema) });
export const hvacSchema = z.object({ bound_shell_sha256: z.string(), bound_floorplan_sha256: z.string(), instances: z.array(instanceSchema.extend({ z_mm: nonnegative })) });
export type Point = z.infer<typeof point>;
export type Polygon = Point[];
export type Project = z.infer<typeof projectSchema>;
export type Survey = z.infer<typeof surveySchema>;
export type Shell = z.infer<typeof shellSchema>;
export type Module = z.infer<typeof moduleSchema>;
export type Instance = z.infer<typeof instanceSchema>;
export type Floorplan = z.infer<typeof floorplanSchema>;
export type Elevation = z.infer<typeof elevationSchema>;
export type Diagnostic = { code: string; message: string; ids?: string[]; [key: string]: unknown };
