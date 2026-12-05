# Project guidelines

TypeScript rewrite of `@three.ez/instanced-mesh` for three.js 0.187.0, supporting `WebGLRenderer`, `WebGPURenderer` on actual WebGPU, and its WebGL2 fallback (including `forceWebGL`). Priorities: correctness, performance, usability. Preserve legacy functionality, not legacy bugs.

## Documents

- [docs/ARCHITECTURE.md](docs/ARCHITECTURE.md): composition, installation, storage and synchronization contracts. Read before touching `src/renderers/` or `src/core/`.
- [docs/CODE_STYLE.md](docs/CODE_STYLE.md): function size, paragraphs, file layout. Read before writing or reviewing code in `src/`.
- [docs/FEATURES.md](docs/FEATURES.md): feature matrix; per-feature contracts in `docs/features/<feature>.md`.
- [docs/PROPOSALS.md](docs/PROPOSALS.md): design proposals under evaluation, not contracts.
- `tests/README.md`, `benchmarks/README.md`: how to test and measure.
- Docs describe what is true now. Verification reports, measurements and change logs go in the PR description, not in `docs/`.

## Workflow

- 1.0 lives on `webgpu`: branch from it and open pull requests against it (`gh pr create --base webgpu`). The default branch `master` keeps 0.3.x until 1.0 is stable.
- New or changed public feature: use the `/feature` skill (analysis → tests → code → benchmarks).
- Renderer, adapter, storage or core internals: use the `/core` skill (analysis → code → tests).
- Stop after analysis and wait for approval. Public API changes and material incompatibilities always need agreement first.
- Before a PR run `npm run check`; run `npm run test:webgpu` when the change can affect native WebGPU. Report failing or unavailable checks honestly.
- New or changed code in `src/` adds no `npm run lint:style` warnings. Fix existing ones only in dedicated refactors with a before/after benchmark that shows no slowdown.

## Rules

- Never drop a feature or a backend path to simplify another backend. Verify each configuration separately; WebGL fallback never certifies WebGPU.
- Indirection `draw slot -> stable ID -> data`: culling, sorting and LOD reorder IDs, never instance data. Capacity, active population, used range and draw count stay distinct.
- Folders in `src/install/` and `src/renderers/` are named after the configurations their code serves (`webgl/`, `webgl-shared/`, `node/`, `webgpu/`, `webgl-fallback/`, root for all three): see [ARCHITECTURE.md §1](docs/ARCHITECTURE.md#1-direction).
- Dependencies point from specialized to shared code, never the reverse. Code serving a set of configurations does not reference (import, `import type`, flags, names or constants) code serving fewer: `src/core/`, `src/features/`, `src/functions/`, `src/utils/` and the roots of `src/install/` and `src/renderers/` reference no specialized folder or adapter; `webgl-shared/` and `node/` reference neither each other nor a single configuration. When shared code needs a specialized concept, define a neutral one in shared code and let the specialization implement it. The only exception is the bootstrap, `src/install/Installation.ts`, which wires every configuration.
- Renderer detection only in bootstrap (`src/install/Installation.ts`). Use adapters and strategies, not renderer branches in shared code. Read `is*` flags, never `instanceof` or the `in` operator; hot paths read flags inline without calling a type guard.
- `src/features/` holds only files that add methods to `InstancedMesh2` (module augmentation) or override inherited ones. Public free functions go in `src/functions/`, internal helpers in `src/utils/`.
- Each feature file assigns `InstancedMesh2.prototype` methods as `function (this: InstancedMesh2, ...)`. The explicit `this` is required (ESLint enforces it): the prototype of a generic class is typed with `any` type arguments, so an inferred receiver silently loses type safety. Other parameters and the return type rely on contextual typing, also for generic and overloaded methods: never repeat the types the augmentation declares. `super` calls stay as thin wrappers in the class. Helpers that don't need `this` are module-level functions.
- Types and interfaces live in the module that owns them and are imported with `import type`: the module that implements or produces them, or, for adapter and strategy interfaces, the module that consumes them. Shapes of three.js private internals, which no module owns, live together in `src/install/ThreeInternals.ts`. Public types are exported only from `src/index.ts`. Module augmentations stay in feature files. These type rules apply only to `src/`.
- Supported instance transforms are TRS, including negative, nonuniform and zero scales. Shear is out of contract: do not add detection or special handling for it.
- Bounds stay conservative under transforms, morphing and skinning. Raycasts return world-space points/distances and correct IDs.

## Performance

- Hot paths: no closures, inline functions or avoidable allocations; no per-instance backend dispatch; no mandatory GPU readback.
- Public methods called per instance or per frame take handles resolved once (indices, locations), never names or keys looked up on every call; the method that creates the handles returns them, as `initUniformsPerInstance` does, or a separate method resolves a name to its handle, as `getClipIndex` does. No convenience overloads that add a lookup or a branch to these methods: there usability yields to performance.
- Copies of fewer than 20 fixed elements (e.g. a matrix) use explicit indexed assignments; larger or variable copies use `TypedArray.set`.
- Data buffers (matrices, colors, uniforms) use dirty tracking: unchanged data never uploads or reallocates. With `partialUpdate` (default `true`), each upload covers the range of the changed instances, or scatters them on the GPU when that costs less; with `partialUpdate = false` a change uploads the whole buffer once. The draw-index buffer is fully re-uploaded whenever selection runs; do not diff it against the previous frame.
- Never claim a speedup without a before/after measurement on the affected path. CPU time around `renderer.render` is not GPU time.
- A before/after targets about 5 minutes: three alternating pairs of reduced runs of the affected cases only; longer runs only for inconclusive cases, and ask before exceeding 15 minutes ([benchmarks/README.md](benchmarks/README.md#beforeafter)).
- Shaders that run on WebGL (classic and fallback) never use `flat` varyings, as in three.js: ANGLE emulates the last-vertex provoking convention on D3D11 at a large GPU cost. Per-instance values cross stages as interpolated floats; integers are converted back with `+ 0.5` before truncation, exact only below 2^24.
- Shaders never divide integers (`/`, `%`) by a value known only at run time, such as a texture size or a uniform: GPUs have no integer division instruction and emulate it with a long sequence on every vertex or fragment. Lay data out so addresses use shifts and masks (a power-of-two number of items per texture row), or divide by a compile-time constant, which compilers turn into a multiplication.

### V8

Always write `src/` for the best V8 optimization. ESLint enforces the first three rules in `src/`.

- Loops: only indexed `for` with a precomputed length, as in three.js: `for (let i = 0, l = array.length; i < l; i++)`. No `for...of`, `for...in`, `forEach` or callback array methods (`map`, `filter`, `reduce`, `some`, `every`, `find`...).
- Never `delete` properties; assign `null`/`undefined` instead.
- No `arguments`; use rest parameters outside hot paths.
- Stable shapes: initialize every field in the constructor (or as a class field), always in the same order and with one type per field (one sentinel, `null` or a number, not both). Never add properties after construction.
- Monomorphic hot paths: call sites in hot loops see one object shape and one function. Select strategies once (bootstrap or batch), not per instance.
- Numbers: use typed arrays for numeric data. Keep plain arrays to one element kind (SMI, double or object). Preallocate sparse ID-indexed arrays with `new Array<T | undefined>(capacity)`: writing far beyond `length` turns an array into slow dictionary mode. Empty slots stay holes (`undefined`); do not `fill` just to remove holes, reads were measured equally fast.
- No spread, rest, destructuring or object/array literals in hot paths: they allocate.
- Per-element math reads its data arrays and keeps intermediate values in locals: never in three.js math objects (`Vector3`, `Sphere`, `Plane`, `Matrix4`...), not even reused module-level temporaries, and not in scratch typed arrays. Object fields are heap boxes shared by every instance of the class, and any code in the page can make them generic (three.js 0.186.1 on WebGPU stores `undefined` into a `Vector3`), after which every write allocates; scratch typed arrays were measured slower than locals. Reading objects once per call is fine (e.g. frustum planes before the loop). Utilities called inside per-element loops take and return numbers; utilities that write into typed arrays are for code outside those loops. Shared math lives in small module-level functions in `src/utils/`.
- Explicit comparisons (`===`, `!== undefined`) instead of implicit conversions in hot code.

## Tests

- Every runtime change ships with tests; every bug fix with a regression that fails without it.
- Use independent references (`Matrix4`, `Object3D`, `Box3`, `Mesh.raycast`) and real renderers for GPU behavior. Shader/backend errors must fail tests. Never mock GPU operations to certify rendering.
- Always cover the awkward cases: empty/sparse populations, hidden/removed/reused IDs, allocation boundaries, invalid input, negative/nonuniform scales, transformed parents, multiple cameras/lights, nested rendering, shared-resource disposal.
- Target 100% line/branch/function coverage of `src/` without excluding runtime code.

## Conventions

- `noUncheckedIndexedAccess` is off: indices are valid by contract.
- In `src/`, non-null assertions (`!`) are forbidden; handle nullable values explicitly (e.g. `getGeometryBoundingSphere`).
- English for code and docs. In `src/`, comments are only JSDoc, as short as possible: long comments go unread. Never restate the code or the types.
  - Public methods and functions: one sentence on what it does, plus the parameters and the return value only where the name and types do not make them clear. Never `@throws`.
  - Types and interfaces: JSDoc only when the public API shows them to the user, exported or not.
  - Private members and non-exported functions: no JSDoc. Other internal code: a short note only for behavior the code does not make obvious.
  - Always keep `@internal` and `@default`.
  - Contracts, errors, edge cases, misuse, backend differences and rationale go in `docs/features/<feature>.md`.
- `/** @internal */` only where `stripInternal` must remove a declaration from what the package exposes: members of public classes, module augmentations, internal types in public signatures, and non-public exports of modules that `src/index.ts` re-exports from. Other modules (patches, adapters, utilities) do not use it: no public declaration reaches them.
- Do not edit generated output (`build/`).
- Never commit, push or publish without explicit authorization.
