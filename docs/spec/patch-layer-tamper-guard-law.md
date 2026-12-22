# Patch-Layer Tamper Guard Law

> The distribution's `cordis.patch.yml` rows are defended on EVERY launch —
> skip path included. The protected id set is derived from the installed
> bundle's own patch manifest, never hand-maintained.
>
> Git-tracked copy of record: `docs/spec/patch-layer-tamper-guard-law.md`
> (this file is the `.trellis/spec/` working mirror; both change in the
> same commit — see the two-copy sync law in AGENTS.md).

## 1. Scope / Trigger

Binds any task that touches:

- `builder/preinstall/aishell-preinstall.mjs` — the skip branch of
  `preinstallLocked`, `writeCompliancePatch`, `writePromptRows`,
  `writeWelcomeSuppression`, `writeAcpModelRoute`, `productRowIds`,
  `defendProductRows`;
- `builder/verify/verify.sh` — the `tamper-guard` battery section;
- the plugin payload's patch manifest shape (a change to the aggregate
  `insert:` row layout in the plugins repo);
- any new writer of the profile's `cordis.patch.yml`.

## 2. The hole this law closes (evidence, 2026-11-18)

The profile patch layer is the base's USER-customization file; the
distribution writes its rows into it as a guest. Before this law, two
attacks worked against a shipped product, live-reproduced on a real GUI
boot (task `11-18-patch-layer-tamper-guard`, research/tamper-evidence.md):

| Attack | Effect | Old behavior |
|---|---|---|
| Append `- id: aishell-llm / disabled: true` | Silently kills the model-gateway adapter; GUI looks healthy | Survived every launch AND every full reinstall |
| Delete the two `- id: <telemetry> / disabled: true` rows | Re-enables official product telemetry the distribution turned off (fiber went `active`) | Never healed |

Root cause: the stamp-matching skip path (the every-launch path) never read
the patch layer, and the row surgery owned a fixed id set that excluded the
product plugin rows.

## 3. Contracts (the executable rules)

### 3.1 Every-launch defense

`preinstallLocked`'s skip branch calls, before its final `skipping` log
line (log-position law: a healthy launch prints exactly what it printed
before this law):

```js
try {
  writeCompliancePatch(profileDir)   // heals the telemetry-disable rows
  defendProductRows(profileDir, log)  // deletes tampered product rows
} catch (error) {
  log(`aishell preinstall: patch-layer heal failed (launch continues) — …`)
}
```

- **Fail-open**: the guard heals, it never gates. No error inside the heal
  may block a launch; an unwritable layer is logged, not thrown.
- **Zero-write fast path**: a clean layer produces zero writes and zero
  extra log lines. Every writer byte-compares against the on-disk text
  (raw bytes, not a `[]`-stripped working copy — a bare `[]` line must
  keep being cleaned, not mistaken for "already clean").
- **Chain law preserved**: later writers read the file back from disk;
  no writer may receive a pre-surgery in-memory string (the 2026-11-03
  lesson — a stale `out` erased rows the previous line just wrote).

### 3.2 Id derivation — never a hand list

`productRowIds(profileDir)` READS
`node_modules/@huaweidevtools/<selected-bundle>/cordis.patch.yml` (the
`SELECTED_BUNDLE` constant — the same pin the stamp check uses) and
collects `id:` values inside top-level `- insert:` blocks, accepting only
`^aishell-[a-z0-9-]+$`:

- A payload that ships a new plugin defends its row on the same launch —
  no list to drift when the plugin set changes.
- The `aishell-` prefix pin is what keeps a THIRD-party plugin's row
  (any other id) from ever counting as ours.
- Missing/unreadable manifest → `[]` → the skip path behaves as before
  (a profile with no bundle yet has no product rows to defend; the
  install path writes them from the same source moments later).
- Only top-level `- id:` rows are surgery targets; an id mentioned inside
  a nested config value is never touched.

### 3.3 Install path placement

The install-path `defendProductRows` call sits AFTER `pnpm install`
completes — the install wipes `node_modules/@huaweidevtools/` and
re-materializes it, so an earlier call reads a manifest that cannot exist
yet (dead call). After the install the scan is an expected no-op covering
same-launch tampering.

## 4. Validation & error matrix

| Condition | Behavior |
|---|---|
| Layer clean | no write, no log, `skipping` line only |
| Tampered product row present | row deleted, one log line `removed N tampered product row(s) (<ids>)` |
| Telemetry rows deleted by user | restored `disabled: true` by `writeCompliancePatch` |
| Telemetry row user-authored with config | replaced with the canonical disable row |
| Foreign rows (locale, third-party ids) | byte-preserved through every heal |
| Heal throws (unwritable layer, EISDIR, …) | one log line, launch continues |
| Bundle manifest missing/unreadable | `[]`, no defense, no throw |
| Malformed layer (invalid YAML) | line-surgery operates anyway (regex walk, never a YAML parse) |

## 5. Good/Base/Bad cases

- **Good**: `- id: locale / config: preference: zh` survives every launch
  byte-for-byte; tampered `aishell-llm` row vanishes with a log line.
- **Base**: fresh install — compliance write produces the canonical rows;
  defend scan finds nothing (no-op).
- **Bad** (forbidden): a hand-maintained `PROTECTED_IDS` constant; a heal
  that blocks the launch; a writer comparing against an in-memory copy
  and skipping a needed write; deleting a row block whose id merely
  CONTAINS an aishell id (exact id match only).

## 6. Tests required

- **Unit** (`builder/preinstall/test-patch-row-guard.mjs`): attack-row
  deletion with byte-preservation, telemetry reverse-attack heal, clean
  no-write (mtime), manifest-missing fail-open, ids from a FAKE bundle
  manifest (proves derivation), no-trailing-newline safety, idempotence,
  install-path byte-identity (with/without defend).
- **Battery** (`builder/verify/verify.sh` §5b `tamper-guard`): attack by
  hand → relaunch → assert skip-path heal log + no reinstall churn +
  layer bytes + locale canary survival + Host `pluginManager/listPlugins`
  verdict (`include:aishell-llm` enabled with a live fiber; telemetry
  entries disabled) + clean-relaunch silence (AC4). Network verdict
  assertions carry the `--offline` mode gate (file-level assertions stay).

## 7. Wrong vs Correct

### Wrong

```js
const PROTECTED_IDS = ['aishell-llm', 'aishell-brand', /* …hand list… */]
if (attackFound) { removeRows(); process.exit(1) }   // gating + drift list
```

### Correct

```js
const ids = productRowIds(profileDir)          // read from the shipped bundle manifest
try { defendProductRows(profileDir, log) } catch { log('…launch continues…') }  // heal, fail-open
```

**Why**: a hand list drifts the day the plugin set changes; a blocking
"guard" turns a cosmetic attack into a denial-of-service lever against
every launch.

## 8. Stateful defaults in the every-launch chain (the 2026-11-23 market-default pattern)

An every-launch writer that DEFAULTS something on (a bundle selection, a
config seed) is not a heal writer: it must remember the user's opt-out
across launches, or it fights the user (re-enabling what they turned off).
(The pattern's original instance, the plugin-market bundle default, was
retired 2026-12-22 when its index domain went offline — the retirement
writer reuses the same marker machinery: a versioned user-off marker so
older builds never re-select.)

### The marker-location law

The persistent marker MUST NOT live in the patch layer when the writer
itself removes rows from it. The 2026-11-23 hole (found in design review,
before any code shipped): user turns the bundle OFF → the writer removes
its orphan row per the orphan rule → next launch "no row + not selected"
is indistinguishable from "never touched" → the writer re-enables against
the user's choice, every launch, forever.

The marker lives in `<profile>/package.json` under
`dsh.profile.<feature>` (e.g. `dsh.profile.pluginMarket`:
`'defaulted' | 'user-off'`). Verified property: every official manifest
writer (`selectBundle` in boot plugin-manager index.ts,
`writeProfileBundles`, recovery's `sanitizeProfile`) spread-copies
`{ ...manifest.dsh?.profile }`, so the key survives every official write
path including crash recovery.

### A row is NEVER opt-out evidence (the 0.0.8 field defect)

Before inferring USER INTENT from an artifact, enumerate EVERY writer of
that artifact class — not just "our writer and the user". The 0.0.8
field defect: v1 treated "bundle absent + a plugin-market row present"
as proof of a user opt-out. The row on the real profile was written by
the OFFICIAL settings persistence (configEditor.edit's
`document.add({id, name, config})` form) in the 0.0.7 era — BEFORE our
writer existed — because the owner had once used Discover and later
removed the source. v1 recorded a permanent `user-off` on the first
launch and the default never happened. Internal suites stayed green:
fixtures encoded the same wrong premise, so "green" proved only
internal consistency, not premise correctness.

The v2 rules this defect produced:
- **Opt-out memory = the manifest marker ONLY** (`dsh.profile.<feature>`
  + a version field `dsh.profile.<feature>State`). A patch-layer row is
  ordinary settings data; it can predate the writer, and the loader
  composes last-wins over duplicates. Rows are read for SEEDING
  decisions (missing row → append seed; empty effective list → fill
  once during migration), never for opt-out decisions.
- **Version the state**: profiles written by an earlier writer revision
  are LEGACY; a legacy first launch migrates (defaults on once, seeds
  the row), except shapes that prove a real opt-out.
- **One-time repair of a known-bug signature**: the v1 bug's signature
  (legacy `user-off` + an empty effective indexes list) is repaired
  once — a real pre-v2 opt-out that emptied its list is indistinguishable
  and gets re-enabled once; the user can re-disable, which the versioned
  state then records permanently. Owner-approved product trade.
- **Structural recovery detection**: recovery (official
  disable-third-party flow) rewrites the bundles list and RENAMES the
  layer away, and can coincide with an update (digest change). Detect it
  structurally at preinstallLocked entry (profile readable && the
  product aggregate no longer in `dsh.profile.bundles`) — BEFORE any
  writer runs — and pass the flag to both call paths. A versioned
  user-off survives recovery; an unopinionated default is re-selected.
- **Effective-row semantics**: multiple rows with one id are legal
  (last-wins per key); the effective row is the LAST top-level row of
  that id with no `insert:` and no foreign `name`. A row naming another
  plugin is the loader's to skip — never read, never touched.

### Write-order law (manifest first, state last)

When one decision writes both files, write the manifest FIRST: a
manifest that fails to parse or write must leave the layer untouched —
writing the layer first strands a seeded row beside an unwritten
selection (the half-converged state). And when a VERSION field gates
migration, write it only AFTER the row work it blesses succeeded
(W1 manifest-selection/marker → W2 row → W1b state): a failed row write
must leave the profile legacy so the next launch retries, instead of a
versioned profile whose row never converged. Fail-open one log line
either way.

### Log-honesty law (the 2026-11-23 check-agent catch)

A multi-shape writer must log the action it actually took — a State-A row
re-seed selects nothing, and a State-B orphan cleanup runs while the
feature is OFF; logging "default on (selected, seeded)" from those
branches is three false claims in one line, and field triage reads these
lines. One log branch per decision shape, zero lines when converged.

### Tests required

Unit: every decision-table state (selected / versioned opt-out /
versioned default + off / recovery / legacy migration / legacy repair)
+ real fixture shapes captured from the field (the official settings
persistence's row form is a parser-fixture law item — copy the real
bytes, never an invented shape) + user-edited-row clobber-guard +
fail-open (malformed manifest, missing files, unwritable layer) +
idempotence (second run byte-identical, mtime untouched) + a
DELIBERATE-RED proof for any new suite (flip one assertion, watch it
fail, restore). Battery: file-level end-state assertions, a legacy-
migration leg that doctors the profile into the field-defect shape
before the first launch, an opt-out simulation leg driven headless with
the launcher's own invocation form, a sha256 idempotence comparison, a
scope-guard tripwire (the writer must NOT touch out-of-scope profiles),
and a clean-relaunch silence assertion.
