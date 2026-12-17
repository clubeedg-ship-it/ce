# ce implementation ledger

New repository on `feat/ce-milestones`. No existing project files modified.
Rollback before subsequent user edits: remove `/Users/nano/work/ce`.

Implement M1 state/survey, M2 modules, M3 geometry/elevations, M4 IFC/viewer,
then M5 integration. Verify each with focused tests and commit separately.

The real ledger is incomplete and is never silently completed. All successful
end-to-end geometry uses an explicitly synthetic fixture. Starter modules are
illustrative parametric templates, not verified manufacturer dimensions.

Installed package declarations are the binding API reference. The IFC adapter
must convert the creator's metre inputs at its boundary while public state and
validators use millimetres. Document any remaining limitations here.
