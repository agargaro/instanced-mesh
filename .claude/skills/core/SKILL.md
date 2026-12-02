---
name: core
description: Work on renderer integration or core internals (src/install, src/renderers, adapters, storage, patches, nodes, InstanceBuffer, renderer contexts) in three gated phases — analysis, code, tests. Use for refactors, backend integration, synchronization/upload changes and internal bug fixes that do not add public features.
argument-hint: <area and goal>
---

# Core/renderer workflow

Work on: $ARGUMENTS

## 1. Analysis (stop for approval)

1. Read `AGENTS.md` and the relevant sections of `docs/ARCHITECTURE.md`, then the code and tests in the area.
2. Inspect the installed three.js source (`node_modules/three/src`) for every renderer method, cache or hook you will patch or rely on. Note version-specific behavior.
3. Present, in chat (not in a file):
   - The problem and the proposed design: responsibilities moved, adapters/strategies touched, ownership and lifetime of resources.
   - Impact per configuration: WebGLRenderer, WebGPU, WebGL2 fallback.
   - Contract changes to ARCHITECTURE.md.
   - Risks: hot paths, uploads per frame, nested rendering, multiple cameras/passes, uninstall/rollback.
   - Whether a benchmark is needed: **yes** if the change touches per-frame selection, preparation, uploads or allocation; otherwise no.
4. **Stop** and wait for the user's approval.

## 2. Code

1. Keep renderer detection in bootstrap; use adapters/strategies, not renderer branches in shared code. Bootstrap and patches stay in `src/install/` and are installation-owned; `src/renderers/` never patches three.js.
2. Run `npm run typecheck` and lint the touched files as you go.

## 3. Tests

1. Add or update tests for the new contracts: CPU tests for state, ownership and failure paths; real-renderer tests for every affected configuration (`npm run test:browser`, plus `npm run test:webgpu` for native WebGPU). Record the actual backend.
2. Every bug fix gets a regression that fails without the fix: verify it by temporarily reverting the fix or reasoning explicitly about why it fails.
3. Cover unchanged frames (no uploads), resource replacement, uninstall/reinstall and shared resources when relevant.
4. Run `npm run check`.

## 4. Benchmark (only if analysis said yes)

Follow `benchmarks/README.md` on the affected path only; summarize in the PR description.

## Wrap-up

1. Update `docs/ARCHITECTURE.md` so it states the current contracts (replace outdated text, do not append history).
2. Report changes, check results (including failures and unavailable checks), and any deviation from the approved design.
