import http from 'node:http';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { createServer } from 'vite';
import { Engine } from '../../core/src/engine.ts';
import { DomainError } from '../../core/src/errors.ts';
const [root, port, token] = process.argv.slice(2);
const engine = new Engine(root), clients = new Set<http.ServerResponse>();
const vite = await createServer({ configFile: fileURLToPath(new URL('../vite.config.ts', import.meta.url)), server: { middlewareMode: true }, appType: 'spa' });
let selected: unknown = null;
const send = (event: string, data: unknown = {}) => { for (const client of clients) client.write(`event: ${event}\ndata: ${JSON.stringify(data)}\n\n`); };
const server = http.createServer(async (req, res) => {
  const url = new URL(req.url ?? '/', 'http://127.0.0.1');
  const reply = (data: unknown, status = 200) => { res.writeHead(status, { 'Content-Type': 'application/json', 'Cache-Control': 'no-store' }); res.end(JSON.stringify(data)); };
  try {
    if (!url.pathname.startsWith('/api/')) { vite.middlewares(req, res); return; }
    if (req.method === 'POST' && req.headers['x-ce-token'] !== token) { reply({ error: 'Forbidden' }, 403); return; }
    if (url.pathname === '/api/health') { reply({ root, pid: process.pid }); return; }
    if (url.pathname === '/api/events') {
      res.writeHead(200, { 'Content-Type': 'text/event-stream', 'Cache-Control': 'no-cache', Connection: 'keep-alive' }); res.write(': connected\n\n'); clients.add(res); req.on('close', () => clients.delete(res)); return;
    }
    if (url.pathname === '/api/manifest') {
      reply({ token, modules: engine.modules(), svg: [...engine.store.list('survey', '.svg').map(f => 'survey/' + f), ...engine.store.list('modules', '.svg').map(f => 'modules/' + f), ...engine.store.list('drawings', '.svg').map(f => 'drawings/' + f)], model: engine.store.exists('model/shop.ifc') }); return;
    }
    if (url.pathname === '/api/status') { try { reply(engine.status()); } catch (e) { if (e instanceof DomainError) reply({ data: e.data, diagnostics: e.diagnostics }); else throw e; } return; }
    if (url.pathname === '/api/selection-map') { reply(engine.store.exists('model/selection.json') ? engine.store.read('model/selection.json') : []); return; }
    if (url.pathname === '/api/selected' && req.method === 'GET') { reply(selected); return; }
    if (req.method === 'POST') {
      let body = ''; for await (const chunk of req) { body += chunk; if (body.length > 65536) { reply({ error: 'Body too large' }, 413); return; } }
      const data = body ? JSON.parse(body) : {};
      if (url.pathname === '/api/selected') {
        const map = engine.store.exists('model/selection.json') ? engine.store.read<any[]>('model/selection.json') : [];
        const instance = engine.plan().instances.find(i => i.id === data.instance_id);
        const match = map.find(s => s.express_id === data.express_id || s.instance_id === data.instance_id || s.GlobalId === data.GlobalId || s.name === data.instance_id);
        if (!match && !instance) { reply({ error: 'Unknown selection' }, 422); return; }
        selected = match ?? { instance_id: instance!.id, module_id: instance!.module_id, GlobalId: null, express_id: null };
        send('selected', selected); reply(selected); return;
      }
      if (url.pathname === '/api/focus') { send('focus', data); reply({ focused: data.id }); return; }
      if (url.pathname === '/api/stop') { reply({ stopped: true }); setTimeout(() => void shutdown(), 50); return; }
      reply({ error: 'Unknown endpoint' }, 404); return;
    }
    let file: string | undefined, type: string;
    if (url.pathname === '/api/model.ifc') { file = 'model/shop.ifc'; type = 'application/x-step'; }
    else if (url.pathname.startsWith('/api/svg/')) { file = decodeURIComponent(url.pathname.slice('/api/svg/'.length)); type = 'image/svg+xml'; if (!/^(survey|modules|drawings)\/[A-Za-z0-9_-]+(?:\.plan|\.elev)?\.svg$/.test(file)) { reply({ error: 'Invalid SVG path' }, 400); return; } }
    else { reply({ error: 'Unknown endpoint' }, 404); return; }
    if (!engine.store.exists(file)) { reply({ error: 'Artifact unavailable' }, 404); return; }
    res.writeHead(200, { 'Content-Type': type, 'Cache-Control': 'no-store' }); fs.createReadStream(engine.store.file(file)).pipe(res);
  } catch (e) { if (!res.headersSent) reply({ error: e instanceof Error ? e.message : String(e) }, 500); else res.end(); }
});
const watcher = fs.watch(root, { recursive: true }, (_, filename) => {
  const name = String(filename ?? '').replaceAll('\\', '/');
  if (name === '.ce/build.json') { clearTimeout(ifcReload); ifcReload = setTimeout(() => send('reload-ifc'), 100); }
  else if (/^(drawings|survey|modules)\/.+\.svg$/.test(name)) send('reload-svg');
});
let ifcReload: ReturnType<typeof setTimeout>;
const heartbeat = setInterval(() => { for (const client of clients) client.write(': heartbeat\n\n'); }, 15000);
async function shutdown() { watcher.close(); clearInterval(heartbeat); for (const c of clients) c.end(); await vite.close(); server.close(); if (engine.store.exists('.ce/viewer.pid') && engine.store.read('.ce/viewer.pid').pid === process.pid) fs.rmSync(engine.store.file('.ce/viewer.pid')); process.exit(0); }
process.on('SIGTERM', () => void shutdown()); process.on('SIGINT', () => void shutdown());
server.on('error', e => { process.send?.({ error: e.message }); void vite.close().finally(() => process.exit(1)); });
server.listen(Number(port), '127.0.0.1', () => { const address = server.address() as { port: number }; const metadata = { pid: process.pid, port: address.port, url: `http://127.0.0.1:${address.port}`, token, root }; fs.writeFileSync(engine.store.file('.ce/viewer.pid'), JSON.stringify(metadata)); process.send?.(metadata); });
