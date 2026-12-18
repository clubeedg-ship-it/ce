import type { Survey, Shell, Module, Floorplan, Diagnostic, Polygon, Elevation } from './schemas.ts';
import { sha256, round } from './hash.ts';
import { footprint, obstaclePolygons } from './geometry.ts';
import { clearances } from './spatial.ts';

export const esc = (s: unknown) => String(s).replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&apos;' })[c]!);
export const poly = (p: Polygon, attrs = '') => `<polygon points="${p.map(p => p.map(v => round(v)).join(',')).join(' ')}" ${attrs}/>`;
export function svg(body: string, bounds: [number, number, number, number], input: unknown): string {
  return `<svg xmlns="http://www.w3.org/2000/svg" width="${bounds[2]}mm" height="${bounds[3]}mm" viewBox="${bounds.join(' ')}" data-units="mm"><metadata>input_sha256:${sha256(input)}</metadata><style>text{font-family:monospace;font-size:110px;fill:#172b3a}polygon,line,path,rect{vector-effect:non-scaling-stroke} .assumed{stroke:#8b5cf6;stroke-dasharray:8 4}.conflict{stroke:#dc2626;fill:#dc262620;stroke-dasharray:6 4}</style>${body}</svg>\n`;
}
export function surveySvgs(s: Survey, shell?: Shell): Record<string, string> {
  const records = [...s.records].sort((a, b) => a.id.localeCompare(b.id));
  const rows = records.map((r, i) => `<g data-id="${esc(r.id)}"><text x="100" y="${180 + i * 180}" style="fill:${r.status === 'assumed' ? '#8b5cf6' : r.status === 'conflict' ? '#dc2626' : r.status === 'verified' ? '#172b3a' : '#b45309'}">[${esc(r.id)}] ${esc(r.kind)}: ${r.size_mm?.join('×') ?? r.value_mm ?? '?'} mm — ${esc(r.status)}${r.readings ? ' ' + esc(r.readings.map(v => `${v.value_mm} (${v.source_ref})`).join(' / ')) : ''}${r.station_x_mm === null ? ' [X STATION UNKNOWN]' : ''}</text></g>`).join('');
  const assumed = s.assumptions.map((a, i) => `<text class="assumed" x="100" y="${180 + (records.length + i) * 180}">[ASSUMED] ${esc(a.target_ref)}.${esc(a.param)}=${a.value} ${a.unit}; ${esc(a.approved_by)}: ${esc(a.rationale)}</text>`).join('');
  const ledger = svg(`<text x="100" y="0">Survey ledger — unresolved stations are not plotted as geometry</text>${rows}${assumed}`, [0, -150, 21000, (records.length + s.assumptions.length + 2) * 180], s);
  const plan = shell ? svg(`<g data-layer="shell">${poly(shell.interior_polygon, 'fill="#f8fafc" stroke="#172b3a"')}${obstaclePolygons(shell).map(o => poly(o.polygon, `data-id="${esc(o.id)}" fill="#94a3b8" stroke="#172b3a"`)).join('')}</g>`, [-300, -300, Math.max(...shell.interior_polygon.map(p => p[0])) + 600, Math.max(...shell.interior_polygon.map(p => p[1])) + 600], { s, shell }) : ledger;
  // The unlocated ledger is deliberately used instead of fabricated height stations.
  return { 'survey/survey_plan.svg': plan, 'survey/survey_elev.svg': ledger };
}
export function moduleSvgs(m: Module): Record<string, string> {
  const { width: w, depth: d, height: h } = m.dimensions_mm, c = m.clearances_mm;
  const plan = `<g data-layer="clearances"><rect x="${-c.left}" y="${-c.back}" width="${w + c.left + c.right}" height="${d + c.back + c.front}" fill="#0ea5e911" stroke="#0ea5e9" stroke-dasharray="6 4"/><text x="0" y="${d + c.front + 140}">FRONT ${c.front} mm; L ${c.left}; R ${c.right}; BACK ${c.back}</text></g><g data-id="${esc(m.id)}" data-module="${esc(m.id)}"><rect width="${w}" height="${d}" fill="#e2e8f0" stroke="#172b3a"/><text x="0" y="-140">${esc(m.id)} ${w} × ${d} mm</text></g>`;
  const features = m.vertical_features.map(f => `<rect x="0" y="${h - f.z_max}" width="${w}" height="${f.z_max - f.z_min}" fill="none" stroke="#64748b"/><text x="20" y="${h - f.z_min - 20}">${esc(f.type)}</text>`).join('');
  return { [`modules/${m.id}.plan.svg`]: svg(plan, [-c.left - 200, -c.back - 300, w + c.left + c.right + 400, d + c.back + c.front + 600], m), [`modules/${m.id}.elev.svg`]: svg(`<g data-id="${esc(m.id)}"><rect width="${w}" height="${h}" fill="#f1f5f9" stroke="#172b3a"/>${features}<text x="0" y="-100">${esc(m.id)} ${w} × ${h} mm</text></g>`, [-200, -300, w + 400, h + 500], m) };
}
export function planSvg(shell: Shell, plan: Floorplan, modules: Module[], diagnostics: Diagnostic[]): string {
  const objects = [...plan.instances].sort((a, b) => a.id.localeCompare(b.id)).map(i => {
    const m = modules.find(m => m.id === i.module_id)!;
    return `<g data-id="${esc(i.id)}" data-module="${esc(m.id)}">${poly(footprint(i, m), 'fill="#cbd5e1" stroke="#334155"')}<text x="${i.x}" y="${i.y}">${esc(i.id)}</text></g>`;
  }).join('');
  const conflicts = diagnostics.flatMap(d => Array.isArray(d.polygons) ? (d.polygons as Polygon[]).map(p => poly(p, 'class="conflict"')) : []).join('');
  const envelopes = plan.instances.flatMap(i => { const m = modules.find(m => m.id === i.module_id)!; return clearances(i, m).map(p => poly(p, 'fill="#0ea5e908" stroke="#0ea5e955" stroke-dasharray="4 4"')); }).join('');
  const flagged = new Set(diagnostics.flatMap(d => d.ids ?? []));
  const dimensions = plan.instances.filter(i => flagged.has(i.id)).map(i => {
    const points = footprint(i, modules.find(m => m.id === i.module_id)!), xs = points.map(p => p[0]), ys = points.map(p => p[1]);
    const x = Math.min(...xs), y = Math.max(...ys) + 150, width = Math.max(...xs) - x, depth = Math.max(...ys) - Math.min(...ys);
    return `<line x1="${x}" x2="${x + width}" y1="${y}" y2="${y}" stroke="#dc2626"/><text x="${x}" y="${y + 140}">${esc(i.id)} AABB ${round(width)} × ${round(depth)} mm</text>`;
  }).join('');
  return svg(`<g data-layer="shell">${poly(shell.interior_polygon, 'fill="#fff" stroke="#172b3a"')}${obstaclePolygons(shell).map(o => poly(o.polygon, `data-id="${esc(o.id)}" fill="#94a3b8" stroke="#172b3a"`)).join('')}</g><g data-layer="ceiling_zones">${shell.ceiling_zones.map(z => poly(z.polygon, 'fill="none" stroke="#d97706" stroke-dasharray="6 4"')).join('')}</g><g data-layer="clearances">${envelopes}${conflicts}</g><g data-layer="ids">${objects}</g><g data-layer="dimensions"><text x="0" y="-120">${Math.max(...shell.interior_polygon.map(p => p[0]))} mm overall; ${diagnostics.length} diagnostic(s)</text>${dimensions}</g>`, [-300, -400, Math.max(...shell.interior_polygon.map(p => p[0])) + 600, Math.max(...shell.interior_polygon.map(p => p[1])) + 800], { shell, plan, modules, diagnostics });
}
export function elevationSvgs(shell: Shell, plan: Floorplan, modules: Module[], elevation: Elevation): Record<string, string> {
  return Object.fromEntries([...shell.walls].sort((a, b) => a.id.localeCompare(b.id)).map(w => {
    const tx = w.inward_normal[1], ty = -w.inward_normal[0], length = Math.hypot(w.end[0] - w.start[0], w.end[1] - w.start[1]);
    const along = (p: [number, number]) => (p[0] - w.start[0]) * tx + (p[1] - w.start[1]) * ty;
    const objects = [...plan.instances].sort((a, b) => a.id.localeCompare(b.id)).map(i => {
      const m = modules.find(m => m.id === i.module_id)!, coords = footprint(i, m).map(along), start = Math.min(...coords), width = Math.max(...coords) - start;
      const h = elevation.overrides.find(o => o.id === i.id)?.height_mm ?? i.height_override_mm ?? m.dimensions_mm.height;
      return `<g data-id="${esc(i.id)}" data-module="${esc(m.id)}"><rect x="${round(start)}" y="${-h}" width="${round(width)}" height="${h}" fill="#cbd5e1" stroke="#334155"/><text x="${round(start)}" y="${-h - 100}">${esc(i.id)} ${h} mm</text></g>`;
    }).join('');
    const ceilings = shell.ceiling_zones.map(z => {
      const distances = z.polygon.filter(p => Math.abs((p[0] - w.start[0]) * w.inward_normal[0] + (p[1] - w.start[1]) * w.inward_normal[1]) < 0.01).map(along);
      if (distances.length < 2) return '';
      const start = Math.max(0, Math.min(...distances)), end = Math.min(length, Math.max(...distances));
      const height = (d: number) => z.plane.a * (w.start[0] + tx * d) + z.plane.b * (w.start[1] + ty * d) + z.plane.c;
      const reserve = z.plenum_reserve_override_mm ?? 0;
      return `<line x1="${start}" x2="${end}" y1="${-round(height(start))}" y2="${-round(height(end))}" stroke="#d97706"/><line x1="${start}" x2="${end}" y1="${-round(height(start) - reserve)}" y2="${-round(height(end) - reserve)}" stroke="#8b5cf6" stroke-dasharray="6 4"/>`;
    }).join('');
    const annotations = elevation.annotations.filter(a => a.wall_id === w.id).sort((a, b) => a.id.localeCompare(b.id)).map(a => `<g data-id="${esc(a.id)}"><rect x="${a.along_mm}" y="${-a.z_max}" width="${a.width_mm}" height="${a.z_max - a.z_min}" fill="${a.kind === 'ac_keepout' ? '#dc262633' : '#0ea5e922'}" stroke="#0ea5e9"/><text x="${a.along_mm}" y="${-a.z_max - 100}">${esc(a.text ?? a.kind)}</text></g>`).join('');
    return [`drawings/elev_${w.id}.svg`, svg(`<g data-layer="shell"><line x1="0" x2="${length}" y1="0" y2="0" stroke="#172b3a"/></g><g data-layer="ceiling_zones">${ceilings}</g><g data-layer="ids">${objects}${annotations}</g>`, [-300, -4200, length + 600, 4500], { shell, plan, modules, elevation, wall: w.id })];
  }));
}
