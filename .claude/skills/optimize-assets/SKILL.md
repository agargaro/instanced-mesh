---
name: optimize-assets
description: Optimize glTF/GLB models and their textures for the examples with gltfpack — meshopt compression, KTX2 (Basis Universal) textures, texture size limits and simplification checked visually — then update the example loaders and verify every backend. Use when adding or shrinking models or textures under public/assets.
argument-hint: <models or textures to optimize, and goals such as texture size or triangle budget>
---

# Asset optimization workflow

Optimize: $ARGUMENTS

Never generate LOD levels or LOD files: the examples build them at runtime with meshoptimizer (`@three.ez/simplify-geometry`). Simplification here only lightens the base model, once, where the result shows no visible difference.

Work in a new `.cache/<topic>/` folder for every intermediate file (`.cache` is git-ignored; never delete existing content there). Tools for these steps are in `.claude/skills/optimize-assets/tools/`.

## 1. Tools

1. Use the **native** gltfpack: the npm build (`npx gltfpack`) has no BasisU and cannot write KTX2. Ask the user before downloading `gltfpack-<os>.zip` from the latest release at https://github.com/zeux/meshoptimizer/releases (state file name and size), unpack it to `.cache/<topic>/bin/`, and check `gltfpack -v`.
2. `node_modules` must match the lockfile. In a worktree run `npm ci`: otherwise Node and Vite resolve the main checkout's `node_modules`, which may hold another three.js version. Check `node -p "require('./node_modules/three/package.json').version"`.

## 2. Analysis (stop for approval)

1. Inspect every input: `node .claude/skills/optimize-assets/tools/inspect-glb.mjs <files>` prints triangles, attributes and component types, images, materials and clips. Pass `.ktx2` files too to print their header.
2. Find how the examples consume each asset (`grep -rn "<file name>" examples benchmarks`) and note what constrains the flags:
   - Code that reads attributes as raw values (`getComponent` into new float arrays, merges): quantized positions put their scale in the node transform, and quantized UVs put it in `KHR_texture_transform` on the material's textures. Use float positions and UVs (`-vpf -vtf`).
   - Clips retargeted onto other rigs: keep constant tracks (`-ac`), since a track equal to the source rest pose is not constant on the target rig. Do not resample (`-af 0`).
   - Lookups by node name (bones such as `pelvis`): keep named nodes (`-kn`).
   - Textures used outside the glTF (array textures, variants) and runtime LOD parameters given as triangle ratios.
3. Present the plan in chat: flags per file, texture classes and size limit, simplification candidates, code changes. **Stop** and wait for approval.

## 3. Pack

Always start from the **original** files (`git show <ref>:public/assets/<file> > .cache/<topic>/<file>` if the working copy is already packed). Run gltfpack once per file with every option. Never pack a packed file: quantization and simplification would compound.

| Flag | Why |
|---|---|
| `-c -ce ext` | meshopt compression with `EXT_meshopt_compression`, which three.js GLTFLoader decodes with `setMeshoptDecoder` |
| `-vpf -vtf` | float positions and UVs, when code reads raw attributes (see analysis) |
| `-kn` | keep named nodes (bones looked up by name) |
| `-ac -af 0` | keep constant tracks, no resampling (animation libraries, retargeting) |
| `-tc -tu normal` | KTX2: ETC1S for color and attribute maps, UASTC for normal maps |
| `-tl <N>` | limit texture size, e.g. `-tl 1024` |
| `-si <R> -se <E>` | simplification: target ratio `R`, error limit `E` relative to the mesh extent; the error limit is what decides (see step 4) |

Example (the Imp and Puglin of the monster examples):

```
gltfpack -i Imp.orig.glb -o Imp.glb -c -ce ext -vpf -vtf -kn -si 0.5 -se 0.004 -tc -tu normal -tl 1024
gltfpack -i UAL1_Standard.orig.glb -o UAL1_Standard.glb -c -ce ext -kn -ac -af 0
```

### Textures outside the glTF

gltfpack only encodes images referenced by a glTF. `tools/encode-textures.mjs` wraps each image in a one-triangle glTF and keeps the `.ktx2`:

```
node .claude/skills/optimize-assets/tools/encode-textures.mjs <gltfpack> <outDir> <images...> -- -tc -tl 1024
```

Encode with the same flags as the textures they will be combined with. Layers of one array texture must share size, encoding, color space and mip count: check with `inspect-glb.mjs` on the `.ktx2` files. gltfpack drops an alpha channel that is fully opaque, which keeps variants consistent.

## 4. Simplification of the base model (visual)

This step produces one lighter base model per file, never LOD levels.

1. Sweep the error limit with a fixed ratio (e.g. `-si 0.5 -se 0.001|0.002|0.004|0.008`), geometry only (no `-tc`, faster), and print triangle counts with `inspect-glb.mjs`. Permissive mode (`-sp`) did not reduce more on skinned characters: UV seams are not the limit.
2. Compare the originals and candidates on `tools/compare.html` (served by the dev server, `npm start` or `preview_start`), one column per file, front and back rows, `view=head` for a close-up, `wire=1` for wireframe:

   ```
   node .claude/skills/optimize-assets/tools/shots.mjs http://localhost:<port> .cache/<topic>/compare "/.claude/skills/optimize-assets/tools/compare.html?files=/.cache/<topic>/Imp.orig.glb,/.cache/<topic>/Imp.se0.004.glb&view=head"
   ```

3. Pick the largest error with no visible difference in close-ups (thin spikes, hair, eyes and silhouettes break first). The rest pose does not show skinning artifacts: also check the animated examples.
4. Do not create levels, but keep the runtime ones consistent: rescale runtime LOD parameters given as ratios of the source triangles so each level keeps its triangle count: `newRatio = oldRatio · oldTriangles / newTriangles` (e.g. `CALIBRATED_LEVELS` in `examples/baked-armies/battle.ts`). Error-based parameters are relative and stay. Report the generic ratios that now yield fewer triangles (shadow levels, calibration defaults).

## 5. Code

1. Load packed assets through `withAssetLoaders(renderer, ...)` in `examples/shared/loaders.ts`: GLTFLoader with the meshopt decoder and a KTX2Loader whose `detectSupport` picks the formats of the **initialized** renderer; transcoder workers stop after loading. Functions that load assets take the renderer.
2. Combine KTX2 variants into array textures with `createCompressedArrayTexture` (`examples/shared/texture-array.ts`); canvas-based packing does not work on compressed data. Type the uniforms as `CompressedArrayTexture`.
3. Update file names (`.png` → `.ktx2`) and remove replaced originals from `public/assets` (git history keeps them).

## 6. Verify

1. `npm run typecheck` and `npx eslint <changed files> --max-warnings=0`.
2. Run every example that loads the assets on all backends and look at the screenshots: `webgpu`, `fallback` (WebGL2) and `webgl`:

   ```
   node .claude/skills/optimize-assets/tools/shots.mjs http://localhost:<port> .cache/<topic>/shots "/examples/<example>/?renderer=webgpu" "/examples/<example>/?renderer=fallback" "/examples/<example>/?renderer=webgl"
   ```

   Each must print `running` with no errors. The script renders headless, so it also works when the browser pane is hidden.
3. Benchmarks that load the assets (`benchmarks/*-page.ts`) follow signature changes; comparisons against commits before the change cannot load the new files.

## 7. Report

Sizes before/after per file and total, triangles before/after, flags used, verified backends, and open choices (texture size, error limit, rescaled parameters). Nothing is committed without authorization.
