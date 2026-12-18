# ce implementation ledger

New repository on `feat/ce-milestones`. No existing project files modified.
Rollback before subsequent user edits: remove `/Users/nano/work/ce`.

Implement M1 state/survey, M2 modules, M3 geometry/elevations, M4 IFC/viewer,
then M5 integration. Verify each with focused tests and commit separately.

The real ledger is incomplete and is never silently completed. All successful
end-to-end geometry uses an explicitly synthetic fixture. Starter modules are
illustrative parametric templates, not verified manufacturer dimensions.

Installed declarations are the binding API reference. `@ifc-lite/create` 6.3.0
supports `LengthUnit: MILLIMETRE`, so the compiler supplies mm directly. The SDK
11.2.0 headless host lacks `bim.ids.validateModel`; the direct IDS data-store bridge
is used and has a negative property-removal test.

Implemented: transactional state/recovery/undo; provenance-preserving survey and
signed expression solving; phase/hash invalidation; eight illustrative modules;
placement/batching/snaps; polygon, circulation and slope/plenum validation; SVG
plans/elevations; deterministic IFC; live local WebGPU viewer; picking/SSE/camera
preservation; PNG snapshots; generated pi skill; HVAC mesh clash gates and IFC.

The full CLI/browser test uses synthetic geometry and actual headless Chromium
WebGPU through SwiftShader. It clicks a projected mesh, checks its logical GUID,
rebuilds after a move, compares camera pose and retains PNG evidence.

Scope limits are documented in README.md: approximate round offsets/swing sectors,
straight rectangular stairs, bounding fixture solids, prismatic zone spaces, and
maximum adjacent wall heights. Manufacturer details and the unresolved real ledger
remain unavailable; no dimensions were invented to fill that ledger.

Final verification: `pnpm verify` passed TypeScript, all 20 tests across seven
files, and the production Vite build. The generated synthetic example completed
all five interior phases with zero diagnostics and serves at 127.0.0.1:4173.
