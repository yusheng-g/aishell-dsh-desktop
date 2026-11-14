# Deep-link delivery law

The `aishell://` URL chain and the code that carries it. Codified from the
deep-link host-delivery task (2026-11-12/13, VM-proven) and the colleague's
contract document (`docs/deeplink.md` — the interface law of record).

## 1. The delivery chain and its single rule

```
OS dispatch → helper (sh) → handler.mjs (socket fast path / spawn fallback)
  → main process → Host child IPC → ctx.deepLinks.deliver(raw)
  → plugin (SSE stream) → Page (EventSource) → claim registry → handler
```

The single rule: **the HOST delivers, never parses.** No `new URL()` in any
host file (`apps/desktop/src/**` deeplink paths, `apps/desktop-host/src/**`).
The raw URL string passes every hop unmodified; parsing belongs to the
`deepLinks` service provider (the plugin) exclusively. Enforced by grep at
check time.

## 2. Registration authority (Linux packaging)

`setAsDefaultProtocolClient('aishell', execPath, ['--open-url', '--'])` is
called ONLY outside packaged Linux. On packaged Linux the installer's
`.desktop` entry (Exec → the deep-link helper) is the sole authority: a
runtime re-registration would overwrite the handler back to the bare
binary and silently demote the socket fast path to a full application
launch. install.sh writes `aishell-url-handler.desktop` (NoDisplay,
MimeType=x-scheme-handler/aishell;); uninstall.sh removes it symmetrically.

## 3. The helper and its spawn contract

`aishell-deeplink-helper` + `handler.mjs` ship in
`resources/aishell-launcher/` (dist-repo lane, NOT a D-set patch —
launcher/install/preinstall live in the dist repo per the patch-law's lane
table). Behavior law:

1. Connect to `$XDG_RUNTIME_DIR/aishell-deeplink.sock` (fallback
   `~/.cache/aishell/`, 0700). On connect: write `URL\n`, exit 0.
2. On miss (ENOENT/ECONNREFUSED): spawn the app with the URL appended to
   argv, detached, exit 0. Never block, never dialog, never retry — the
   fallback IS the retry (the main process argv scan picks the URL up).
3. The spawn env MUST strip `ELECTRON_RUN_AS_NODE` (the helper runs with
   it set; an app inheriting it starts in bare-Node mode and hangs
   silently — VM-proven).
4. The spawn env backfills `DISPLAY`/`XAUTHORITY`/`DBUS_SESSION_BUS_ADDRESS`
   from `systemctl --user show-environment` when absent (the cold start may
   be invoked from contexts with an incomplete graphics environment —
   VM-proven GPU crash without it). Never overrides an existing value.

## 4. Main-process entry points

Three URL entry points feed one `deliverToHost`: `open-url` (registered at
module scope under `will-finish-launching` — macOS may deliver before
ready), `second-instance` argv scan, and cold-start `process.argv` scan.
URLs arriving before the Host child exists are stashed (LAST-wins) and
flushed once on Host readiness. The single-instance loser exits with
`exit(0)` — never `quit()` (quit hooks would block a delivery-only
process on a confirmation dialog).

**Focus is force-summon on the deep-link paths.** `focusPrimaryWindow()`
carries an upstream no-peek guard (`!enteredWorkspace` → silent return —
startup/sign-out privacy), correct for navigation callers (menu, tray,
second-instance without a URL). A deep link is the user's explicit
summon of content they already chose, so the socket and open-url
delivery paths call `focusPrimaryWindow(true)` and bypass the guard; a
visible-but-unentered window (fresh install, credential state) is
exactly the case where skipping focus made the preview land behind the
dispatching browser. Any NEW delivery path must pass `true` too; the
guard stays for everyone else.

## 5. Plugin-side law (contract reference)

See `docs/deeplink.md` §5–§8: the `deepLinks` service, SSE stream with the
`: open` opening frame (a response is not delivered until its first byte),
bounded buffers (cap 16, evict-oldest; newest-wins for the main-process
slot), claim registry with forward-order replay, preview-only handlers (a
deep link is an invitation, never a command). The demo/preview UI in the
verification plugin must gate its rendering on a REACTIVE store
(useSyncExternalStore with immutable snapshots — see the React law below)
and declare every service it touches in `inject`, gated branch or not.

## 6. The React store law (VM-earned)

A slot component's data that is written by non-React code MUST go through
`useSyncExternalStore` with an IMMUTABLE snapshot per write and a
receiver-free `getSnapshot` (closure variable, not `this.x`):

- in-place mutation on a shared array is invisible to the Object.is
  snapshot comparison (notification fires, render skipped, "everything
  green but nothing appears");
- a method-shorthand `getSnapshot` reading `this` crashes when React
  calls it bare (the slot error boundary silently swaps the seat for an
  error anchor — check `data-slot-error` in the DOM before trusting a
  null render).

## 7. Acceptance evidence (what "done" means)

The nine-item matrix of `docs/deeplink.md` §10, observed on a real machine:
registration query, cold start (helper spawn + preview), warm foreground
(THE make-or-break case for the push design), warm background, repeated
clicks, unknown family, malformed input, no-plugin resilience, reload
non-replay. Exit codes are not evidence; the DOM/dialog state is.
