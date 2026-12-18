import fs from 'node:fs';
import { randomUUID } from 'node:crypto';
import { z } from 'zod';
import { Store } from './store.ts';
import { json, sha256, canonical } from './hash.ts';
import { projectSchema, phaseSchema, phaseNames, surveySchema, skeletonSchema, shellSchema, moduleSchema, instanceSchema, floorplanSchema, elevationSchema, hvacSchema, annotationSchema, recordSchema, assumptionSchema, type Floorplan, type Project, type Shell, type Module, type Diagnostic } from './schemas.ts';
import { DomainError, reject } from './errors.ts';
import { gaps, solve } from './survey.ts';
import { surveySvgs, moduleSvgs, planSvg, elevationSvgs } from './svg.ts';
import { validate, vertical } from './spatial.ts';
import { snap, footprint, totalArea, difference } from './geometry.ts';
import { compile, verifyIfc } from './ifc/compile.ts';
import { checkMepClashes } from './ifc/clash.ts';

export type Options = Record<string, string | boolean>;
export type Result = { data: any; diagnostics?: Diagnostic[]; artifacts?: string[] };
export const skill = `---\nname: ce\ndescription: Deterministic millimetre retail planning through the ce CLI\n---\n\nRun ce status at session start. Canonical JSON is authoritative. Never edit SVG, shell.locked.json, IFC or PNG artifacts. Never invent survey coordinates; report ce survey gaps and obtain explicit owner approval before ce survey assume. Fix hard_collisions, clearance_violations, circulation and vertical_clearance diagnostics before aesthetic snapshots. Run ce view selected to identify clicked elements; use ce plan or ce elev commands and rebuild. Run ce --help for the JSON command reference.\n`;
export const readInput = (file: string) => JSON.parse(fs.readFileSync(file, 'utf8'));
export const required = (o: Options, key: string): string => typeof o[key] === 'string' ? o[key] as string : reject('missing_option', `--${key} is required`);
export const numeric = (o: Options, key: string, fallback?: number): number => {
  if (o[key] === undefined && fallback !== undefined) return fallback;
  const raw = required(o, key), n = Number(raw);
  return raw.trim() && Number.isFinite(n) ? n : reject('invalid_number', `--${key} must be finite`);
};
export class Engine {
  store: Store;
  constructor(root: string) { this.store = new Store(root); }
  project(): Project { if (!this.store.exists('.ce/project.json')) reject('not_initialized', 'Run ce init first'); return projectSchema.parse(this.store.read('.ce/project.json')); }
  phases() { return z.array(phaseSchema).parse(this.store.read('.ce/phases.json')); }
  survey() { return surveySchema.parse(this.store.read('survey/survey.json')); }
  skeleton() { return skeletonSchema.parse(this.store.read('survey/skeleton.json')); }
  modules(): Module[] { return this.store.list('modules').map(f => { const m = moduleSchema.parse(this.store.read(`modules/${f}`)); if (f !== m.id + '.json') reject('module_filename_mismatch', `Module ${m.id} must be stored as ${m.id}.json`); return m; }); }
  plan() { return floorplanSchema.parse(this.store.read('drawings/floorplan.state.json')); }
  elev() { return elevationSchema.parse(this.store.read('drawings/elevations.state.json')); }
  hvac() { return this.store.exists('drawings/hvac.state.json') ? hvacSchema.parse(this.store.read('drawings/hvac.state.json')) : undefined; }
  hvacHash() { return sha256({ hvac: this.hvac(), plan: this.plan(), modules: this.modules(), shell: this.shell(), elev: this.elev() }); }
  shell(): Shell {
    if (!this.store.exists('survey/shell.locked.json')) reject('shell_unlocked', 'Survey shell is not locked');
    const shell = shellSchema.parse(this.store.read('survey/shell.locked.json'));
    if (shell.source_survey_sha256 !== sha256(this.store.read('survey/survey.json')) || shell.source_skeleton_sha256 !== sha256(this.store.read('survey/skeleton.json'))) reject('invalidated_by_source_edit', 'Shell source has changed; re-lock the survey');
    const { shell_rev, shell_sha256, source_survey_sha256, source_skeleton_sha256, ...geometry } = shell;
    if (sha256(geometry) !== shell_sha256) reject('lock_corrupted', 'Locked geometry hash is invalid; re-lock the survey');
    return shell;
  }
  staleFrom(id: string, include = false) {
    const phases = this.phases();
    const invalid = new Set([id]);
    let changed = true;
    while (changed) { changed = false; for (const p of phases) if (!invalid.has(p.id) && p.depends_on.some(d => invalid.has(d))) { invalid.add(p.id); changed = true; } }
    for (const p of phases) if (invalid.has(p.id) && (p.id !== id || include)) p.status = 'stale';
    return phases;
  }
  init(o: Options): Result {
    if (this.store.exists('.ce/project.json')) reject('already_initialized', 'Project is already initialized');
    const scopes = String(o.scope ?? 'interior').split(',');
    const project = projectSchema.parse({ name: o.name ?? 'ce-project', units: 'mm', scopes, active_scope: scopes[0], ifc_epoch_unix: Math.floor(Date.now() / 1000), project_namespace: randomUUID(), rules: { main_aisle_min_mm: 1200, secondary_aisle_min_mm: 900, door_clearance_min_mm: 900, default_plenum_reserve_mm: 250, wall_snap_gap_mm: 20, tolerance_mm: 5 }, decisions_log: [] });
    this.store.commit({ '.ce/project.json': json(project), '.ce/phases.json': json(phaseNames.map((id, i) => ({ id, status: i ? 'pending' : 'active', depends_on: i ? [phaseNames[i - 1]] : [] }))), 'survey/survey.json': json({ records: [], assumptions: [] }), 'survey/skeleton.json': json({ geometry: {}, constraints: [] }), 'drawings/floorplan.state.json': json({ bound_shell_sha256: '', instances: [], partitions: [] }), 'drawings/elevations.state.json': json({ bound_floorplan_sha256: '', overrides: [], annotations: [] }), '.pi/skills/ce/SKILL.md': skill });
    for (const dir of ['modules', 'model', 'snapshots']) fs.mkdirSync(this.store.file(dir), { recursive: true });
    return { data: { project, phases: this.phases() }, artifacts: ['.ce/project.json', '.ce/phases.json', '.pi/skills/ce/SKILL.md'] };
  }
  status(): Result {
    const project = this.project(), phases = this.phases();
    let shell: Shell | null = null, diagnostics = gaps(this.survey());
    try { shell = this.shell(); } catch (e) { if (e instanceof DomainError) diagnostics.push(...e.diagnostics); else throw e; }
    const invalid = diagnostics.some(d => d.code === 'invalidated_by_source_edit');
    if (invalid) for (const p of phases) p.status = p.id === 'survey' ? 'active' : 'stale';
    if (shell) {
      const plan = this.plan();
      if (plan.bound_shell_sha256 === shell.shell_sha256) {
        diagnostics.push(...validate(shell, plan, this.modules(), project, this.elev()));
        if (this.elev().bound_floorplan_sha256 && this.elev().bound_floorplan_sha256 !== sha256(plan)) diagnostics.push({ code: 'stale_elevations', message: 'Elevation binding is stale; run ce elev sync' });
      } else if (plan.bound_shell_sha256 || plan.instances.length) diagnostics.push({ code: 'stale_floorplan', message: 'Floorplan binding is stale; run ce plan rebase' });
      for (const p of phases.filter(p => p.status === 'active' && p.id === 'modules')) diagnostics.push(...this.gate(p.id));
    }
    const data = { project, phases, lock_status: shell ? 'valid' : invalid ? 'invalidated_by_source_edit' : 'unlocked', shell_sha256: shell?.shell_sha256 ?? null, viewer: this.store.exists('.ce/viewer.pid') ? this.store.read('.ce/viewer.pid') : null, gate_blockers: diagnostics };
    if (invalid) throw new DomainError(diagnostics, data);
    return { data, diagnostics };
  }
  gate(phase: string): Diagnostic[] {
    if (phase === 'survey') { this.shell(); return gaps(this.survey()); }
    if (phase === 'modules') {
      const modules = this.modules();
      if (!modules.length) return [{ code: 'no_modules', message: 'Register at least one module' }];
      return modules.flatMap(m => Object.entries(moduleSvgs(m)).filter(([file, text]) => !this.store.exists(file) || fs.readFileSync(this.store.file(file), 'utf8') !== text).map(([file]) => ({ code: 'module_svg_stale', message: file })));
    }
    if (phase === 'floorplan') { const shell = this.shell(); this.checkBinding(shell); return validate(shell, this.plan(), this.modules(), this.project(), this.elev()); }
    if (phase === 'elevations') { const shell = this.shell(); this.checkBinding(shell); const elev = this.elev(); if (elev.bound_floorplan_sha256 !== sha256(this.plan())) return [{ code: 'stale_elevations', message: 'Run ce elev sync' }]; return validate(shell, this.plan(), this.modules(), this.project(), elev); }
    if (phase === 'model3d') {
      if (!this.store.exists('.ce/build.json') || !this.store.exists('model/shop.ifc')) return [{ code: 'model_missing', message: 'Run ce build' }];
      const current = compile(this.project(), this.shell(), this.plan(), this.modules(), this.elev(), this.hvac()?.instances);
      const previous = this.store.read('.ce/build.json');
      return previous.input_sha256 === current.input_sha256 && previous.ifc_sha256 === sha256(fs.readFileSync(this.store.file('model/shop.ifc'), 'utf8')) ? [] : [{ code: 'model_stale', message: 'Model is stale; run ce build' }];
    }
    if (phase === 'hvac_modules') return this.modules().some(m => m.ifc_class !== 'IfcFurnitureType') ? [] : [{ code: 'no_hvac_modules', message: 'Define at least one duct/terminal template' }];
    if (phase === 'hvac_plan' || phase === 'hvac_elev') {
      if (!this.hvac()?.instances.length) return [{ code: 'no_hvac_instances', message: 'Import HVAC instances first' }];
      return this.store.exists('.ce/hvac-validation.json') && this.store.read('.ce/hvac-validation.json').input_sha256 === this.hvacHash() ? [] : [{ code: 'hvac_unvalidated', message: 'Run ce hvac validate' }];
    }
    if (phase === 'hvac_3d') return this.gate('model3d');
    return [{ code: 'gate_not_implemented', message: `${phase} gate not implemented yet` }];
  }
  phase(action: string, args: string[], o: Options): Result {
    const phases = this.phases();
    if (action === 'append') {
      const scope = required(o, 'scope');
      if (scope !== 'hvac') reject('unsupported_scope', 'Only hvac is supported');
      if (phases.some(p => p.id.startsWith(scope + '_'))) reject('duplicate_scope', 'Scope already appended');
      const names = ['modules', 'plan', 'elev', '3d'].map(s => scope + '_' + s);
      const project = this.project();
      if (!project.scopes.includes(scope)) project.scopes.push(scope);
      this.store.commit({ '.ce/phases.json': json([...phases, ...names.map((id, i) => ({ id, status: 'pending', depends_on: [i ? names[i - 1] : 'model3d'] }))]), '.ce/project.json': json(project), 'drawings/hvac.state.json': json({ bound_shell_sha256: this.shell().shell_sha256, bound_floorplan_sha256: sha256(this.plan()), instances: [] }) });
      return { data: { phases: this.phases() } };
    }
    const phase = phases.find(p => p.id === args[0]);
    if (!phase) reject('unknown_phase', 'Unknown phase');
    if (action === 'reopen') {
      const updated = this.staleFrom(phase.id); updated.find(p => p.id === phase.id)!.status = 'active';
      this.store.commit({ '.ce/phases.json': json(updated) }); return { data: updated };
    }
    if (action !== 'complete') reject('unknown_command', 'Use phase complete, reopen, or append');
    if (phase.depends_on.some(id => phases.find(p => p.id === id)?.status !== 'completed')) reject('upstream_incomplete', 'Upstream phases must be completed');
    const diagnostics = this.gate(phase.id);
    if (diagnostics.length) throw new DomainError(diagnostics);
    phase.status = 'completed';
    for (const p of phases) if (p.depends_on.includes(phase.id) && p.status === 'pending') p.status = 'active';
    this.store.commit({ '.ce/phases.json': json(phases) });
    return { data: phases };
  }
  surveyCommand(action: string, args: string[], o: Options): Result {
    let survey = this.survey(), skeleton = this.skeleton();
    if (action === 'gaps') return { data: { gaps: gaps(survey) }, diagnostics: gaps(survey) };
    if (action === 'svg') { let shell: Shell | undefined; try { shell = this.shell(); } catch (e) { if (!(e instanceof DomainError)) throw e; } const artifacts = surveySvgs(survey, shell); this.store.commit(artifacts); return { data: {}, artifacts: Object.keys(artifacts) }; }
    if (action === 'lock') {
      const old = this.store.exists('survey/shell.locked.json') ? shellSchema.parse(this.store.read('survey/shell.locked.json')) : undefined;
      const shell = solve(survey, skeleton, this.project().rules.tolerance_mm, old);
      const changes: Record<string, string> = { 'survey/shell.locked.json': json(shell), ...surveySvgs(survey, shell) };
      if (old && old.shell_sha256 !== shell.shell_sha256) changes['.ce/phases.json'] = json(this.staleFrom('survey'));
      this.store.commit(changes); return { data: shell, artifacts: Object.keys(changes) };
    }
    let project = this.project();
    if (action === 'import') {
      const input = readInput(args[0] ?? required(o, 'file'));
      survey = surveySchema.parse(input.survey ?? input);
      if (input.skeleton || o.skeleton) skeleton = skeletonSchema.parse(input.skeleton ?? readInput(required(o, 'skeleton')));
    } else if (action === 'record') {
      const record = recordSchema.parse(readInput(args[0] ?? required(o, 'file')));
      if (survey.records.some(r => r.id === record.id)) reject('duplicate_record', 'Record already exists');
      survey.records.push(record);
    } else if (action === 'resolve') {
      const r = survey.records.find(r => r.id === required(o, 'id'));
      if (!r) reject('unknown_record', 'Record does not exist');
      // Provenance readings are retained even after a verified resolution.
      const resolution = readInput(args[0] ?? required(o, 'file'));
      if (!resolution.source_ref || !resolution.raw_text) reject('missing_provenance', 'Resolution requires source_ref and raw_text');
      Object.assign(r, recordSchema.parse({ ...r, ...resolution, id: r.id }));
    } else if (action === 'assume') {
      const target = required(o, 'target'), param = required(o, 'param');
      const a = assumptionSchema.parse({ id: required(o, 'id'), target_ref: target, param, axis: required(o, 'axis'), datum_ref: required(o, 'datum'), value: numeric(o, 'value'), unit: o.unit ?? 'mm', rationale: required(o, 'rationale'), approved_by: required(o, 'by'), approved_at_iso: new Date().toISOString(), verify_on_site: true });
      if (survey.assumptions.some(x => x.id === a.id || (x.target_ref === target && x.param === param))) reject('duplicate_assumption', 'Assumption already exists; resolve the record explicitly to replace it');
      survey.assumptions.push(a);
      const r = survey.records.find(r => r.id === target);
      if (r) { r.assumption_ids = [...(r.assumption_ids ?? []), a.id]; r.status = 'assumed'; }
      project.decisions_log.push({ ts: a.approved_at_iso, phase: 'survey', note: `[ASSUMED] ${target}.${param}=${a.value} ${a.unit}; ${a.approved_by}: ${a.rationale}` });
    } else reject('unknown_command', 'Unknown survey command');
    const phases = this.staleFrom('survey'); phases.find(p => p.id === 'survey')!.status = 'active';
    this.store.commit({ 'survey/survey.json': json(surveySchema.parse(survey)), 'survey/skeleton.json': json(skeleton), '.ce/project.json': json(project), '.ce/phases.json': json(phases), ...surveySvgs(survey) });
    return { data: { survey, skeleton }, diagnostics: gaps(survey) };
  }
  moduleCommand(action: string, args: string[], o: Options): Result {
    const modules = this.modules();
    if (action === 'list') return { data: modules };
    if (action === 'inspect') { const m = modules.find(m => m.id === args[0]); if (!m) reject('unknown_module', 'Module not registered'); return { data: m }; }
    if (action === 'remove') {
      const m = modules.find(m => m.id === args[0]); if (!m) reject('unknown_module', 'Module not registered');
      if ([...this.plan().instances, ...(this.hvac()?.instances ?? [])].some(i => i.module_id === m.id)) reject('module_in_use', 'Remove module instances first');
      this.store.commit({ [`modules/${m.id}.json`]: null, [`modules/${m.id}.plan.svg`]: null, [`modules/${m.id}.elev.svg`]: null }); return { data: { removed: m.id } };
    }
    if (!['define', 'update'].includes(action)) reject('unknown_command', 'Unknown module command');
    const m = moduleSchema.parse(readInput(args[0] ?? required(o, 'file')));
    const previous = modules.find(v => v.id === m.id);
    if (action === 'define' && previous) reject('duplicate_module', 'Module already exists');
    if (action === 'update' && !previous) reject('unknown_module', 'Module not registered');
    const geometryHash = (m: Module) => sha256({ dimensions_mm: m.dimensions_mm, anchor: m.anchor, clearances_mm: m.clearances_mm, clearance_mode: m.clearance_mode, height_constraints: m.height_constraints, vertical_features: m.vertical_features });
    m.module_sha256 = geometryHash(m);
    const artifacts = { [`modules/${m.id}.json`]: json(m), ...moduleSvgs(m) };
    if (previous && geometryHash(previous) !== m.module_sha256 && this.plan().instances.some(i => i.module_id === m.id)) artifacts['.ce/phases.json'] = json(this.staleFrom('floorplan', true));
    else if (previous && geometryHash(previous) !== m.module_sha256 && this.hvac()?.instances.some(i => i.module_id === m.id)) artifacts['.ce/phases.json'] = json(this.staleFrom('hvac_plan', true));
    this.store.commit(artifacts); return { data: m, artifacts: Object.keys(artifacts) };
  }
  checkBinding(shell: Shell) {
    if (this.plan().bound_shell_sha256 !== shell.shell_sha256) reject('stale_floorplan', 'Floorplan shell binding is stale; run ce plan rebase');
  }
  planCommand(action: string, args: string[], o: Options): Result {
    const shell = this.shell(), modules = this.modules();
    let plan = this.plan();
    if (!plan.bound_shell_sha256 && !plan.instances.length) plan.bound_shell_sha256 = shell.shell_sha256;
    if (action !== 'rebase' && plan.bound_shell_sha256 !== shell.shell_sha256) reject('stale_floorplan', 'Run ce plan rebase');
    if (action === 'list') return { data: plan };
    const apply = (op: any) => {
      if (!op || typeof op !== 'object') reject('invalid_operation', 'Operation must be an object');
      if (op.op === 'place') {
        const i = instanceSchema.parse(op.instance), m = modules.find(m => m.id === i.module_id);
        if (!m) reject('unknown_module', 'Module not registered');
        if (plan.instances.some(v => v.id === i.id)) reject('duplicate_instance', 'Instance ID already exists');
        if (i.snap && !shell.walls.some(w => w.id === i.snap!.wall_id)) reject('unknown_wall', 'Snap host is missing');
        const projected = snap(i, m, shell);
        if (i.snap && (Math.abs(projected.x - i.x) > 0.001 || Math.abs(projected.y - i.y) > 0.001 || Math.abs(((projected.rot_deg - i.rot_deg + 540) % 360) - 180) > 0.000001)) reject('snap_mismatch', 'Explicit position/rotation disagrees with wall snap');
        plan.instances.push(projected); return;
      }
      const i = plan.instances.find(v => v.id === op.id);
      if (!i) reject('unknown_instance', 'Instance ID not found');
      const m = modules.find(m => m.id === i.module_id); if (!m) reject('unknown_module', 'Instance module missing');
      if (op.op === 'remove') { plan.instances = plan.instances.filter(v => v.id !== op.id); return; }
      if (op.op === 'move') {
        if (op.along_wall !== undefined) { if (!i.snap) reject('not_snapped', 'Instance is not snapped to a wall'); i.snap.along_mm = z.number().finite().nonnegative().parse(op.along_wall); Object.assign(i, snap(i, m, shell)); }
        else { i.x = z.number().finite().parse(op.x); i.y = z.number().finite().parse(op.y); delete i.snap; }
      } else if (op.op === 'rotate') { i.rot_deg = z.number().finite().parse(op.rot_deg); delete i.snap; }
      else reject('unknown_operation', 'Unknown batch operation');
    };
    if (action === 'place') apply({ op: 'place', instance: readInput(args[0] ?? required(o, 'file')) });
    else if (action === 'batch') { const ops = z.array(z.unknown()).parse(readInput(args[0] ?? required(o, 'file'))); for (const op of ops) apply(op); }
    else if (action === 'move') apply({ op: 'move', id: required(o, 'id'), ...(o['along-wall'] !== undefined ? { along_wall: numeric(o, 'along-wall') } : { x: numeric(o, 'x'), y: numeric(o, 'y') }) });
    else if (action === 'rotate') apply({ op: 'rotate', id: required(o, 'id'), rot_deg: numeric(o, 'rot') });
    else if (action === 'remove') apply({ op: 'remove', id: args[0] ?? required(o, 'id') });
    else if (action === 'rebase') {
      for (const i of plan.instances) {
        if (i.snap && !shell.walls.some(w => w.id === i.snap?.wall_id)) i.stale_invalid = true;
        else { const m = modules.find(m => m.id === i.module_id); if (!m) reject('unknown_module', `Missing module ${i.module_id}`); Object.assign(i, snap(i, m, shell)); delete i.stale_invalid; }
      }
      plan.bound_shell_sha256 = shell.shell_sha256;
    } else if (action !== 'validate') reject('unknown_command', 'Unknown plan command');
    plan = floorplanSchema.parse(canonical(plan));
    const diagnostics = validate(shell, plan, modules, this.project(), this.elev());
    const structural = diagnostics.filter(d => ['unknown_module', 'duplicate_instance', 'out_of_shell'].includes(d.code));
    if (structural.length || (diagnostics.length && (!o['allow-violations'] || action === 'batch' || action === 'validate'))) throw new DomainError(diagnostics);
    if (action === 'validate') return { data: { valid: true, plan_sha256: sha256(plan) }, diagnostics };
    const phases = this.staleFrom('floorplan'); phases.find(p => p.id === 'floorplan')!.status = 'active';
    const changes = { 'drawings/floorplan.state.json': json(plan), 'drawings/floorplan.svg': planSvg(shell, plan, modules, diagnostics), '.ce/phases.json': json(phases) };
    this.store.commit(changes); return { data: plan, diagnostics, artifacts: Object.keys(changes) };
  }
  elevCommand(action: string, args: string[], o: Options): Result {
    const shell = this.shell(); this.checkBinding(shell);
    const plan = this.plan(), modules = this.modules(); let elev = this.elev();
    if (action !== 'sync' && elev.bound_floorplan_sha256 !== sha256(plan)) reject('stale_elevations', 'Run ce elev sync');
    if (action === 'sync') { elev.bound_floorplan_sha256 = sha256(plan); elev.overrides = elev.overrides.filter(v => plan.instances.some(i => i.id === v.id)); }
    else if (action === 'set') {
      const id = required(o, 'id'); if (!plan.instances.some(i => i.id === id)) reject('unknown_instance', 'Instance ID not found');
      elev.overrides = [...elev.overrides.filter(v => v.id !== id), { id, height_mm: numeric(o, 'height') }];
    } else if (action === 'annotate') {
      const a = annotationSchema.parse(readInput(args[0] ?? required(o, 'file')));
      elev.annotations = [...elev.annotations.filter(v => v.id !== a.id), a];
    } else if (action !== 'validate') reject('unknown_command', 'Unknown elevation command');
    elev = elevationSchema.parse(elev);
    const diagnostics = validate(shell, plan, modules, this.project(), elev);
    if (diagnostics.length && (!o['allow-violations'] || action === 'validate')) throw new DomainError(diagnostics);
    if (action === 'validate') return { data: { valid: true }, diagnostics };
    const phases = this.staleFrom('elevations'); phases.find(p => p.id === 'elevations')!.status = 'active';
    const drawingShell = { ...shell, ceiling_zones: shell.ceiling_zones.map(z => ({ ...z, plenum_reserve_override_mm: z.plenum_reserve_override_mm ?? this.project().rules.default_plenum_reserve_mm })) };
    const changes = { 'drawings/elevations.state.json': json(elev), ...elevationSvgs(drawingShell, plan, modules, elev), '.ce/phases.json': json(phases) };
    this.store.commit(changes); return { data: elev, diagnostics, artifacts: Object.keys(changes) };
  }
  async build(o: Options): Promise<Result> {
    const shell = this.shell(); this.checkBinding(shell);
    for (const id of ['survey', 'modules', 'floorplan', 'elevations']) if (this.phases().find(p => p.id === id)?.status !== 'completed') reject('phase_incomplete', `${id} must be completed before building`);
    if (this.elev().bound_floorplan_sha256 !== sha256(this.plan())) reject('stale_elevations', 'Run ce elev sync');
    const diagnostics = validate(shell, this.plan(), this.modules(), this.project(), this.elev());
    if (diagnostics.length) throw new DomainError(diagnostics);
    const hvac = this.hvac();
    if (hvac?.instances.length) {
      this.checkHvacState(hvac);
      for (const id of ['hvac_modules', 'hvac_plan', 'hvac_elev']) if (this.phases().find(p => p.id === id)?.status !== 'completed') reject('phase_incomplete', `${id} must be completed before building HVAC`);
    }
    const built = compile(this.project(), shell, this.plan(), this.modules(), this.elev(), hvac?.instances);
    const verification = await verifyIfc(built.content, Boolean(o['validate-ids']));
    const clash = await checkMepClashes(built.content, hvac?.instances.length ?? 0);
    const report = { input_sha256: built.input_sha256, ifc_sha256: sha256(built.content), verification, clash };
    const phases = this.phases(); phases.find(p => p.id === 'model3d')!.status = 'active';
    const artifacts = { 'model/shop.ifc': built.content, 'model/selection.json': json(built.selection), '.ce/build.json': json(report), '.ce/phases.json': json(phases), 'drawings/floorplan.svg': planSvg(shell, this.plan(), this.modules(), []) };
    this.store.commit(artifacts); return { data: report, artifacts: Object.keys(artifacts) };
  }
  checkHvacState(hvac: z.infer<typeof hvacSchema>) {
    const shell = this.shell(); this.checkBinding(shell);
    if (hvac.bound_shell_sha256 !== shell.shell_sha256 || hvac.bound_floorplan_sha256 !== sha256(this.plan())) reject('stale_hvac', 'HVAC bindings are stale; import a rebased state');
    const ids = new Set(this.plan().instances.map(i => i.id));
    for (const i of hvac.instances) {
      if (ids.has(i.id)) reject('duplicate_instance', 'HVAC IDs must be unique across scopes'); ids.add(i.id);
      const m = this.modules().find(m => m.id === i.module_id); if (!m || m.ifc_class === 'IfcFurnitureType') reject('invalid_hvac_module', 'HVAC instances require duct/terminal modules');
      if (i.snap) reject('hvac_snap', 'HVAC uses explicit world positions; remove snap');
      if (totalArea(difference([footprint(i, m)], [shell.interior_polygon])) > 0.001) reject('out_of_shell', 'HVAC footprint outside shell');
    }
  }
  async hvacCommand(action: string, args: string[], o: Options): Promise<Result> {
    if (!this.phases().some(p => p.id === 'hvac_modules')) reject('scope_missing', 'Append hvac scope first');
    const state = action === 'import' ? hvacSchema.parse(readInput(args[0] ?? required(o, 'file'))) : this.hvac()!;
    if (!['import', 'validate'].includes(action)) reject('unknown_command', 'Use hvac import or validate');
    this.checkHvacState(state);
    const built = compile(this.project(), this.shell(), this.plan(), this.modules(), this.elev(), state.instances);
    const report = await checkMepClashes(built.content, state.instances.length);
    const hash = sha256({ hvac: state, plan: this.plan(), modules: this.modules(), shell: this.shell(), elev: this.elev() });
    const changes: Record<string, string> = { '.ce/hvac-validation.json': json({ input_sha256: hash, report }) };
    if (action === 'import') { changes['drawings/hvac.state.json'] = json(state); const phases = this.staleFrom('hvac_plan'); phases.find(p => p.id === 'hvac_plan')!.status = 'active'; changes['.ce/phases.json'] = json(phases); }
    this.store.commit(changes); return { data: report, artifacts: Object.keys(changes) };
  }
  run(command: string, action: string, args: string[], o: Options): Result {
    if (command === 'init') return this.init(o);
    this.project();
    if (this.store.exists('survey/shell.locked.json') && !['status', 'undo', 'survey'].includes(command) && !(command === 'phase' && action === 'reopen')) this.shell();
    if (command === 'status') return this.status();
    if (command === 'undo') return { data: { restored: this.store.undo() } };
    if (command === 'survey') return this.surveyCommand(action, args, o);
    if (command === 'phase') return this.phase(action, args, o);
    if (command === 'module') return this.moduleCommand(action, args, o);
    if (command === 'plan') return this.planCommand(action, args, o);
    if (command === 'elev') return this.elevCommand(action, args, o);
    reject('unknown_command', `Unknown command ${command}`);
  }
}
