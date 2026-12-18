import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { execFile } from 'node:child_process';
import { promisify } from 'node:util';
import { setTimeout } from 'node:timers/promises';
import { chromium } from 'playwright';
import { it, expect } from 'vitest';
import { fixture } from './helpers.ts';
import { json, ifcGuid } from '../packages/core/src/hash.ts';
const exec = promisify(execFile);
it('runs the complete CLI workflow and proves WebGPU picking, SSE camera preservation, and snapshots', async () => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'ce-e2e-'));
  const cli = path.resolve('packages/cli/src/index.ts');
  fs.mkdirSync('test-results', { recursive: true });
  const progress = (step: string) => fs.appendFileSync('test-results/e2e-progress.log', `${new Date().toISOString()} ${step}\n`);
  const call = async (...args: string[]) => { progress(args.slice(0, 3).join(' ')); try { const result = await exec(process.execPath, ['--import', 'tsx', cli, '--root', root, ...args], { timeout: 120000 }); progress('ok'); return JSON.parse(result.stdout); } catch (e: any) { throw new Error(`${args.join(' ')}: ${e.stdout ? JSON.parse(e.stdout).diagnostics.map((d: any) => d.code + ': ' + d.message).join('; ') : e.message}`); } };
  let browser: Awaited<ReturnType<typeof chromium.launch>> | undefined, started = false;
  try {
    await call('init', '--name', 'synthetic-e2e');
    expect(fs.readFileSync(path.join(root, '.pi/skills/ce/SKILL.md'), 'utf8')).toContain('Never invent');
    await call('survey', 'import', fixture('survey-synthetic-locked', 'survey.json'), '--skeleton', fixture('survey-synthetic-locked', 'skeleton.json'));
    await call('survey', 'lock'); await call('phase', 'complete', 'survey');
    for (const f of fs.readdirSync(fixture('modules-actual-couture', ''))) await call('module', 'define', fixture('modules-actual-couture', f));
    await call('phase', 'complete', 'modules');
    const instances = [
      ['bay', 'MOD-BAY-GARMENT-1200', 1000, 20], ['shirt', 'MOD-BAY-SHIRT-GRID', 2400, 20], ['shoe', 'MOD-BAY-SHOE-SLAT', 6000, 20], ['mirror', 'MOD-MIRROR-FULL', 7300, 20], ['glass', 'MOD-ISLAND-GLASS', 10000, 2255], ['table', 'MOD-TABLE-NEST', 13000, 2255], ['lounge', 'MOD-LOUNGE-SET', 20000, 2255], ['pos', 'MOD-POS-COUNTER', 22000, 20],
    ].map(([id, module_id, x, y]) => ({ op: 'place', instance: { id, module_id, x, y, rot_deg: 0 } }));
    const batch = path.join(root, 'batch.json'); fs.writeFileSync(batch, json(instances));
    await call('plan', 'batch', batch); await call('phase', 'complete', 'floorplan'); await call('elev', 'sync'); await call('phase', 'complete', 'elevations');
    await call('build', '--validate-ids');
    const first = fs.readFileSync(path.join(root, 'model/shop.ifc'), 'utf8'), firstSvg = fs.readFileSync(path.join(root, 'drawings/floorplan.svg'), 'utf8'); await setTimeout(2100); await call('build'); expect(fs.readFileSync(path.join(root, 'model/shop.ifc'), 'utf8') === first).toBe(true); expect(fs.readFileSync(path.join(root, 'drawings/floorplan.svg'), 'utf8') === firstSvg).toBe(true);
    const server = await call('view', 'serve', '--port', '0'); started = true;
    browser = await chromium.launch({ headless: true, args: ['--enable-unsafe-webgpu', '--enable-features=Vulkan', '--use-angle=swiftshader'] });
    const page = await browser.newPage({ viewport: { width: 1600, height: 1000 } });
    const errors: string[] = []; page.on('pageerror', e => errors.push(e.message));
    await page.goto(server.data.url + '/?tab=3d');
    await page.waitForFunction(() => document.documentElement.dataset.ready === 'true' || document.querySelector('[data-error]'), undefined, { timeout: 90000 });
    const error = await page.locator('[data-error]').count() ? await page.locator('[data-error]').textContent() : null;
    if (error) throw new Error(error + '\n' + errors.join('\n') + '\n' + fs.readFileSync(path.join(root, '.ce/viewer.log'), 'utf8').slice(-4000));
    expect(await page.evaluate(() => (window as any).ce3d.mesh_count)).toBeGreaterThan(10);
    // Look down on the glass island, then click the projected physical top surface.
    const screen = await page.evaluate(async () => {
      const s = (window as any).ce3d, canvas = document.querySelector('canvas')!, camera = s.renderer.getCamera();
      const item = s.map.find((i: any) => i.instance_id === 'glass');
      const parts = s.renderer.getScene().getMeshDataPieces(item.express_id), min = [Infinity, Infinity, Infinity], max = [-Infinity, -Infinity, -Infinity];
      for (const mesh of parts) for (let j = 0; j < mesh.positions.length; j += 3) for (let axis = 0; axis < 3; axis++) { const v = mesh.positions[j + axis] + (mesh.origin?.[axis] ?? 0); min[axis] = Math.min(min[axis], v); max[axis] = Math.max(max[axis], v); }
      const center = { x: (min[0] + max[0]) / 2, y: max[1], z: (min[2] + max[2]) / 2 }, scale = Math.max(...max.map((v, j) => v - min[j]));
      camera.setPosition(center.x, center.y + scale * 5, center.z + scale * 3); camera.setTarget(center.x, center.y, center.z);
      await new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(resolve)));
      return camera.projectToScreen(center, canvas.clientWidth, canvas.clientHeight);
    });
    expect(screen).not.toBeNull();
    const canvas = await page.locator('canvas').boundingBox(); await page.mouse.click(canvas!.x + screen!.x, canvas!.y + screen!.y);
    try { await page.waitForFunction(() => Boolean(document.querySelector('pre')?.textContent?.includes('glass')), undefined, { timeout: 15000 }); }
    catch (e) { await page.screenshot({ path: 'test-results/pick-failure.png' }); fs.writeFileSync('test-results/pick-debug.json', json(await page.evaluate(() => { const s = (window as any).ce3d; return { map: s.map, hidden: [...s.hidden], selected: s.selected, camera: { p: s.renderer.getCamera().getPosition(), t: s.renderer.getCamera().getTarget() } }; }))); throw e; }
    const selected = await call('view', 'selected'); expect(selected.data.instance_id).toBe('glass');
    const project = JSON.parse(fs.readFileSync(path.join(root, '.ce/project.json'), 'utf8')); expect(selected.data.GlobalId).toBe(ifcGuid(project.project_namespace, 'inst:glass'));
    const pose = await page.evaluate(() => { const c = (window as any).ce3d.renderer.getCamera(); return { p: c.getPosition(), t: c.getTarget(), reloads: (window as any).ce3d.reload_count }; });
    await call('plan', 'move', '--id', 'bay', '--x', '1050', '--y', '20'); await call('phase', 'complete', 'floorplan'); await call('elev', 'sync'); await call('phase', 'complete', 'elevations'); await call('build');
    await page.waitForFunction(n => (window as any).ce3d.reload_count > n, pose.reloads, { timeout: 60000 });
    const after = await page.evaluate(() => { const c = (window as any).ce3d.renderer.getCamera(); return { p: c.getPosition(), t: c.getTarget() }; }); expect(after).toEqual({ p: pose.p, t: pose.t });
    const snapshot = await call('view', 'snap', '--tab', '3d');
    const png = fs.readFileSync(path.join(root, snapshot.artifacts[0])); expect(png.subarray(0, 8).toString('hex')).toBe('89504e470d0a1a0a'); expect(png.length).toBeGreaterThan(20000);
    fs.mkdirSync('test-results', { recursive: true }); fs.writeFileSync('test-results/synthetic-3d.png', png);
    const planSnap = await call('view', 'snap', '--tab', '2d'); fs.copyFileSync(path.join(root, planSnap.artifacts[0]), 'test-results/synthetic-2d.png');
    await call('phase', 'complete', 'model3d');
    const appended = await call('phase', 'append', '--scope', 'hvac'); expect(appended.data.phases.some((p: any) => p.id === 'hvac_3d')).toBe(true);
  } catch (e) {
    fs.mkdirSync('test-results', { recursive: true });
    if (fs.existsSync(path.join(root, '.ce/viewer.log'))) fs.copyFileSync(path.join(root, '.ce/viewer.log'), 'test-results/viewer.log');
    throw e;
  } finally { await browser?.close(); if (started) await call('view', 'stop').catch(() => undefined); fs.rmSync(root, { recursive: true, force: true }); }
}, 300000);
