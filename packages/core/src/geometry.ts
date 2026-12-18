import { differenceD, intersectD, unionD, inflatePathsD, FillRule, JoinType, EndType, pointInPolygonD, PointInPolygonResult } from 'clipper2-ts';
import type { Polygon, Point, Shell, Instance, Module } from './schemas.ts';
import { round } from './hash.ts';

export const pathD = (p: Polygon) => p.slice(0, -1).map(([x, y]) => ({ x, y }));
export const close = (p: Point[]): Polygon => p.length && (p[0][0] !== p.at(-1)![0] || p[0][1] !== p.at(-1)![1]) ? [...p, p[0]] : p;
export const fromD = (paths: { x: number; y: number }[][]): Polygon[] => paths.map(p => close(p.map(v => [round(v.x), round(v.y)])));
export const signedArea = (p: Polygon) => p.slice(0, -1).reduce((a, v, i) => a + v[0] * p[i + 1][1] - p[i + 1][0] * v[1], 0) / 2;
export const area = (p: Polygon) => Math.abs(signedArea(p));
export const intersect = (a: Polygon[], b: Polygon[]) => fromD(intersectD(a.map(pathD), b.map(pathD), FillRule.NonZero, 3));
export const difference = (a: Polygon[], b: Polygon[]) => fromD(differenceD(a.map(pathD), b.map(pathD), FillRule.NonZero, 3));
export const union = (a: Polygon[]) => fromD(unionD(a.map(pathD), FillRule.NonZero, 3));
export const offset = (a: Polygon[], delta: number) => fromD(inflatePathsD(a.map(pathD), delta, JoinType.Round, EndType.Polygon, 2, 3, 0.05));
export const totalArea = (polys: Polygon[]) => Math.abs(polys.reduce((sum, p) => sum + signedArea(p), 0));
export const contains = (poly: Polygon, p: Point) => pointInPolygonD({ x: p[0], y: p[1] }, pathD(poly), 3) !== PointInPolygonResult.IsOutside;
export const rect = (x: number, y: number, width: number, depth: number): Polygon => close([[x, y], [x + width, y], [x + width, y + depth], [x, y + depth]]);
export function simple(poly: Polygon): boolean {
  if (poly.length < 4 || poly[0][0] !== poly.at(-1)![0] || poly[0][1] !== poly.at(-1)![1]) return false;
  const orient = (a: Point, b: Point, c: Point) => (b[0] - a[0]) * (c[1] - a[1]) - (b[1] - a[1]) * (c[0] - a[0]);
  const on = (a: Point, b: Point, c: Point) => Math.abs(orient(a, b, c)) < 1e-8 && c[0] >= Math.min(a[0], b[0]) && c[0] <= Math.max(a[0], b[0]) && c[1] >= Math.min(a[1], b[1]) && c[1] <= Math.max(a[1], b[1]);
  for (let i = 0; i < poly.length - 1; i++) {
    if (poly[i][0] === poly[i + 1][0] && poly[i][1] === poly[i + 1][1]) return false;
    for (let j = i + 1; j < poly.length - 1; j++) {
      if (j === i + 1 || (i === 0 && j === poly.length - 2)) continue;
      const [a, b, c, d] = [poly[i], poly[i + 1], poly[j], poly[j + 1]];
      const [u, v, w, t] = [orient(a, b, c), orient(a, b, d), orient(c, d, a), orient(c, d, b)];
      if ((u * v < 0 && w * t < 0) || on(a, b, c) || on(a, b, d) || on(c, d, a) || on(c, d, b)) return false;
    }
  }
  return true;
}
export const anchor = (m: Module): Point => m.anchor === 'center' ? [m.dimensions_mm.width / 2, m.dimensions_mm.depth / 2] : m.anchor === 'back_center' ? [m.dimensions_mm.width / 2, 0] : [0, 0];
export function transform(p: Point, instance: Instance, m: Module): Point {
  const a = anchor(m), angle = instance.rot_deg * Math.PI / 180;
  const x = p[0] - a[0], y = p[1] - a[1];
  return [round(instance.x + Math.cos(angle) * x - Math.sin(angle) * y), round(instance.y + Math.sin(angle) * x + Math.cos(angle) * y)];
}
export const footprint = (i: Instance, m: Module): Polygon => rect(0, 0, m.dimensions_mm.width, m.dimensions_mm.depth).map(p => transform(p, i, m));
export function snap(i: Instance, m: Module, shell: Shell): Instance {
  if (!i.snap) return i;
  const wall = shell.walls.find(w => w.id === i.snap!.wall_id);
  if (!wall) throw new Error('Missing host wall: ' + i.snap.wall_id);
  const [nx, ny] = wall.inward_normal;
  const tx = ny, ty = -nx;
  const rot_deg = round((Math.atan2(-nx, ny) * 180 / Math.PI + 360) % 360, 6);
  const a = anchor(m), distance = i.snap.along_mm;
  // along_mm locates the anchor's projection on the host clear face.
  return { ...i, rot_deg, x: round(wall.start[0] + tx * distance + nx * (i.snap.wall_gap_mm + a[1])), y: round(wall.start[1] + ty * distance + ny * (i.snap.wall_gap_mm + a[1])) };
}
export function obstaclePolygons(shell: Shell): { id: string; polygon: Polygon; height: number; clearance?: Polygon }[] {
  return shell.obstacles.map(o => {
    if (o.kind === 'column') {
      const angle = o.rot_deg * Math.PI / 180;
      return { id: o.id, height: o.height_mm, polygon: rect(0, 0, ...o.size_mm).map(([x, y]) => [o.min_corner[0] + x * Math.cos(angle) - y * Math.sin(angle), o.min_corner[1] + x * Math.sin(angle) + y * Math.cos(angle)] as Point) };
    }
    if (o.kind !== 'service_cabinet') return { id: o.id, polygon: o.polygon, height: o.height_mm };
    const wall = shell.walls.find(w => w.id === o.wall_id)!;
    if (!wall) throw new Error('Missing cabinet host wall');
    const [nx, ny] = wall.inward_normal, tx = ny, ty = -nx;
    const map = (p: Polygon) => p.map(([x, y]) => [wall.start[0] + tx * (o.offset_mm + x) + nx * y, wall.start[1] + ty * (o.offset_mm + x) + ny * y] as Point);
    return { id: o.id, height: o.height_mm, polygon: map(rect(0, 0, o.width_mm, o.depth_mm)), clearance: map(rect(0, o.depth_mm, o.width_mm, o.front_clearance_mm)) };
  });
}
