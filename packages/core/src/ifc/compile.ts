import { IfcCreator, type Point3D } from '@ifc-lite/create';
import { openModel } from '@ifc-lite/sdk/headless';
import { parseIDS, validateIDS } from '@ifc-lite/ids';
import { createDataAccessor } from '@ifc-lite/ids/bridge';
import { ifcGuid, sha256, round, json } from '../hash.ts';
import { footprint, contains, obstaclePolygons, transform, signedArea } from '../geometry.ts';
import type { Project, Shell, Floorplan, Module, Elevation, Instance, Point } from '../schemas.ts';
import { reject } from '../errors.ts';

export type IfcSelection = { express_id: number; GlobalId: string; instance_id: string | null; module_id: string | null; name: string; ifc_type: string };
export type HvacInstance = Instance & { z_mm: number };
const sorted = <T extends { id: string }>(items: T[]) => [...items].sort((a, b) => a.id < b.id ? -1 : a.id > b.id ? 1 : 0);
const stepString = (s: string) => `'${s.replaceAll("'", "''").replace(/[^\x20-\x7e]/g, c => `\\X2\\${c.charCodeAt(0).toString(16).padStart(4, '0').toUpperCase()}\\X0\\`)}'`;
export function compile(project: Project, shell: Shell, plan: Floorplan, modules: Module[], elev: Elevation, hvac: HvacInstance[] = []) {
  let sequence = 0;
  // This version supports LengthUnit=MILLIMETRE directly; all supplied dimensions stay in mm.
  const c = new IfcCreator({ Name: project.name, Schema: 'IFC4', LengthUnit: 'MILLIMETRE', Timestamp: project.ifc_epoch_unix * 1000, FileName: 'shop.ifc', Author: 'ce', Organization: 'ce', GuidSource: () => ifcGuid(project.project_namespace, `generated:${sequence++}`) });
  const logical = new Map<number, string>(), selection: IfcSelection[] = [];
  const flights = new Map<number, { risers: number; height: number; going: number }>();
  const storey = c.addIfcBuildingStorey({ Name: 'Ground Floor', Elevation: 0 }); logical.set(storey, 'storey:ground');
  function remember(eid: number, key: string, name: string, type: string, instance?: Instance) {
    logical.set(eid, key); selection.push({ express_id: eid, GlobalId: ifcGuid(project.project_namespace, key), instance_id: instance?.id ?? null, module_id: instance?.module_id ?? null, name, ifc_type: type }); return eid;
  }
  function prism(type: string, name: string, polygon: Point[], height: number, z = 0, objectType?: string) {
    return c.addElement(storey, { IfcType: type, Name: name, ObjectType: objectType, Placement: { Location: [0, 0, z] }, Profile: { ProfileType: 'AREA', OuterCurve: polygon }, Depth: height });
  }
  for (const w of sorted(shell.walls)) {
    const [nx, ny] = w.inward_normal;
    const start: Point3D = [w.start[0] - nx * w.thickness_mm / 2, w.start[1] - ny * w.thickness_mm / 2, 0];
    const end: Point3D = [w.end[0] - nx * w.thickness_mm / 2, w.end[1] - ny * w.thickness_mm / 2, 0];
    const tx = ny, ty = -nx, length = Math.hypot(w.end[0] - w.start[0], w.end[1] - w.start[1]);
    const heights = shell.ceiling_zones.flatMap(z => z.polygon.filter(p => Math.abs((p[0] - w.start[0]) * nx + (p[1] - w.start[1]) * ny) < 0.01 && (p[0] - w.start[0]) * tx + (p[1] - w.start[1]) * ty >= 0 && (p[0] - w.start[0]) * tx + (p[1] - w.start[1]) * ty <= length).map(([x, y]) => z.plane.a * x + z.plane.b * y + z.plane.c));
    const Openings = sorted(shell.openings.filter(o => o.wall_id === w.id && o.kind === 'opening')).map(o => ({ Name: o.id, Position: [o.offset_mm + o.width_mm / 2, 0, o.sill_z_mm] as Point3D, Width: o.width_mm, Height: o.head_z_mm - o.sill_z_mm }));
    const eid = remember(c.addIfcWall(storey, { Name: w.id, Start: start, End: end, Thickness: w.thickness_mm, Height: Math.max(...heights), Openings }), `wall:${w.id}`, w.id, 'IfcWall');
    c.setColor(eid, 'finished_wall', [0.83, 0.85, 0.88]);
    const annotations = sorted(elev.annotations.filter(a => a.wall_id === w.id));
    if (annotations.length) c.addIfcPropertySet(eid, { Name: 'Pset_CE_Elevation', Properties: annotations.map(a => ({ Name: a.id, NominalValue: json(a).trim(), Type: 'IfcText' })) });
    for (const o of sorted(shell.openings.filter(o => o.wall_id === w.id))) {
      const params = { Name: o.id, Position: [o.offset_mm + o.width_mm / 2, 0, o.sill_z_mm] as Point3D, Width: o.width_mm, Height: o.head_z_mm - o.sill_z_mm, Thickness: 50 };
      if (o.kind === 'door') remember(c.addIfcWallDoor(eid, params), `door:${o.id}`, o.id, 'IfcDoor');
      else if (o.kind === 'window') remember(c.addIfcWallWindow(eid, params), `window:${o.id}`, o.id, 'IfcWindow');
    }
  }
  for (const o of sorted(shell.obstacles)) {
    const polygon = obstaclePolygons(shell).find(p => p.id === o.id)!.polygon;
    if (o.kind === 'stair_zone') {
      const minx = Math.min(...polygon.map(p => p[0])), miny = Math.min(...polygon.map(p => p[1])), maxx = Math.max(...polygon.map(p => p[0])), maxy = Math.max(...polygon.map(p => p[1]));
      const eid = c.addIfcStair(storey, { Name: o.id, Position: [minx, miny, 0], Width: maxy - miny, NumberOfRisers: o.risers, RiserHeight: o.height_mm / o.risers, TreadLength: (maxx - minx) / o.risers });
      flights.set(eid, { risers: o.risers, height: o.height_mm / o.risers, going: (maxx - minx) / o.risers });
      remember(eid, `stair:${o.id}`, o.id, 'IfcStairFlight');
    } else remember(prism(o.kind === 'column' ? 'IFCCOLUMN' : o.kind === 'service_cabinet' ? 'IFCFURNITURE' : 'IFCBUILDINGELEMENTPROXY', o.id, polygon, o.height_mm), `obstacle:${o.id}`, o.id, o.kind === 'column' ? 'IfcColumn' : 'IfcBuildingElementProxy');
  }
  for (const p of sorted(plan.partitions)) remember(prism('IFCWALL', p.id, p.polygon, p.height_mm), `partition:${p.id}`, p.id, 'IfcWall');
  for (const zone of sorted(shell.ceiling_zones)) {
    const { a, b, c: intercept } = zone.plane;
    const normalize = (v: Point3D): Point3D => { const length = Math.hypot(...v); return v.map(n => n / length) as Point3D; };
    const n = normalize([-a, -b, 1]), u = normalize([1, 0, a]), v: Point3D = [n[1] * u[2] - n[2] * u[1], n[2] * u[0] - n[0] * u[2], n[0] * u[1] - n[1] * u[0]];
    const local = zone.polygon.map(([x, y]): Point => { const z = a * x + b * y; return [round(x * u[0] + y * u[1] + z * u[2]), round(x * v[0] + y * v[1] + z * v[2])]; });
    const eid = c.addElement(storey, { IfcType: 'IFCSLAB', Name: zone.id, Placement: { Location: [0, 0, intercept], Axis: n, RefDirection: u }, Profile: { ProfileType: 'AREA', OuterCurve: local }, Depth: 100, PredefinedType: 'ROOF' });
    remember(eid, `ceiling:${zone.id}`, zone.id, 'IfcSlab'); c.setColor(eid, 'ceiling', [0.92, 0.88, 0.78]);
    const space = c.addIfcSpace(storey, { Name: zone.id + '_retail', Position: [0, 0, 0], Width: 1, Depth: 1, Height: zone.clear_height_mm, Profile: zone.polygon, PredefinedType: 'INTERNAL' });
    logical.set(space, `space:${zone.id}`);
  }
  remember(c.addIfcSlab(storey, { Name: 'floor', Position: [0, 0, -100], Profile: shell.interior_polygon, Thickness: 100 }), 'slab:floor', 'floor', 'IfcSlab');
  const furniture: { module_id: string; eid: number }[] = [];
  for (const i of sorted([...plan.instances, ...hvac])) {
    const m = modules.find(m => m.id === i.module_id); if (!m) reject('unknown_module', `Missing module ${i.module_id}`);
    const z = 'z_mm' in i ? Number(i.z_mm) : 0;
    const h = elev.overrides.find(o => o.id === i.id)?.height_mm ?? i.height_override_mm ?? m.dimensions_mm.height;
    const type = m.ifc_class === 'IfcFurnitureType' ? 'IFCFURNITURE' : m.ifc_class.toUpperCase();
    const eid = remember(prism(type, i.id, footprint(i, m), h, z, 'CE_INSTANCE'), `inst:${i.id}`, i.id, type, i);
    c.setColor(eid, 'light_oak', [0.57, 0.36, 0.17]);
    c.addIfcPropertySet(eid, { Name: 'Pset_CE_Instance', Properties: [{ Name: 'instance_id', NominalValue: i.id, Type: 'IfcIdentifier' }, { Name: 'module_id', NominalValue: m.id, Type: 'IfcIdentifier' }, { Name: 'bound_shell_sha256', NominalValue: shell.shell_sha256 }] });
    if (type === 'IFCFURNITURE') furniture.push({ module_id: m.id, eid });
  }
  const result = c.toIfc();
  let content = result.content;
  for (const [type, key] of [['IFCPROJECT', 'project'], ['IFCSITE', 'site'], ['IFCBUILDING', 'building']] as const) content = content.replace(new RegExp(`(#\\d+=${type}\\()'[^']+'`), (_, prefix) => `${prefix}'${ifcGuid(project.project_namespace, key)}'`);
  for (const [eid, key] of logical) content = content.replace(new RegExp(`(#${eid}=[A-Z0-9_]+\\()'[^']+'`), (_, prefix) => `${prefix}'${ifcGuid(project.project_namespace, key)}'`);
  for (const [eid, flight] of flights) content = content.replace(new RegExp(`#${eid}=IFCSTAIR\\((.*),\\.[A-Z_]+\\.\\);`), (_, attrs) => `#${eid}=IFCSTAIRFLIGHT(${attrs},${flight.risers},${flight.risers},${round(flight.height)},${round(flight.going)},.STRAIGHT.);`);
  let next = Math.max(...[...content.matchAll(/^#(\d+)=/gm)].map(m => Number(m[1]))) + 1;
  const owner = content.match(/#(\d+)=IFCOWNERHISTORY\(/)?.[1];
  const extra: string[] = [];
  for (const module_id of [...new Set(furniture.map(f => f.module_id))].sort()) {
    const typeId = next++, relId = next++;
    extra.push(`#${typeId}=IFCFURNITURETYPE('${ifcGuid(project.project_namespace, `type:${module_id}`)}',#${owner},${stepString(module_id)},$,$,$,$,$,$,.NOTDEFINED.,.NOTDEFINED.);`);
    extra.push(`#${relId}=IFCRELDEFINESBYTYPE('${ifcGuid(project.project_namespace, `rel:type:${module_id}`)}',#${owner},$,$,(${furniture.filter(f => f.module_id === module_id).map(f => '#' + f.eid).join(',')}),#${typeId});`);
  }
  content = content.replace('ENDSEC;\nEND-ISO-10303-21;', extra.join('\n') + '\nENDSEC;\nEND-ISO-10303-21;');
  content = content.replace(/DATA;\n([\s\S]*?)ENDSEC;/, (_, data: string) => 'DATA;\n' + data.trim().split('\n').sort((a, b) => Number(a.match(/^#(\d+)/)?.[1]) - Number(b.match(/^#(\d+)/)?.[1])).join('\n') + '\nENDSEC;');
  return { content, selection: selection.sort((a, b) => a.express_id - b.express_id), input_sha256: sha256({ project, shell, plan, modules, elev, hvac }) };
}
export const ceIdsXml = `<?xml version="1.0" encoding="UTF-8"?><ids:ids xmlns:ids="http://standards.buildingsmart.org/IDS"><ids:info><ids:title>ce furniture identity</ids:title></ids:info><ids:specifications><ids:specification name="Furniture identity" ifcVersion="IFC4" identifier="ce-furniture"><ids:applicability minOccurs="0" maxOccurs="unbounded"><ids:entity><ids:name><ids:simpleValue>IFCFURNITURE</ids:simpleValue></ids:name></ids:entity><ids:attribute><ids:name><ids:simpleValue>ObjectType</ids:simpleValue></ids:name><ids:value><ids:simpleValue>CE_INSTANCE</ids:simpleValue></ids:value></ids:attribute></ids:applicability><ids:requirements><ids:property dataType="IFCIDENTIFIER" cardinality="required"><ids:propertySet><ids:simpleValue>Pset_CE_Instance</ids:simpleValue></ids:propertySet><ids:baseName><ids:simpleValue>instance_id</ids:simpleValue></ids:baseName></ids:property></ids:requirements></ids:specification></ids:specifications></ids:ids>`;
export async function verifyIfc(content: string, validateIds = false) {
  const model = await openModel(new TextEncoder().encode(content));
  try {
    if (model.report.completeness !== 'complete') reject('ifc_incomplete', 'IFC parser completeness check failed', { report: model.report });
    const ids = validateIds ? await validateIDS(parseIDS(ceIdsXml), createDataAccessor(model.store), { modelId: 'ce', entityCount: model.store.entityCount, schemaVersion: 'IFC4' }) : undefined;
    if (ids && ids.summary.overallPassRate < 100) reject('ids_failure', 'IDS validation failed', { report: ids });
    return { completeness: model.report.completeness, entity_count: model.store.entityCount, ids };
  } finally { model.close(); }
}
