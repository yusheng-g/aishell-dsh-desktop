# D-set Patch Law — executable contract for official-source patches

Scope: any task that adds/edits a D-set patch (`builder/dset/*.patch`) or
touches `apply.sh` / `MANIFEST.md`. This is the dist repo's core layer —
the builder orchestrates the official chain through these patches.

## 1. Patch authoring workflow (signature)

```bash
# 1. Author edits in a dedicated audit worktree at the pinned tag
git -C /root/project/deepseek-harness worktree add --detach /tmp/<task>-audit dsh-v0.2.1-alpha.1
bash builder/dset/apply.sh /root/project/deepseek-harness --keep /tmp/<task>-audit
#   → existing patches apply; author then edits <files> on top.

# 2. Export the NEW patch as an increment (see Gotcha below)
cd /tmp/<task>-audit
git add -A && git commit -q --no-verify -m "D1-D<n> base"   # pin the pre-state
cp <final-files> <worktree-paths>                            # apply the new edits
git diff -- <paths> > builder/dset/<new-name>.patch          # increment only

# 3. Wire in: apply.sh AISHELL_PATCHES list (+ header count), MANIFEST.md
#    row + audit numbers, README.md/README.zh.md table (pair rule).
```

## 2. Contracts

- Patch file: unified diff vs the *previous D-state*, LF line endings only
  (`.gitattributes` pins `*.patch` to LF — CRLF causes false apply failures).
- apply.sh fresh path: `git apply --check` per patch; failure on a pristine
  tag worktree = patch problem → abort loud. Reuse path: forward-check
  failure on an EXISTING worktree = "already applied" → skip (also the
  self-healing path for stale build worktrees).
- Audit rule (AC9): after apply.sh from a pristine tag,
  `git diff --stat` must equal MANIFEST.md's recorded set exactly —
  nothing more, nothing less. Record as `<n> files changed, <i>
  insertions(+), <d> deletions(-)` plus per-file numstat for new files.
- Comments inside official-source hunks: English,
  `// AI Shell distribution (<topic>): …` style. No attribution.
- A D-patch touching `apps/desktop/tests/` is legal (D10 set the
  precedent); the manifest table must record the test file explicitly.
- **A new D-patch is a last resort, not a default** (the fold-first law).
  Before proposing D<N+1>, check in order:
  1. Does the change belong to an existing patch's SUBJECT? Fold it as a
     new hunk/rev into that patch — precedent: D16 folded the
     transparent-window show-law (recorded "D17, folded here" in
     MANIFEST; the D17 number was later reused by linux-close-quits),
     D15's rev10 folded the About box into the same
     version-identity subject instead of opening a patch, and the mac
     adaptation (2026-10-20) folded ALL FOUR of its official-source
     touches instead of opening a "mac-support" patch: the three
     unsigned-mac guard relaxations + appId constant went into D1 (the
     same packaging-chain subject that erected them), the pre-chain
     extraResources gate widening went into D6/D13 (the patches that
     own those hunks), and the manual-download dialog guard + locale
     keys went into D15 as rev11 — mac needed NO new patch number even
     though it added a whole platform, because the official chain
     already supports mac and every change was a subject-owned edit.
     Corollary recorded from the same task: platform support gaps DO
     earn patches (Linux needed D1/D10/D11/D17) — the law gates on
     "does an existing patch own this subject", not on "is it a big
     change".
  2. Is it dist-repo code OUTSIDE the official source? Then it is not a
     D-patch at all — preinstall/launcher/update/install live in the
     builder and carry no patch overhead. Precedent: the CI=true purge
     consent and the @deepseek-ai wipe both live in
     builder/preinstall/, not in a D-patch.
  3. Only when the change is a NEW official-source subject owned by
     nobody (a capability no existing patch covers) does a new patch
     earn its number — and the task must state why 1 and 2 failed.
  Why the law exists: the chain's rebase cost scales with patch count
  (every patch = one more audit row, one more link that can conflict on
  the next base bump, one more MANIFEST row to keep honest), and each
  patch must own ONE coherent subject so "which patch owns this
  behavior" stays answerable (a question asked for real during the
  rc.2 rebase: "is D14 gone now that one hunk was absorbed?" — the
  answer lives in the patch's subject boundary, and folding keeps that
  boundary sharp).

## 3. Validation & error matrix

| Condition | Expected |
|---|---|
| `bash -n builder/dset/apply.sh` | exit 0 |
| Fresh-tag apply of all patches | `D-set apply: <n> applied, 0 skipped` |
| Idempotent rerun | `0 applied, <n> skipped` |
| `git diff --stat` vs MANIFEST numbers | exact match, else audit FAIL |
| `git apply --check` of exported patch on prior-D state | exit 0 |
| Patch grep `claude\|anthropic\|/tmp\|/root/` | zero matches |
| README pair stale-count grep (`seven\|count = 6\|七处` …) | zero matches |

## 4. Official test suite baseline (main-startup.spec)

The upstream suite does NOT run green under the D-set. The comparison
baseline is **the same spec file on the prior-D state**, not zero. History:
8 as of D11 (2026-10-14); D12's same-day landing drifted it to 10
(re-audited 2026-10-15 during the A3/D13 task, A/B identical); D17's landing
(2026-10-17) re-verified the exact-block A/B method and confirmed the set is
STILL 10 — 9 menu/brand-family + 1 D3 welcome-recovery. The 10:

- 7 × D6 brand expectations ("DeepSeek Harness" → "AI Shell" strings:
  About ×4, Windows caption menu ×1, macOS file snapshots ×2)
- 2 × D11-era Linux caption tests that D12's gate narrowing turned red
- 1 × D3 welcome-path (readLocalePreference mock returns null without
  host.fetch; the recovery test waits on a fetch that never fires)

A/B method that resists false counts: `git stash` by path is WRONG for
two-file patches (it stashes sibling-D hunks in the same files too — a
stashed run showed 7, misleading); the correct form is exact-block removal
of only the new patch's test cases (restore by re-inserting the saved
block), then run both states.

Rule: a new patch's test run must show **zero failures outside this set**
and every new test green. A/B runs (with/without the patch) are the
evidence form.

Harness repair: when a D-patch's main-process call is missing from the
spec's electron mock (D8's `app.setName` broke every import), the repair
mock goes into the NEXT patch's spec hunk with a comment naming the debt
owner — never edit an already-shipped patch.

## 5. Wrong vs Correct — patch export

### Wrong

```bash
# worktree has uncommitted D1-D9 + new edits; HEAD = the tag
git diff -- apps/desktop/src/main.ts > new.patch   # ← CUMULATIVE
# ships D4/D8 hunks inside the "new" patch; forward-check on a D1-D9
# base fails → apply.sh fresh path aborts (or worse: reuse path
# silently skips and the patch never lands in a build)
```

### Correct

```bash
git add -A && git commit -q --no-verify -m "D1-D9 base"  # pin pre-state
# apply the new edits, then:
git diff -- <paths> > new.patch                          # increment only
# verify: git apply --check on a D1-D9 worktree → exit 0
```

**Why**: a git worktree's uncommitted diff is always vs HEAD (= the
pinned tag), so two uncommitted states cannot be diffed directly.

### The official asar packing is an explicit file list (D19, 2026-10-21)

A dynamic `import()` in main-process code makes rollup emit a separate
chunk beside `lib/main.js`; the official chain packs an explicit file
set and the chunk never enters the archive — the packaged app dies at
startup with ERR_MODULE_NOT_FOUND (unit tests and the battery cannot
catch this: they never run the real rollup+asar assembly). New
main-process modules are imported STATICALLY (rollup inlines them into
main.js); a dynamic import needs a field-boot proof on a real build
first.

### Regenerated patches need a base-synchronized diff (D19 rev4, 2026-10-21)

A patch regenerated from a stale base file passes nobody's check and
FAILS the sequence apply — but on an EXISTING worktree the reuse path
reads that failure as "already applied" and silently skips (the fresh
path's loud abort never runs). Two hard rules: (a) regenerate diffs
against the CURRENT post-merge patch-set state, never a /tmp copy from
before a sibling session's merge; (b) the pristine-sequence validation
(reset + full apply expecting N applied, 0 skipped) is the ONLY gate
that catches the false skip — run it on every regen.

### Editing an EXISTING patch: the export base is the pre-patch SEQUENCE state (D15 rev14, 2026-10-22)

Folding a hunk into an already-shipped patch has two wrong export shapes
and one right one (all three were hit in one session before the law was
written):

- WRONG A — diff vs the TAG: drags every earlier patch's hunks in those
  files into the "new" patch (D6 brand hunks ride along); the
  forward-check on the pre-patch sequence state fails.
- WRONG B — diff vs the prior-D FULL state (apply the old patch, edit,
  diff): produces an INCREMENT, not a full patch — apply.sh's sequence
  needs each patch to be the complete diff vs the state left by the
  patches BEFORE it.
- RIGHT — pin `tag + every patch before this one` as a commit (the
  pre-patch sequence state), apply the OLD patch on top, make the edits,
  `git diff <pinned-commit> -- <paths>` exports the new full patch. The
  index-base blob line of the exported file must MATCH the old patch's
  (e.g. D15's locale.ts 8006e14bca) — a mismatch is the fast tell that
  the shape is wrong before any apply run.

### Hand-editing a patch file: recount the hunk headers or the edit silently becomes a false skip (2026-11-17)

Appending lines to a hunk body by hand WITHOUT updating the
`@@ -a,n +b,m @@` header counts makes `git apply` fail with "corrupt
patch at line N" — and apply.sh's forward-check then reads that failure
as "already applied" on an existing worktree, silently shipping the OLD
hunks (the v39 false-skip class, hit live: a hand-appended 6-line
extraResources entry kept its `+165,24` header while the body grew to 30
new-side lines). The release check's patch-stamp item catches it only
AFTER an apply, so the recount is an edit-time duty:

- After ANY hand edit to `builder/dset/*.patch`, audit every hunk header:
  old-side count = context + deleted lines; new-side count = context +
  added lines. A ten-line counting script (per-hunk body walk vs header)
  settles it; run before commit.
- Fast tell in the field: "skipped <that-patch> (already applied)" on a
  PRISTINE reset worktree means the patch is corrupt, not applied —
  investigate the patch file, never trust the skip.

## 6. Tests required for any D-patch change

- Fresh-apply audit (§3 row 2) + idempotent rerun.
- `tsc --noEmit` on apps/desktop (host + client projects) in a worktree
  carrying the patch.
- Affected spec file via vitest: `env -u ELECTRON_RUN_AS_NODE
  node_modules/.bin/vitest run apps/desktop/tests/<file>.spec.ts
  --project=thread-safe` (the session env exports ELECTRON_RUN_AS_NODE=1
  which breaks every Electron-mode binary — always strip it).
- Full battery on the rebuilt artifact:
  `bash builder/verify/verify.sh <unpacked>` (online) + `--offline`.
  Baseline as of 0.0.1-alpha.8: 27 PASS online (14 first-round + 13
  cli/restore) / 23 cumulative offline. With A3 (0.0.1-alpha.13,
  2026-10-15): the --update scenario adds 12 checks — full battery
  37 PASS / 0 FAIL online (evidence /tmp/aishell-verify-a13-v12.log;
  offline/--previous baselines unchanged, the update scenario is
  orthogonal). Spec baseline: 10 failed (§4) / 106 passed.

## 7. Slicing law — when one task rewrites patch A and adds patch B

When a task both REWRITES an existing patch (e.g. slimming D10) and ADDS a
new one (D11) on the same files, every export must name its reference
state explicitly. Three silent-death traps closed 2026-10-14 (D11 task;
see builder/dset/NOTES.md "D10/D11 slicing"):

### Trap 1 — exporting a rewritten patch against the state that ALREADY contains it

```bash
# WRONG: D10-slim diffed vs the D1-D10 state
#   → the still-kept hunks (context-menu gate, setName, right-click test)
#     appear as unchanged CONTEXT and vanish from the patch
#   → fresh chain then "skips" the patch (applied nothing) or loses content
# RIGHT: D10-slim is diffed vs the D1-D9 state — the same base the ORIGINAL
#   D10 was diffed against, so kept hunks appear as + lines.
```

Rule: a rewritten patch's reference state is the state the ORIGINAL patch
was applied on, not the state after it.

### Trap 2 — slicing reference must be COMMITTED

`git diff` in the reference worktree emits ALL uncommitted changes. If the
D1–D9 reference is uncommitted, the "increment" ships D1–D9 hunks too.
Always `git add -A && git commit` the reference state first, then diff.

### Trap 3 — patch-edit hunk-header arithmetic

Hand-editing a patch (e.g. adding one comment line) must update the hunk
header `@@ -a,b +c,d @@` (d+1) and the `index <old>..<new>` blob hash, or
`git apply` can report success while silently dropping a line. After ANY
hand edit of a patch: re-apply it on its reference state and grep the
applied file for the added/changed lines — never trust the apply exit
code alone. Prefer regenerating the patch from file states over hand
edits.

### Verification for sliced patches (all mandatory)

1. Fresh-tag apply: every patch (including rewritten ones) reads
   `applied`, none `skipped`.
2. Byte-compare: the four target files in the fresh-chain worktree ==
   the authored audit worktree (`cmp` per file).
3. The chain's end-state diff (`git diff --stat`) == MANIFEST numbers.

## 8. Keep-worktree reconciliation — swapping an existing patch mid-cycle

When a patch is REWRITTEN while the keep worktree still carries the
original (warm 2.6G downloads cache to preserve), the safe swap sequence
is: reverse the original → apply the rewrite → apply the newer patches.
Interleaved hunks (main.ts carrying D1+D4+D8+D10+D11 simultaneously) make
blind reverse/reapply fail on context — if a reverse leaves residue
(check: `git apply --reverse --check` fails on a patch you just reversed),
finish with surgical file edits and verify by byte-compare against the
fresh-chain worktree (Trap list in §7 applies here too: the two icon PNG
diffs in the keep worktree are builder-injected brand assets, not patch
content — they are outside the audit's file set on purpose).

## 9. Visual verification recipe for chrome/UI patches (CDP)

UI-behavior patches need runtime evidence beyond log greps. The alpha.8
recipe (works headless-GUI in WSLg, no extra tooling):

1. Launch the unpacked app with `--remote-debugging-port=9222`, fresh
   `HOME=$(mktemp -d)`, `LIBGL_ALWAYS_SOFTWARE=1 GALLIUM_DRIVER=llvmpipe
   --no-sandbox --disable-gpu --use-gl=swiftshader`.
2. CDP over `http://127.0.0.1:9222/json`: find the `dsh-app://app/` page
   target, drive `Runtime.evaluate` for DOM state (`data-windows-titlebar`,
   `data-ds-dark-theme`, `html.lang`) and real UI clicks (settings gear →
   theme buttons → language options), `Page.captureScreenshot` for PNG.
3. Pixel-sample with the base worktree's bundled sharp
   (`node_modules/.pnpm/node_modules/sharp`): caption strip y≈20 vs
   sidebar vs content before/after each toggle. Evidence = the rgb tuple
   transition, archived in the task research dir with the PNGs.
4. Clean up: kill the app, remove the throwaway HOME.
