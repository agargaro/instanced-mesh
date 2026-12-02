---
name: feature
description: Develop a new or changed public InstancedMesh2 feature in four gated phases — analysis, tests, code, benchmarks. Use when the user asks to implement, extend or fix a feature from docs/FEATURES.md (lifecycle, culling, sorting, LOD, morph, skinning, uniforms, raycasting, serialization...).
argument-hint: <feature name and goal>
---

# Feature workflow

Work on: $ARGUMENTS

Follow the phases in order. Each phase ends with the stated deliverable; do not start the next phase early.

## 1. Analysis (stop for approval)

1. Read `AGENTS.md`, the feature's row in `docs/FEATURES.md`, its `docs/features/<feature>.md` if present, and the relevant sections of `docs/ARCHITECTURE.md`.
2. Read the existing code and tests in the area. Check the installed three.js (`node_modules/three`) for any capability you rely on instead of assuming it.
3. Write or update `docs/features/<feature>.md` with:
   - `Status:` line and the files involved.
   - Public API: signatures, defaults, errors. Mark every difference from the legacy API explicitly.
   - Contracts: data ownership, dirty/update semantics, temporary references, reentrancy, interaction with other features (LOD, sorting, culling, passes).
   - Backend impact for WebGLRenderer, WebGPU and the WebGL2 fallback.
   - Test plan: the cases from AGENTS.md "Tests" that apply, each as one line, split into CPU and GPU tests.
   - Benchmark plan: which hot paths change and which harness/case measures them, or "none" with the reason.
   - Open questions.
4. Add the spec link in the FEATURES.md matrix if missing.
5. **Stop.** Summarize the API, the open questions and the test plan, and wait for the user's approval. Do not write tests or code yet.

## 2. Tests

1. Write the tests from the approved plan: CPU in `tests/unit/`, real-renderer pixel tests in `tests/browser/` (and the WebGPU suite when native WebGPU is affected). Use independent references.
2. Run them and confirm they **fail for the right reason** (missing behavior, not syntax or setup errors). A test that already passes proves nothing: fix it or drop it, and say so.
3. Run `npm run typecheck` for the test files. Report which tests fail and why.

## 3. Code

1. Implement in `src/features/<Feature>.ts` with module augmentation and prototype methods, or in `src/functions/<Feature>.ts` when the API is a free function; its types in the same file; public exports only in `src/index.ts`.
2. Make the tests pass without editing them, unless a test was wrong — then explain the change.
3. Run `npm run check`; also `npm run test:webgpu` if native WebGPU is affected. Fix lint and type errors in the files you touched.
4. Update `docs/features/<feature>.md` so it describes the implemented behavior (no change log).

## 4. Benchmarks

Skip only if the benchmark plan said "none"; state that explicitly.

1. Follow `benchmarks/README.md`: extend the existing harness, measure only the affected paths, at least three alternating before/after processes, validation outside timing.
2. Compare with `npm run bench:compare`. Report environment, parameters, medians and ranges, and what was not measured (GPU, frame time, memory).
3. Never claim an improvement the ranges do not support. Put the summary in the PR description, not in `docs/`.

## Wrap-up

Report: what changed, test/check results (including failures or unavailable checks), benchmark summary, and any deviation from the approved analysis.
