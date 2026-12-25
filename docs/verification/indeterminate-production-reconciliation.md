# Indeterminate production reconciliation

An interrupted native production dispatch must never be retried or inferred
from current inventory. Migration 038 adds a terminal `quarantined` commitment
state and an immutable reconciliation journal. The craft reservation remains
`reserved`; neither production nor delivery receives credit. The participant
reservation is released in the same transaction that records the quarantine.

The operator command is read-only unless `--apply` is present:

```bash
cd sidecar
bun run scripts/reconcile-craft-production.ts \
  --operation-id <operation-uuid> \
  --commitment-id <commitment-uuid> \
  --expected-version <version>
```

After reviewing the preview, repeat with `--apply` and a stable
`--reconciliation-id`. Reuse that ID for an exact retry. Apply rejects a fresh dispatch, a changed state,
an existing native result, any settlement, conflicting identity reuse, or an
already-reconciled operation. A late receipt after quarantine is rejected; it
cannot reopen or replay the native mutation.

Inspector labels this outcome `Native outcome unknown · quarantined
permanently · do not replay`. It must not be reported as failed, produced,
delivered, earned, or completed.
