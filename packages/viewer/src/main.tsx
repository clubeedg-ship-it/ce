import React, { useEffect, useRef, useState } from 'react';
import { createRoot } from 'react-dom/client';
import './style.css';
type Manifest = { token: string; svg: string[]; modules: { id: string; provenance?: string }[]; model: boolean };
async function get(url: string) { const r = await fetch(url); if (!r.ok) throw new Error(await r.text()); return r.json(); }
function View3D({ token, version, choose }: { token: string; version: number; choose: (value: any) => void }) {
  const canvas = useRef<HTMLCanvasElement>(null), state = useRef<any>(null), [error, setError] = useState(''), [message, setMessage] = useState('Initializing WebGPU…');
  useEffect(() => {
    let disposed = false, frame = 0;
    let renderer: import('@ifc-lite/renderer').Renderer | undefined, processor: import('@ifc-lite/geometry').GeometryProcessor | undefined;
    const element = canvas.current!;
    const observer = new ResizeObserver(() => renderer?.resize(element.clientWidth, element.clientHeight)); observer.observe(element);
    const init = async () => {
      const [{ Renderer }, { GeometryProcessor }] = await Promise.all([import('@ifc-lite/renderer'), import('@ifc-lite/geometry')]);
      if (disposed) return;
      renderer = new Renderer(element); await renderer.init(); if (disposed) { renderer.destroy(); return; }
      processor = new GeometryProcessor({ preferNative: false, enableInstancing: false }); await processor.init();
      if (disposed) { processor.dispose(); renderer.destroy(); return; }
      state.current = { renderer, processor, loaded: false, hidden: new Set<number>(), selected: null, map: [], loading: Promise.resolve() };
      (window as any).ce3d = state.current;
      const render = () => { if (!disposed) { renderer!.render({ clearColor: [0.94, 0.95, 0.96, 1], hiddenIds: state.current?.hidden, selectedId: state.current?.selected }); frame = requestAnimationFrame(render); } }; render();
      await reload();
    };
    async function reload() {
      const s = state.current; if (!s || disposed) return;
      document.documentElement.dataset.ready = 'false';
      s.loading = s.loading.then(async () => {
        if (disposed) return;
        setMessage('Parsing IFC and compiling geometry…');
        const [response, mapping, { parseModel }] = await Promise.all([fetch('/api/model.ifc'), get('/api/selection-map'), import('@ifc-lite/parser')]);
        if (!response.ok) throw new Error('No IFC model. Run ce build.');
        const bytes = new Uint8Array(await response.arrayBuffer());
        const parsed = await parseModel(bytes); if (parsed.report.completeness !== 'complete') throw new Error('IFC parser reported incomplete data');
        const geometry = await s.processor.process(bytes); if (disposed) return;
        if (!geometry.meshes.length) throw new Error('IFC produced no renderable meshes');
        const camera = s.renderer.getCamera(), pose = { position: camera.getPosition(), target: camera.getTarget(), up: camera.getUp() };
        s.renderer.getScene().clear(); const upload = s.renderer.loadGeometry(geometry); if (!upload.ok) throw new Error('GPU upload failed: ' + upload.reason);
        s.map = mapping.map((item: any) => ({ ...item, GlobalId: parsed.store.entities.getGlobalId(item.express_id) }));
        s.hidden = new Set(geometry.meshes.filter((m: any) => parsed.store.entities.getTypeName(m.expressId) === 'IfcSpace' || mapping.some((item: any) => item.express_id === m.expressId && item.name.startsWith('cz_'))).map((m: any) => m.expressId));
        s.renderer.resize(element.clientWidth, element.clientHeight);
        if (s.loaded) { camera.setPosition(pose.position.x, pose.position.y, pose.position.z); camera.setTarget(pose.target.x, pose.target.y, pose.target.z); camera.setUp(pose.up.x, pose.up.y, pose.up.z); }
        else {
          s.renderer.fitToView();
          const position = camera.getPosition(), target = camera.getTarget(), distance = Math.hypot(position.x - target.x, position.y - target.y, position.z - target.z);
          camera.setPosition(target.x + distance * 0.3, target.y + distance * 0.89, target.z + distance * 0.34);
        }
        s.loaded = true; s.mesh_count = geometry.meshes.length; s.reload_count = (s.reload_count ?? 0) + 1;
        setMessage(`${geometry.meshes.length} meshes · ceilings hidden · drag to orbit, Shift-drag to pan`);
        await new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(resolve))); if (!disposed) document.documentElement.dataset.ready = 'true';
      }).catch((e: Error) => { if (!disposed) { setError(e.message); document.documentElement.dataset.ready = 'false'; } });
      await s.loading;
    }
    const event = () => void reload(); window.addEventListener('ce-reload-ifc', event);
    void init().catch(e => { if (!disposed) setError(e.message); });
    return () => { disposed = true; cancelAnimationFrame(frame); observer.disconnect(); window.removeEventListener('ce-reload-ifc', event); processor?.dispose(); renderer?.destroy(); state.current = null; delete (window as any).ce3d; };
  }, []);
  const pointer = useRef<{ x: number; y: number; moved: boolean } | null>(null);
  return <section className="viewport"><div className="viewport-note">{message}</div>{error && <div data-error className="error">{error}</div>}<canvas ref={canvas} aria-label="IFC WebGPU model" onPointerDown={e => { pointer.current = { x: e.clientX, y: e.clientY, moved: false }; e.currentTarget.setPointerCapture(e.pointerId); }} onPointerMove={e => { const p = pointer.current, s = state.current; if (!p || !s) return; const dx = e.clientX - p.x, dy = e.clientY - p.y; if (Math.abs(dx) + Math.abs(dy) > 1) p.moved = true; const camera = s.renderer.getCamera(); e.shiftKey ? camera.pan(dx, dy, false) : camera.orbit(dx, dy, false); p.x = e.clientX; p.y = e.clientY; }} onPointerUp={async e => { const p = pointer.current; pointer.current = null; const s = state.current; if (!s || !p || p.moved) return; const rect = e.currentTarget.getBoundingClientRect(); const hit = await s.renderer.pick(e.clientX - rect.left, e.clientY - rect.top, { hiddenIds: s.hidden }); if (hit) { s.selected = hit.expressId; const item = s.map.find((m: any) => m.express_id === hit.expressId); if (item) choose(item); } }} onWheel={e => { state.current?.renderer.getCamera().zoom(e.deltaY, false); }} /></section>;
}
function SvgCanvas({ file, version, choose, layers }: { file: string; version: number; choose: (v: any) => void; layers: string[] }) {
  const [content, setContent] = useState(''), [error, setError] = useState(''), [zoom, setZoom] = useState(1), [pan, setPan] = useState([0, 0]);
  const host = useRef<HTMLDivElement>(null), drag = useRef<number[] | null>(null);
  useEffect(() => { let active = true; document.documentElement.dataset.ready = 'false'; fetch('/api/svg/' + file).then(async r => { if (!r.ok) throw new Error('Drawing unavailable: ' + file); return r.text(); }).then(text => { if (active) { setContent(text); setError(''); requestAnimationFrame(() => document.documentElement.dataset.ready = 'true'); } }).catch(e => active && setError(e.message)); return () => { active = false; }; }, [file, version]);
  useEffect(() => { host.current?.querySelectorAll<SVGElement>('[data-layer]').forEach(g => g.style.display = layers.includes(g.dataset.layer!) ? '' : 'none'); }, [layers, content]);
  return <div className="svg-canvas" onWheel={e => setZoom(z => Math.max(0.1, Math.min(20, z * (e.deltaY < 0 ? 1.15 : 0.87))))} onPointerDown={e => { if (e.shiftKey) { drag.current = [e.clientX, e.clientY, ...pan]; e.currentTarget.setPointerCapture(e.pointerId); } }} onPointerMove={e => { const p = drag.current; if (p) setPan([p[2] + e.clientX - p[0], p[3] + e.clientY - p[1]]); }} onPointerUp={() => drag.current = null} onClick={e => { const g = (e.target as Element).closest('[data-id]') as HTMLElement; if (g) choose({ instance_id: g.dataset.id, module_id: g.dataset.module }); }}>
    {error ? <div data-error>{error}</div> : <div ref={host} className="svg-inner" style={{ transform: `translate(${pan[0]}px,${pan[1]}px) scale(${zoom})` }} dangerouslySetInnerHTML={{ __html: content }} />}
    <button className="reset" onClick={() => { setZoom(1); setPan([0, 0]); }}>Fit drawing</button>
  </div>;
}
function App() {
  const params = new URLSearchParams(location.search), [tab, setTab] = useState(params.get('tab') ?? '2d'), [manifest, setManifest] = useState<Manifest | null>(null), [version, setVersion] = useState(0), [selected, setSelected] = useState<any>(null), [error, setError] = useState(''), [drawing, setDrawing] = useState(params.get('wall') ? `drawings/elev_${params.get('wall')}.svg` : 'drawings/floorplan.svg');
  const [layers, setLayers] = useState(['shell', 'ceiling_zones', 'clearances', 'dimensions', 'ids']);
  useEffect(() => {
    const refresh = () => { void get('/api/manifest').then(setManifest).catch(e => setError(e.message)); setVersion(v => v + 1); };
    refresh(); const events = new EventSource('/api/events');
    events.addEventListener('reload-svg', refresh); events.addEventListener('reload-ifc', () => { refresh(); window.dispatchEvent(new Event('ce-reload-ifc')); });
    events.addEventListener('selected', e => setSelected(JSON.parse((e as MessageEvent).data)));
    events.addEventListener('focus', e => { const { id } = JSON.parse((e as MessageEvent).data); document.querySelectorAll('[data-id]').forEach(el => { if ((el as HTMLElement).dataset.id === id) { el.classList.add('focused'); el.scrollIntoView({ block: 'center' }); } }); const s = (window as any).ce3d, item = s?.map.find((i: any) => i.instance_id === id); if (item) s.selected = item.express_id; });
    return () => events.close();
  }, []);
  useEffect(() => { document.documentElement.dataset.ready = 'false'; if (tab === 'modules' && manifest) requestAnimationFrame(() => document.documentElement.dataset.ready = 'true'); }, [tab, manifest]);
  const choose = async (value: any) => { if (!manifest) return; const response = await fetch('/api/selected', { method: 'POST', headers: { 'Content-Type': 'application/json', 'X-CE-Token': manifest.token }, body: JSON.stringify(value) }); if (response.ok) setSelected(await response.json()); else setSelected(value); };
  return <><header><div className="brand">ce<span>retail engineering · mm</span></div><nav>{['audit', 'modules', '2d', '3d'].map(name => <button key={name} className={tab === name ? 'active' : ''} onClick={() => setTab(name)}>{name === '2d' ? '2D workspace' : name === '3d' ? '3D WebGPU' : name}</button>)}</nav><span className="live">● Live</span></header><main><aside><h2>Inspector</h2>{selected ? <pre>{JSON.stringify(selected, null, 2)}</pre> : <p>Select an element to inspect its identity.</p>}<h2>Layers</h2>{['shell', 'ceiling_zones', 'clearances', 'dimensions', 'ids'].map(name => <label key={name}><input type="checkbox" checked={layers.includes(name)} onChange={e => setLayers(e.target.checked ? [...layers, name] : layers.filter(l => l !== name))}/>{name.replaceAll('_', ' ')}</label>)}{tab === '2d' && <><h2>Drawings</h2><select value={drawing} onChange={e => setDrawing(e.target.value)}>{manifest?.svg.filter(f => f.startsWith('drawings/')).map(f => <option key={f} value={f}>{f.split('/')[1]}</option>)}</select></>}<p className="hint">Scroll to zoom. Shift-drag to pan. All drawing units are millimetres.</p></aside><article>{error && <div data-error>{error}</div>}{manifest && <>{tab === 'audit' && <SvgCanvas file="survey/survey_elev.svg" version={version} choose={choose} layers={layers}/>}{tab === 'modules' && <div className="module-grid">{manifest.modules.map(m => <section key={m.id}><h2>{m.id}</h2><img src={`/api/svg/modules/${m.id}.plan.svg?v=${version}`}/><img src={`/api/svg/modules/${m.id}.elev.svg?v=${version}`}/><p>{m.provenance}</p></section>)}</div>}{tab === '2d' && <SvgCanvas file={drawing} version={version} choose={choose} layers={layers}/>}{tab === '3d' && <View3D token={manifest.token} version={version} choose={choose}/>}</>}</article></main></>;
}
createRoot(document.getElementById('root')!).render(<App/>);
