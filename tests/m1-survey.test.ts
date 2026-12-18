import fs from 'node:fs';
import path from 'node:path';
import { spawnSync } from 'node:child_process';
import { describe, it, expect } from 'vitest';
import { project, fixture } from './helpers.ts';
import { solve } from '../packages/core/src/survey.ts';
import { json, sha256 } from '../packages/core/src/hash.ts';

describe('M1 survey and state', () => {
  it('preserves the incomplete real ledger and refuses locking without writing artifacts', () => {
    const p = project(); try {
      p.run('survey', 'import', [fixture('survey-real-blocked', 'survey.json')], { skeleton: fixture('survey-real-blocked', 'skeleton.json') });
      const gaps = p.run('survey', 'gaps').data.gaps;
      for (const id of ['M17', 'M18', 'M25', 'M08', 'M09', 'OBS-02', 'OBS-09', 'OBS-10', 'OBS-11']) expect(gaps.some((d: any) => d.ids?.includes(id))).toBe(true);
      expect(p.e.survey().records.find(r => r.id === 'M25')!.readings!.map(r => r.value_mm)).toEqual([2500, 2590]);
      const history = p.e.store.list('.ce/history');
      expect(() => p.run('survey', 'lock')).toThrow();
      expect(p.e.store.exists('survey/shell.locked.json')).toBe(false);
      expect(p.e.store.list('.ce/history')).toEqual(history);
    } finally { p.cleanup(); }
  });
  it('locks synthetic geometry and immediately detects a manual source edit', () => {
    const p = project(true); try {
      const shell = p.e.shell(); expect(shell.ceiling_zones.find(z => z.id === 'cz_front')!.clear_height_mm).toBe(3464);
      p.run('phase', 'complete', ['survey']);
      const s = p.e.survey(); s.assumptions[0].rationale += ' changed'; fs.writeFileSync(path.join(p.root, 'survey/survey.json'), json(s));
      expect(() => p.run('status')).toThrow(/source has changed/);
      expect(() => p.e.shell()).toThrow();
    } finally { p.cleanup(); }
  });
  it('blocks unbound geometry and over-constrained spans', () => {
    const p = project(true); try {
      const s = p.e.survey(), k = p.e.skeleton();
      expect(() => solve(s, { ...k, geometry: { ...k.geometry, entry_corridor_anchor: [1234, null] } }, 5)).toThrow(/unbound/);
      expect(() => solve(s, { ...k, constraints: [{ id: 'mismatch', left: { assumption: s.assumptions[0].id }, right: 0 }] }, 5)).toThrow(/spans disagree/);
    } finally { p.cleanup(); }
  });
  it('rejects overlapping or uncovered ceiling zones and self-intersecting boundaries', () => {
    const p = project(true); try {
      const s = p.e.survey(), k: any = p.e.skeleton();
      const duplicate = structuredClone(k); duplicate.geometry.ceiling_zones.push({ ...duplicate.geometry.ceiling_zones[0], id: 'duplicate' });
      expect(() => solve(s, duplicate, 5)).toThrow(/overlap/);
      const uncovered = structuredClone(k); uncovered.geometry.ceiling_zones.pop();
      expect(() => solve(s, uncovered, 5)).toThrow(/entire shell/);
      const crossing = structuredClone(k); [crossing.geometry.interior_polygon[1], crossing.geometry.interior_polygon[2]] = [crossing.geometry.interior_polygon[2], crossing.geometry.interior_polygon[1]];
      expect(() => solve(s, crossing, 5)).toThrow(/simple/);
    } finally { p.cleanup(); }
  });
  it('records each assumption, logs approval, and undo restores all affected files', () => {
    const p = project(); try {
      const before = sha256(p.e.survey());
      p.run('survey', 'assume', [], { id: 'A01', target: 'drop', param: 'station_x_mm', axis: 'X', datum: 'facade', value: '10500', rationale: 'owner approved provisional station', by: 'owner' });
      expect(p.e.survey().assumptions[0].verify_on_site).toBe(true);
      expect(p.e.project().decisions_log).toHaveLength(1);
      p.run('undo'); expect(sha256(p.e.survey())).toBe(before); expect(p.e.project().decisions_log).toHaveLength(0);
    } finally { p.cleanup(); }
  });
  it('enforces phase order and reopening invalidates downstream phases', () => {
    const p = project(true); try {
      expect(() => p.run('phase', 'complete', ['modules'])).toThrow(/Upstream/);
      p.run('phase', 'complete', ['survey']); p.run('phase', 'reopen', ['survey']);
      expect(p.e.phases().filter(p => p.id !== 'survey').every(p => p.status === 'stale')).toBe(true);
    } finally { p.cleanup(); }
  });
  it('CLI emits exactly one JSON object and distinguishes domain and IO errors', () => {
    const p = project(); try {
      const cli = path.resolve('packages/cli/src/index.ts');
      const call = (args: string[]) => spawnSync(process.execPath, ['--import', 'tsx', cli, '--root', p.root, ...args], { encoding: 'utf8' });
      const ok = call(['status']); expect(ok.status).toBe(0); expect(JSON.parse(ok.stdout).ok).toBe(true);
      const executable = spawnSync(process.execPath, [path.resolve('packages/cli/bin/ce.mjs'), 'status'], { cwd: p.root, encoding: 'utf8' }); expect(executable.status).toBe(0); expect(JSON.parse(executable.stdout).ok).toBe(true);
      const domain = call(['survey', 'lock']); expect(domain.status).toBe(2); expect(JSON.parse(domain.stdout).exit_code).toBe(2);
      const io = call(['survey', 'import', '/nonexistent/ce.json']); expect(io.status).toBe(1); expect(JSON.parse(io.stdout).exit_code).toBe(1);
    } finally { p.cleanup(); }
  });
});
