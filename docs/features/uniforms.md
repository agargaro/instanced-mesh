# Per-instance uniforms

Status: implemented on the three configurations. Covers the FEATURES row "Per-instance uniforms".

Legacy sources: `src/core/feature/Uniforms.ts` (`initUniformsPerInstance`, `setUniformAt`, `getUniformAt`, schema packing), `src/core/utils/SquareDataTexture.ts` (`uniformsTexture`, GLSL generation, row uploads), `src/core/InstancedMesh2.ts` (`_onBeforeCompile` injection), `src/core/feature/LOD.ts` (levels read the parent texture), `InstancedEntity.setUniform`/`getUniform`; examples `uniforms`, `customMaterial`, `customMaterialTextureArray`.

## Structure

Each concern lives in its own module, as legacy split the API (`Uniforms.ts`) from storage and GLSL generation (`SquareDataTexture.ts`). Modules depend only downwards: the layout knows nothing of renderers, shader generators know nothing of the mesh.

| Module | Responsibility |
| --- | --- |
| `src/utils/uniformLayout.ts` | Layout types and pure functions: schema validation, sizes, packing into `vec4` rows, stage policy. No three.js, no mesh |
| `src/features/Uniforms.ts` | Public types and API on the `InstancedMesh2` prototype: initialization, buffer creation and LOD sharing, `setUniformAt`/`getUniformAt` |
| `src/core/InstancedEntity.ts` | `setUniform`/`getUniform`, delegating to the mesh |
| `src/features/Instances.ts`, `Capacity.ts`, `src/core/InstancedMesh2.ts` | Zero on creation/reuse, growth and shrink, sharing with levels created later (as morph weights) |
| `src/renderers/webgl/UniformsShader.ts` | GLSL generation from a layout: fetch, unpacking, varyings, locals. Called by `injectInstancing`, which only splices the result |
| `src/renderers/webgl/DrawScope.ts`, `WebGLInstancedMesh2Adapter.ts` | Classic scope input (texture, layout) and shader variant |
| `src/renderers/adapters/mesh/InstancedMesh2AdapterBase.ts` | Upload preparation, shared by every configuration |
| `src/nodes/InstanceUniform.ts` | TSL node and `createUniformRead`: resolution against `builder.object`, unpacking from rows, ID varying |
| `src/install/node/MaterialReference.ts` | Node property override (`MaterialReferenceNode.prototype.setup`) |
| `src/index.ts` | Public exports (types, TSL node) |

Storage reuses `InstanceBuffer` and the existing data adapters; no uniform-specific adapter.

## Storage

One `InstanceBuffer` per owner (`_uniformBuffer`), shared with LOD levels, plus an immutable layout (`_uniformLayout`): name → `{ type, offset, size }`. `itemSize` is `4 × rows`, where `rows` is the number of `vec4` rows of the packed layout, so the existing adapters need no new layout:

- Textures (classic WebGL, fallback): `rows` texels per ID; the width is a power of two times `rows`, so an ID never crosses a texture row (as morph weights) and its first texel comes from a shift and a mask.
- Storage (WebGPU): a scalar buffer read as `vec4` rows through `createItemReader` (as morph weights and bones).

Packing (fixes the legacy overflow, see difference 1):

- Sizes: `float` 1, `vec2` 2, `vec3` 3, `vec4` 4, `mat3` 9, `mat4` 16 floats.
- Uniforms sorted by size, descending, then by name (deterministic layout, independent of key order).
- Sizes ≥ 4 start at a row boundary and occupy `ceil(size / 4)` rows; `mat3` leaves 3 free floats in its last row.
- Sizes < 4 go first-fit into a row with enough free floats; a value never crosses rows, so `vec2`/`vec3` are one swizzle of one texel.
- `rows` is the number of rows actually used.

Examples: `{ metalness: float, roughness: float, emissive: vec3 }` → 2 rows (legacy 2); `vec3, vec3, vec2` → 3 rows (legacy allocated 2 and wrote past the instance).

## Public API

```ts
type InstanceUniformType = 'float' | 'vec2' | 'vec3' | 'vec4' | 'mat3' | 'mat4';
type InstanceUniformSchema = Record<string, InstanceUniformType>;
interface InstanceUniformStages { vertex?: InstanceUniformSchema; fragment?: InstanceUniformSchema }
type InstanceUniformValueOf<T extends InstanceUniformType> = number | Vector2 | Vector3 | Color | Vector4 | Matrix3 | Matrix4; // by T
interface InstanceUniformLocation<T extends InstanceUniformType = InstanceUniformType> { readonly type: T }
// One location per uniform of S (vertex and fragment merged), typed by its declaration.
type InstanceUniformLocations<S extends InstanceUniformStages = InstanceUniformStages> = { readonly [name]: InstanceUniformLocation<type> };

interface InstancedMesh2 {
  initUniformsPerInstance<const S extends InstanceUniformStages>(schema: S): InstanceUniformLocations<S>;
  setUniformAt<T extends InstanceUniformType>(id: number, location: InstanceUniformLocation<T>, value: InstanceUniformValueOf<T>): void;
  getUniformAt(id: number, location: InstanceUniformLocation<'float'>): number;
  getUniformAt<T extends Exclude<InstanceUniformType, 'float'>, U extends InstanceUniformValueOf<T>>(id: number, location: InstanceUniformLocation<T>, target: U): U;
}

interface InstancedEntity {
  setUniform<T extends InstanceUniformType>(location: InstanceUniformLocation<T>, value: InstanceUniformValueOf<T>): void;
  getUniform(location: InstanceUniformLocation<'float'>): number;
  getUniform<T extends Exclude<InstanceUniformType, 'float'>, U extends InstanceUniformValueOf<T>>(location: InstanceUniformLocation<T>, target: U): U;
}

// TSL, exported from src/index.ts
function instancedUniform<T extends InstanceUniformType>(name: string, type: T, fallback?: Node<NoInfer<T>>): Node<T>;
```

- `initUniformsPerInstance(schema)` builds the layout, creates the buffer at the owner's capacity with every value 0, assigns it to the owner and its LOD levels and invalidates their shaders. On a LOD level it acts on the owner. A name in both stages is one value (same storage).
- **Accessors take locations only** ([AGENTS.md](../../AGENTS.md#performance): per-instance methods take handles resolved once). `initUniformsPerInstance` returns them: one property per uniform name, typed by the schema (the `const` type parameter keeps literal names and types), so a misspelled name, a value of another type or a read without target is a compile error, with no lookup and no type argument. A schema typed as `InstanceUniformStages` gives an index signature of untyped locations, which only write. The returned object is created once; each location is the layout entry itself. There is no lookup by name: code that needs a location keeps the returned object. A location stays valid for the mesh that returned it, its LOD levels and its `clone`/`copy` results (they share the layout object), through growth (layouts are never replaced); on a mesh with another layout it is undefined behavior, as the other unchecked paths. Names are used only at build time: `instancedUniform` and the node property override.
- `setUniformAt` writes the value with `toArray` (`float`: one store; column-major matrices; `Color` components in the working color space, as material uniforms) and marks the ID dirty. `getUniformAt` returns the number for `float`, otherwise reads into `target` with `fromArray` and returns it. Values are stored as given (no clamping, NaN kept).
- Entity methods delegate to the mesh with the entity ID, like `color`. Callbacks (`onCreation`, `updateInstances`) use locations resolved after `initUniformsPerInstance`.
- **No checks in the write and read paths**, as three.js (`InstancedMesh.setColorAt`/`setMatrixAt` call `toArray` unchecked, material uniforms take any value): misuse surfaces as the native error or as undefined data.
  - A location on a mesh without uniforms, a missing location (`undefined`), a number for a vector/matrix type, or a missing target: native `TypeError` (property read on `null`/`undefined`, or `toArray`/`fromArray` missing).
  - A string instead of a location (JavaScript callers, legacy code) is not resolved: the offset is NaN and the size is missing, so a number value or a read without target throws the native `TypeError`, while a vector or matrix write is lost and a read fills the target with `undefined`. TypeScript rejects it.
  - An object for `float` stores NaN; an object of another size (e.g. `Vector4` for `vec2`) writes its own length and may overwrite other values: undefined behavior, documented on the methods.
- `initUniformsPerInstance` validates its schema (not a hot path) and throws before any change:
  - `Error` when already initialized (re-initialization is [proposal 12](../PROPOSALS.md)).
  - `Error` for an empty schema, an unknown type, a name that is not a GLSL identifier (`/^[A-Za-z_][A-Za-z0-9_]*$/`, no `gl_` prefix, no `__`) or starts with `ezim2`, the reserved prefix of every library shader identifier (samplers, the draw-ID attribute, varyings, functions, locals), or a name declared in both stages with different types.
  - `RangeError` when the buffer exceeds `maxTextureSize`/`maxStorageBufferBindingSize` (adapter `getArrayLength`), as other data buffers.

Differences from legacy:

1. **Packing fixed**: rows come from the packed layout, not from the float total; legacy overflowed into the next instance for layouts such as `vec3, vec3, vec2`. Legacy also used 1- or 2-channel textures for totals below 3 floats; the rewrite always uses RGBA rows (one layout for every data buffer).
2. **New and reused IDs start at zero**, like morph weights and as reused colors start white. Legacy kept the previous owner's values on reuse.
3. **A second `initUniformsPerInstance` throws**; legacy replaced the texture and lost the values.
4. **Schema errors are explicit** (empty schema, invalid name or type, conflicting stages); legacy built a broken texture or shader. Write/read paths stay unchecked, as legacy.
5. **On a LOD level, `initUniformsPerInstance` acts on the owner**; legacy silently ignored it.
6. **No public texture**: `uniformsTexture`, `SquareDataTexture` and `maxUpdateCalls` are removed; storage is internal. `uniformsBuffer.partialUpdate` (default `true`) selects range or scatter uploads of the changed instances, or full uploads ([data buffers](data-buffers.md)).
7. **Node renderers**: TSL access through the exported node and the material property override. Legacy had no node support.
8. **Locations instead of names**: legacy `setUniformAt(id, name, value)`, `getUniformAt(id, name, target?)` and `entity.setUniform(name, value)`/`getUniform(name, target?)` take a location returned by `initUniformsPerInstance`, which legacy returned nothing from; the name overloads are removed, and so are the types `InstanceUniformValue` and `InstanceUniformObject` (`InstanceUniformValueOf<InstanceUniformType>` is the same union). Migration: keep the object returned by `initUniformsPerInstance` and pass its properties instead of names.

## Contracts

- **Ownership**: the owner owns buffer and layout; LOD levels (main and shadow) share both, also levels added after initialization. Values are indexed by stable ID: culling, sorting and LOD never move them.
- **Dirty tracking**: one `markDirty(id)` per write; unchanged frames upload nothing; writes to several names of one ID share a row upload.
- **Lifecycle**: creation and reuse write zero to the ID's item before `onCreation` (so callbacks can set uniforms, as the legacy examples do); growth zero-fills new IDs and preserves live ones; shrink drops the tail.
- **Temporary references**: none; getters write into caller targets. Callbacks with the reused temporary entity may call `setUniform`.
- **Selection, raycasting, bounds**: unaffected. Shader code that displaces vertices with a uniform is outside the bounds contract, as `positionNode`/`onBeforeCompile` displacement for three.js meshes. Previous-frame matrices (velocity) do not include such displacement.
- **Passes**: on classic WebGL every material compiled in the mesh scope receives the uniforms (groups, override, depth and distance materials); a material that does not reference a name ignores it. On node renderers every material whose graph reads the uniform (explicitly or through the property override) receives it, override materials included.
- **Interaction with color/opacity**: independent buffers; a per-instance `opacity` or `color`/`diffuse` override and `setColorAt`/`setOpacityAt` multiply as material values and instance colors do.

## Backend impact

### Classic WebGLRenderer

Legacy semantics, preserved: at the start of `main` a local named as the uniform shadows any material uniform with the same name (`metalness`, `emissive`, `diffuse`, a `ShaderMaterial` uniform, a uniform added in the user's `onBeforeCompile`). The local exists even when the material declares no such uniform, so custom code can read it.

Stage policy, as legacy (`fetchInFragmentShader`):

- **Schema with vertex names**: the vertex `main` fetches every uniform (vertex and fragment names) by draw ID, declares its locals and writes one interpolated varying per uniform, equal on every vertex of the instance; the fragment `main` declares the locals from those varyings (to convert one to an integer, round it: `int( x + 0.5 )`). Every name is readable in both stages. Vertex displacement and per-vertex use of the values work, and the fragment does no texture fetch.
- **Fragment-only schema**: the vertex stage writes the stable ID as one interpolated `float`; the fragment `main` rounds it back (`+ 0.5`), fetches every uniform and declares its locals. No per-uniform varyings.
- Limit, as legacy: with vertex names, the varyings count against `MAX_VARYING_VECTORS` (a `mat4` uses 4, `mat3` 3, every other type 1); exceeding it is a shader link error surfaced by three.js.
- Instance limit: on WebGL (classic fragment-only schemas and the fallback) the stable ID crosses stages as a float, exact only below 2^24, so per-instance uniforms support stable IDs up to 16,777,215. Larger IDs are not checked.

Other points:

- One sampler uniform `ezim2Uniforms` (shared uniform object, bound per draw like colors and morph weights).
- Variant: the layout (with its stage policy) is a dimension of the shader variant: each distinct layout key gets a small ID on its first draw, private material properties are kept per layout ID and variant, and the program cache key gains `Uniforms<id>,`. Meshes with different layouts never share programs; meshes with equal layouts do.
- Limits, as legacy: only reads inside `main` see the local (three.js chunks read material uniforms inside `main`); a name equal to a local three.js declares in `main` (e.g. `diffuseColor`) is a shader compile error, surfaced by three.js. Built-in names follow three.js GLSL: `diffuse` is `color`, and `emissive` already includes `emissiveIntensity`.

### WebGPU and WebGL2 fallback (node)

- `createUniformRead` resolves at build time with `builder.object`: it reads the owner's buffer through one `createItemReader` per build (rows of the item, its address resolved once) and assembles the type with swizzles (`mat3` from three columns, `mat4` from four rows).
- Stage independent: every read goes through the stable-ID varying `ezim2Id` of the build (`DrawIndexAdapter.createIdVarying`, shared with instance colors), assigned from the draw index before the original `setupPosition` (its displacement reads `displacementScale` and `displacementBias` references, which the property override replaces): a `uint` on WebGPU, an interpolated `float` rounded back to `uint` on the fallback, where three.js 0.187.0 would make an integer varying flat (the vertex stage reads it after writing it). It is cached per `NodeBuilder`, not per mesh, because the fallback replaces its draw-index attribute on growth. The `vertex`/`fragment` split of the schema is accepted for portability and has no effect on node renderers.
- **Property override**: an installation patch of `MaterialReferenceNode.prototype.setup` (build time only, no per-draw cost, restored on uninstall). When `builder.object` is an `InstancedMesh2` whose layout has the referenced property with a compatible type (`float` ↔ `float`, `vec3` ↔ `color`/`vec3`, same type otherwise), the reference returns the instance read instead of the material uniform. Built-in node materials read their properties through these references (`MaterialNode` caches one per property), so the legacy `uniforms` example works unchanged. Names follow material properties, not GLSL uniforms: `color` (classic `diffuse`), and node `emissive` is still multiplied by `emissiveIntensity` (classic `emissive` already includes it).
- `instancedUniform(name, type, fallback?)`: when the drawn object is not an `InstancedMesh2` or its layout has no `name` of that type, the node resolves to `fallback`, so one node material can be shared with ordinary meshes and with meshes without that uniform. Without `fallback` the setup throws an `Error` naming the uniform (catches misspelled names); three.js 0.187.0 catches node build errors, reports them through its `error` logger (`THREE.TSL: …`, interceptable with `setConsoleFunction`) and draws the object with a default `NodeMaterial`. The property override needs no fallback: without a matching name, and for references bound to an explicit material, the material reference stays.
- The node graph depends on the layout: initialization invalidates the shader of the owner and its levels (`invalidateShader`); the render cache key already includes the mesh identity.

## Test plan

CPU (`tests/unit/uniform-layout.test.ts` for the pure layout, `tests/unit/uniforms.test.ts` for the mesh API):

- Packing: every type alone; mixed layouts (`float×5`, `vec3+vec3+vec2`, `mat3+vec3`, `mat4+mat3+float`); rows equal the packed rows; no two names overlap; deterministic for any key order; legacy overflow layout regression.
- Stage policy: vertex names present → vertex fetch of all names; fragment-only → fragment fetch; name in both stages counted once.
- Schema errors: second initialization, empty schema, invalid type/name, conflicting stage types, storage limit; state unchanged after each error.
- Write/read roundtrip through locations of every type with a `Matrix4`/`Matrix3`/`Vector*`/`Color` reference; values 0, negative, NaN stored unchanged; neighbors and other IDs untouched.
- Misuse with a location on a mesh without uniforms, a `null` location, a number for a vector or a missing target throws a `TypeError` (documented native behavior, no explicit check).
- Each invalid schema is paired with its closest valid schema, which must be accepted.
- Dirty tracking: one write marks only its ID; no version change without writes.
- Lifecycle: new IDs zero; removed and reused IDs reset to zero; survivors keep values; growth preserves and zero-fills; shrink drops; sparse and high IDs; allocation boundaries (`instancesPerRow` edges).
- LOD: init on owner and on level act on one buffer; levels added later share it; shader invalidated on owner and levels.
- Entities: `setUniform`/`getUniform` through locations with and without `createEntityArray`, in `onCreation` with the temporary entity.
- Locations: one per uniform of both stages, typed by the schema, equal to the layout entries; one write marks its ID dirty; valid on LOD levels (returned by the owner or by a level), through growth, on entities and on `clone`/`copy` results.
- GLSL generation (`tests/unit/uniforms-shader.test.ts`): structure of both stage policies (sampler, fetch and locals in the expected stage, one varying per uniform or one float ID varying, no `flat` varying). Unpacking and column order are certified by the GPU tests.
- TSL node identity and declared node type.

GPU (`tests/browser/uniforms-*.ts` through a shared suite, run on WebGLRenderer, fallback, `forceWebGL` and native WebGPU; pixels against ordinary meshes with per-mesh material values):

- Every type read in the vertex stage (displacement) and in the fragment stage (output color); `mat3`/`mat4` with nonuniform values to catch column order.
- Classic stage policy: vertex schema with fragment reads through varyings; fragment-only schema; vertex-only name read in the fragment.
- Classic: `MeshStandardMaterial` `metalness`/`roughness`/`emissive` per instance against one material per mesh; `ShaderMaterial` with a declared uniform; uniform added in a user `onBeforeCompile` (legacy `customMaterial`).
- Node: explicit node in `colorNode`/`positionNode`; property override of `metalness`/`roughness`/`emissive`/`color` on `MeshStandardNodeMaterial` and on a `MeshStandardMaterial` converted by the renderer; a material shared with an ordinary mesh, a mesh without uniforms and a mesh with another type (fallback); a reference bound to another material; the build error without fallback, observed through `setConsoleFunction`.
- Node: property override of `displacementScale`/`displacementBias`, which three.js reads inside its own `setupPosition` (a draw neither morphed nor skinned).
- Update after the first frame draws the new value without recompiling (program count and mesh `dispose` events unchanged); row-level uploads are covered by the shared data-buffer tests.
- Growth, removal and reuse after writes: new and reused IDs draw with zero values.
- Two meshes with different layouts sharing one material; equal layouts share programs and a different layout compiles one more (classic).
- Sorted LOD levels with their own materials draw each ID with its own values; override material and material groups; a lit scene with shadow casting (nested shadow pass on node renderers).
- Shader errors fail the tests.

Types (`tests/types/`): overloads of `getUniformAt`/`getUniform`, node type of the TSL export, value and target types checked through typed locations; locations typed from literal schemas of one or both stages, an index signature for a schema typed as `InstanceUniformStages`; a name instead of a location, a name missing from the schema and a read through an untyped location are compile errors (`@ts-expect-error`); there is no `getUniformLocation`.

## Benchmark plan

- `BENCH_SUITE=uniforms` in `benchmarks/index.ts`: `setUniformAt` through locations for `float`, `vec3` (`Color`) and `mat4` on 10,000 IDs, one uniform per loop and the mixed pattern (three uniforms per instance), and `getUniformAt` for `float`, `vec3` and `mat4` with a target, against `setColorAt`/`setMatrixAt`; before/after with `BENCH_SOURCE_ROOT` and `bench:compare`.
- Legacy comparison: port the `uniforms` and `customMaterial` scenes in `benchmarks/legacy-examples` to real per-instance uniforms (currently measured with plain materials) and rerun the affected examples on WebGLRenderer.
- Selection, sorting and upload paths of other buffers do not change.

## Out of scope

Exported GLSL chunks for hand-written `ShaderMaterial`s (`customMaterialTextureArray` also needs them), conversion of instanced attributes ([proposal 11](../PROPOSALS.md)), re-initialization ([proposal 12](../PROPOSALS.md)), `clone`/`copy`/`toJSON` of uniforms ([serialization](serialization.md)), public mesh `dispose()`.
