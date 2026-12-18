# ce

Deterministic retail planning in TypeScript. Survey provenance and parametric
JSON compile to millimetre SVG drawings and IFC4. The local React viewer displays
audit drawings, module symbols, floorplans, elevations and IFC geometry in WebGPU.

Requires Node ≥22 and pnpm 10. The repository lockfile pins installed packages.
If pnpm is unavailable, substitute `npx --yes pnpm@10` for `pnpm` below.

```sh
pnpm install --frozen-lockfile
pnpm exec playwright install chromium
pnpm verify
pnpm demo --serve
```

`demo` creates `examples/synthetic/`, registers all eight illustrative fixtures,
passes every interior phase, builds IFC, and starts the viewer. It refuses to
overwrite an initialized project. `pnpm demo --help` describes its flags.
`examples/synthetic/` and `test-results/` are generated and ignored by Git.

The executable works from any project directory, without a global installation:

```sh
/Users/nano/work/ce/packages/cli/bin/ce.mjs status --pretty
```

Alternatively use `pnpm ce --root /absolute/project/path status` from this repository.
`ce --help` returns the complete command reference as JSON. Direct `ce` invocations
emit exactly one JSON object. pnpm itself adds its own script banner.

## Commands

| Command | Forms |
| --- | --- |
| `init` | `--name NAME --scope interior,hvac [--serve] [--port 4173]` |
| `status`, `undo` | Current phases, blockers and viewer; restore the previous transaction |
| `phase` | `complete PHASE`, `reopen PHASE`, `append --scope hvac` |
| `survey` | `import FILE [--skeleton FILE]`, `record FILE`, `resolve FILE --id ID`, `assume`, `gaps`, `svg`, `lock` |
| `module` | `define FILE`, `update FILE`, `list`, `inspect ID`, `remove ID` |
| `plan` | `place FILE`, `move --id ID --x MM --y MM`, `move --id ID --along-wall MM`, `rotate --id ID --rot DEG`, `remove ID`, `batch FILE`, `rebase`, `list`, `validate` |
| `elev` | `sync`, `set --id ID --height MM`, `annotate FILE`, `validate` |
| `build` | `[--validate-ids]` |
| `view` | `serve [--port 4173]`, `stop`, `snap --tab audit\|modules\|2d\|3d [--wall WALL_ID]`, `focus --id ID`, `selected` |
| `hvac` | `import FILE`, `validate` |

Exit codes: `0` success, `2` schema/domain/gate rejection, `1` IO/runtime error.
The JSON envelope is `{ok, exit_code, phase, command, data, diagnostics, artifacts}`.
`survey gaps` and ordinary `status` are informational and can succeed with blockers.
A source-invalidated lock makes `status` exit 2 with the current state in `data`.

Mutations are validated before writing. Spatial violations require explicit
`--allow-violations`; invalid schemas, duplicate IDs and outside-shell footprints
always reject. Batches validate the final arrangement once and never commit with
violations. Phase completion always rejects outstanding violations. Every managed
transaction snapshots all affected files into `.ce/history/`; a recovery journal
and process lock protect multi-file writes. Viewer process metadata is ephemeral.

## Survey contracts

`tests/fixtures/survey-real-blocked/` is a read-only transcription of the supplied
tables. The images were not supplied. Conflicting readings remain separate,
unbadged observations have `OBS-*` identifiers, and missing Mxx mappings remain
unassigned. Locking this fixture is deliberately blocked pending the ledger.

`survey-synthetic-locked/` is explicitly synthetic. All its nontrivial numeric
parameters reference signed test assumptions. Its geometry must never be copied
into a real survey to fill missing measurements.

`survey/skeleton.json` contains `geometry` and `constraints`. Numeric expression
leaves accept:

```json
{"ref":"M02","field":"value_mm"}
{"ref":"M08","field":"size_mm.0"}
{"assumption":"A-drop-x"}
{"op":"add","args":[{"ref":"M02"},{"ref":"M03"}]}
```

Operations are `add`, `sub`, `mul`, `div`. Constants `0`, `1`, `-1` define frame
conventions; other dimensions require record/assumption references. Unbound values
and residuals exceeding `rules.tolerance_mm` reject locking. This is a deterministic
expression evaluator with residual checks; it does not guess roots of nonlinear
systems or redistribute measurement errors.

```sh
ce survey assume --id A-drop-x --target drop_line --param station_x_mm \
  --axis X --datum facade --value 10500 --unit mm \
  --rationale 'Owner approved provisional station' --by owner
```

Each parameter receives separate provenance. `resolve FILE --id Mxx` requires a
resolution object with `source_ref`, `raw_text`, updated fields and status; original
conflicting readings are retained. The immutable locked shell records source
hashes and its own geometry hash. Every downstream command rejects source changes;
re-lock and `plan rebase` before proceeding. Reopening propagates stale phases
through the dependency graph without deleting state.

## Geometry and drawing conventions

The origin is facade/left finished inner corner at floor datum. +X runs rearward,
+Y toward the right wall, +Z upward. Walls follow the CCW clear-face boundary and
extrude outward. Module width follows local X, depth local Y, and the front faces
local +Y. Instance `(x,y)` locates its declared anchor; rotation is CCW in degrees.
Snapping `along_mm` locates that anchor's projection on the host wall, measured
from its start along the CCW tangent. Moving/rotating freely clears snapping.

Solids and clearance envelopes use polygon intersections; the package also exposes
convex SAT checks. Edge-strip clearances allow adjacent zero-gap bays. Clearance
envelopes may overlap each other; solids must not obstruct them. Door swing sectors
are polygonized into 90 angular intervals.

Circulation subtracts solids and erodes free space using Clipper2 round offsets.
Main and secondary widths are 1200/900 mm by default. Connected components include
holes. An accessible target must fit within a corridor-centred disc, with its
straight approach hull inside free space. Generated fixture destinations are the
central 300 mm of the front face, offset outward 150 mm. Offsets approximate arcs
to 0.05 mm; boolean operations use 0.001 mm precision. Diagnostics include disconnected
targets and core polygons, rather than claiming exact mathematical cut certificates.

Ceilings use `plane: {a,b,c}` with `Z = aX + bY + c`; `clear_height_mm` equals the
minimum zone height. Validation clips each footprint to every covering zone and
uses the lowest point. Zone plenum values override the project reserve. For a
2590 mm ceiling, 250 mm plenum and 150 mm service gap, maximum height is 2190 mm.
Elevation overrides are authoritative in elevation state and feed IFC builds.
Elevation annotations are retained in wall `Pset_CE_Elevation` properties; their
silhouettes appear in SVG elevations. Use fixture modules for physical mirror solids.

SVGs include physical mm dimensions, mm viewBoxes, IDs, clearance/conflict layers,
and source hashes. IFC and SVG outputs contain no generation-time timestamps.
Only coordinates/lengths are rounded to 0.001 mm; angles use 0.000001 degrees;
dimensionless plane coefficients/unit normals retain 12 decimal places.

## IFC and viewer

The installed `@ifc-lite/create` supports `LengthUnit: MILLIMETRE`, so authored
dimensions remain mm. The geometry/rendering library internally uses metres and
a Y-up render frame; this never changes canonical planning coordinates. Logical
entity UUIDv5 GUIDs, sorted IDs and fixed project epoch make builds byte-stable.
Furniture types and their relationships are emitted in a small STEP adapter;
the creator's stepped stair geometry is emitted as `IfcStairFlight`.

SDK headless loading checks parser completeness. `--validate-ids` runs the direct
`@ifc-lite/ids` bridge because this SDK version's headless host does not implement
`bim.ids.validateModel`. The bundled IDS requires fixture `instance_id` properties;
its negative test removes a property and confirms failure. This completeness gate
does not claim full EXPRESS/schema certification.

The viewer binds to `127.0.0.1`. SSE IFC reloads replace geometry while retaining
camera pose. Picking resolves ExpressID through the parsed IFC GlobalId and the
derived selection map. Ceilings and spaces are hidden by default so the interior
remains visible. Shift-drag pans; drag orbits in 3D; scroll zooms. `view snap` waits
for geometry and render completion and fails if WebGPU initialization fails.
Chromium uses SwiftShader flags for a software WebGPU adapter when available.

Current visual geometry uses fixture bounding solids and straight rectangular
stairs. Manufacturer detailing is not supplied. The eight catalog templates are
explicitly illustrative. Retail spaces follow ceiling zones and are prismatic;
they do not yet describe individual rooms or subtract obstacles from space solids.
Walls rise to the maximum adjacent ceiling height; ceiling slabs carry the actual
steps/slopes. Straight stairs currently advance along +X. Unsupported nonrectangular
stair zones are rejected when locking.

## HVAC scope

After completing the interior model, append the scope and define duct/terminal
templates (`ifc_class: IfcDuctSegment` or `IfcAirTerminal`):

```sh
ce phase append --scope hvac
ce module define duct.json
ce phase complete hvac_modules
ce hvac import hvac.json
ce phase complete hvac_plan
ce phase complete hvac_elev
ce build
ce phase complete hvac_3d
```

HVAC state contains `bound_shell_sha256`, `bound_floorplan_sha256`, and explicit
instances with `z_mm` in addition to the ordinary instance fields. An import checks
bindings, IDs, footprints and actual 3D mesh clashes before committing. `hvac validate`
reruns the check after edits. Builds repeat clash checking with `@ifc-lite/clash`
against furniture, walls, slabs, columns, stairs and service blocks. Missing mesh
coverage is an error. Empty appended scopes do not alter model geometry.

## Verification

`pnpm verify` runs TypeScript checking, Vitest and the production viewer build.
The tests cover the blocked real ledger, signed synthetic lock, geometry invariants,
source edits, recovery/locking/undo, module invalidation, atomic placement/batches,
slopes/plenums, connected aisles, IFC determinism and negative IDS checks. The full
CLI/browser test verifies real WebGPU picking, camera preservation, PNG snapshots
and scope append; a separate test proves a duct/fixture clash blocks the import.
PNG evidence is retained in `test-results/synthetic-{2d,3d}.png`.
