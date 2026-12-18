import { GeometryProcessor } from '@ifc-lite/geometry';
import { openModel } from '@ifc-lite/sdk/headless';
import { createClashEngine } from '@ifc-lite/clash';
import { elementsFromStep } from '@ifc-lite/clash/step';
import { reject } from '../errors.ts';
export async function checkMepClashes(content: string, expectedCount: number) {
  if (!expectedCount) return { checked_mep_elements: 0, clashes: [], coverage: [] };
  const bytes = new TextEncoder().encode(content), model = await openModel(bytes);
  const processor = new GeometryProcessor({ preferNative: false, enableInstancing: false });
  try {
    await processor.init(); const geometry = await processor.process(bytes);
    const adapter = elementsFromStep({ store: model.store, meshes: geometry.meshes, modelId: 'ce' });
    const result = await createClashEngine({ backend: 'ts' }).run(adapter.elements, [{ id: 'mep-interior', name: 'HVAC against interior and ceiling', a: 'IfcDuctSegment|IfcAirTerminal', b: 'IfcFurniture|IfcWall|IfcColumn|IfcSlab|IfcStairFlight|IfcBuildingElementProxy', mode: 'hard', tolerance: 0.001 }], { exclusions: adapter.exclusions, tolerance: 0.001 });
    const coverage = result.ruleCoverage?.[0];
    if (!coverage || coverage.matchedA !== expectedCount || !coverage.matchedB || result.truncated) reject('clash_incomplete', 'Clash checking did not cover all HVAC geometry', { coverage });
    if (result.clashes.length) reject('mep_clashes', 'HVAC intersects the interior/ceiling', { clashes: result.clashes });
    return { checked_mep_elements: coverage.matchedA, clashes: result.clashes, coverage: result.ruleCoverage };
  } finally { processor.dispose(); model.close(); }
}
