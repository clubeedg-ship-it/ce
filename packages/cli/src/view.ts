import fs from 'node:fs';
import path from 'node:path';
import { fork } from 'node:child_process';
import { randomUUID } from 'node:crypto';
import { fileURLToPath } from 'node:url';
import { chromium } from 'playwright';
import type { Engine, Options, Result } from '../../core/src/engine.ts';
import { required, numeric } from '../../core/src/engine.ts';
import { reject } from '../../core/src/errors.ts';

export async function serve(engine: Engine, port = 4173) {
  if (engine.store.exists('.ce/viewer.pid')) {
    const metadata = engine.store.read('.ce/viewer.pid');
    try { const health = await fetch(metadata.url + '/api/health', { signal: AbortSignal.timeout(1000) }).then(r => r.json()); if (health.root === engine.store.root && health.pid === metadata.pid) return metadata; } catch { /* Stale runtime metadata is replaced after the new listener binds. */ }
  }
  const token = randomUUID();
  const log = fs.openSync(engine.store.file('.ce/viewer.log'), 'a');
  const child = fork(fileURLToPath(new URL('../../viewer/src/server.ts', import.meta.url)), [engine.store.root, String(port), token], { detached: true, execArgv: ['--import', 'tsx'], stdio: ['ignore', log, log, 'ipc'] }); fs.closeSync(log);
  const result = await new Promise<any>((resolve, fail) => {
    const timeout = setTimeout(() => { child.kill(); fail(new Error('Viewer did not start within 30 seconds; inspect .ce/viewer.log')); }, 30000);
    child.once('error', error => { clearTimeout(timeout); fail(error); });
    child.once('exit', code => { clearTimeout(timeout); fail(new Error(`Viewer exited (${code}); inspect .ce/viewer.log`)); });
    child.once('message', (message: any) => { clearTimeout(timeout); if (message.error) fail(new Error(message.error)); else resolve(message); });
  });
  child.disconnect(); child.unref(); return result;
}
export async function view(engine: Engine, action: string, o: Options): Promise<Result> {
  engine.project();
  if (action === 'serve') return { data: await serve(engine, numeric(o, 'port', 4173)) };
  if (!engine.store.exists('.ce/viewer.pid')) reject('viewer_offline', 'Run ce view serve first');
  const metadata = engine.store.read('.ce/viewer.pid');
  const call = (endpoint: string, data?: unknown) => fetch(metadata.url + endpoint, { method: data === undefined ? 'GET' : 'POST', headers: { 'Content-Type': 'application/json', 'X-CE-Token': metadata.token }, body: data === undefined ? undefined : JSON.stringify(data), signal: AbortSignal.timeout(5000) }).then(async r => { if (!r.ok) throw new Error(await r.text()); return r.json(); });
  if (action === 'selected') return { data: await call('/api/selected') };
  if (action === 'focus') return { data: await call('/api/focus', { id: required(o, 'id') }) };
  if (action === 'stop') return { data: await call('/api/stop', {}) };
  if (action !== 'snap') reject('unknown_command', 'Unknown view command');
  const tab = required(o, 'tab'); if (!['audit', 'modules', '2d', '3d'].includes(tab)) reject('invalid_tab', 'Unknown snapshot tab');
  const browser = await chromium.launch({ headless: true, args: ['--enable-unsafe-webgpu', '--enable-features=Vulkan', '--use-angle=swiftshader'] });
  try {
    const page = await browser.newPage({ viewport: { width: 1600, height: 1000 }, deviceScaleFactor: 1 });
    await page.goto(`${metadata.url}/?tab=${tab}${o.wall ? '&wall=' + encodeURIComponent(String(o.wall)) : ''}`);
    await page.waitForFunction(() => document.documentElement.dataset.ready === 'true' || Boolean(document.querySelector('[data-error]')), undefined, { timeout: 90000 });
    const error = await page.locator('[data-error]').count() ? await page.locator('[data-error]').first().textContent() : null; if (error) throw new Error(error);
    await page.waitForFunction(() => [...document.images].every(image => image.complete && image.naturalWidth > 0), undefined, { timeout: 30000 });
    const file = `snapshots/${tab}-${Date.now()}-${randomUUID().slice(0, 8)}.png`;
    const buffer = await page.screenshot({ fullPage: true }); engine.store.commit({ [file]: buffer });
    return { data: { file, tab }, artifacts: [file] };
  } finally { await browser.close(); }
}
