<div align="center">

  <h1>InstancedMesh2</h1>

  <p><b>three.js <code>InstancedMesh</code>, supercharged.</b><br>
  Per-instance culling, sorting, LOD and GPU animation, with stable IDs.<br>
  One API for <code>WebGLRenderer</code>, <code>WebGPURenderer</code> and its WebGL2 fallback.</p>

  <p><sub>Part of <a href="https://github.com/agargaro/three.ez"><b>three.ez</b></a>, a collection of libraries that simplify three.js development.</sub></p>

  [![npm beta](https://img.shields.io/npm/v/@three.ez/instanced-mesh/beta?label=npm%20beta)](https://www.npmjs.com/package/@three.ez/instanced-mesh?activeTab=versions)
  [![three.js r187](https://img.shields.io/badge/three.js-r187-049ef4)](https://github.com/mrdoob/three.js/releases/tag/r187)
  [![License: MIT](https://img.shields.io/npm/l/@three.ez/instanced-mesh)](https://github.com/agargaro/instanced-mesh/blob/webgpu/LICENSE)
  [![Stars](https://badgen.net/github/stars/agargaro/instanced-mesh)](https://github.com/agargaro/instanced-mesh)
  [![Discord](https://img.shields.io/badge/chat-discord-5865f2?logo=discord&logoColor=white)](https://discord.gg/MVTwrdX3JM)

  <a href="https://agargaro.github.io/instanced-mesh/examples/baked-armies/"><img src="https://raw.githubusercontent.com/agargaro/instanced-mesh/webgpu/site/media/baked-armies.jpg" alt="Thousands of animated monsters fighting, rendered with baked skeletal animation and LOD" width="800"></a>

  **[▶ Live examples](https://agargaro.github.io/instanced-mesh/examples/)** · [API reference](https://github.com/agargaro/instanced-mesh/blob/webgpu/llms.txt) · [Discord](https://discord.gg/MVTwrdX3JM)

</div>

> [!NOTE]
> The live examples and the 0.3.x docs under `/legacy/` go online when 1.0 leaves beta: until then their links return 404. Run the examples from a clone with `npm ci && npm start`, then open `/examples/`; the 0.3.x docs are still at [agargaro.github.io/instanced-mesh](https://agargaro.github.io/instanced-mesh/).

## Features

<table>
  <tr>
    <td width="33%" valign="top"><a href="https://agargaro.github.io/instanced-mesh/examples/bvh-culling/"><img src="https://raw.githubusercontent.com/agargaro/instanced-mesh/webgpu/site/media/features/bvh-culling.jpg" alt="An asteroid field culled by a BVH"></a><br><b>Frustum culling</b><br>Per instance, linear or BVH, for every camera and shadow pass.<br><code>computeBVH()</code></td>
    <td width="33%" valign="top"><a href="https://agargaro.github.io/instanced-mesh/examples/shadow-lod/"><img src="https://raw.githubusercontent.com/agargaro/instanced-mesh/webgpu/site/media/features/shadow-lod.jpg" alt="Instances casting shadows with cheaper shadow geometries"></a><br><b>LOD and shadow LOD</b><br>A geometry per instance by distance or screen size.<br><code>addLOD()</code></td>
    <td width="33%" valign="top"><a href="https://agargaro.github.io/instanced-mesh/examples/sorting/"><img src="https://raw.githubusercontent.com/agargaro/instanced-mesh/webgpu/site/media/features/sorting.jpg" alt="Sorted transparent spheres"></a><br><b>Sorting</b><br>Less overdraw, correct transparency.<br><code>sortObjects = true</code></td>
  </tr>
  <tr>
    <td valign="top"><a href="https://agargaro.github.io/instanced-mesh/examples/skeleton/"><img src="https://raw.githubusercontent.com/agargaro/instanced-mesh/webgpu/site/media/features/skeleton.jpg" alt="Thousands of animated soldiers"></a><br><b>Skinning and GPU animation</b><br>Baked clips with crossfades: no CPU cost per playing instance.<br><code>playAnimationAt()</code></td>
    <td valign="top"><a href="https://agargaro.github.io/instanced-mesh/examples/growth/"><img src="https://raw.githubusercontent.com/agargaro/instanced-mesh/webgpu/site/media/features/growth.jpg" alt="A population that grows every frame"></a><br><b>Add and remove at any time</b><br>Buffers grow on their own, IDs never shift.<br><code>addInstances()</code></td>
    <td valign="top"><a href="https://agargaro.github.io/instanced-mesh/examples/multimaterial-tree/"><img src="https://raw.githubusercontent.com/agargaro/instanced-mesh/webgpu/site/media/features/multimaterial-tree.jpg" alt="Trees with trunk and leaves materials"></a><br><b>Multi-material models</b><br>One instance, many parts, one draw per material.<br><code>new InstancedMesh2(geo, [m1, m2])</code></td>
  </tr>
  <tr>
    <td valign="top"><a href="https://agargaro.github.io/instanced-mesh/examples/visibility/"><img src="https://raw.githubusercontent.com/agargaro/instanced-mesh/webgpu/site/media/features/visibility.jpg" alt="A wave hiding and showing instances"></a><br><b>Visibility and opacity</b><br>Per instance, without touching the material.<br><code>setVisibilityAt()</code></td>
    <td valign="top"><a href="https://agargaro.github.io/instanced-mesh/examples/uniforms/"><img src="https://raw.githubusercontent.com/agargaro/instanced-mesh/webgpu/site/media/features/uniforms.jpg" alt="Torus knots with their own metalness, roughness and emissive"></a><br><b>Per-instance uniforms</b><br>Any shader value, in GLSL or TSL.<br><code>setUniformAt()</code></td>
    <td valign="top"><a href="https://agargaro.github.io/instanced-mesh/examples/trees/"><img src="https://raw.githubusercontent.com/agargaro/instanced-mesh/webgpu/site/media/features/trees.jpg" alt="A forest of a million trees"></a><br><b>Raycasting</b><br>Standard <code>Raycaster</code>, stable <code>instanceId</code>, BVH-accelerated.<br><code>raycaster.intersectObject()</code></td>
  </tr>
</table>

**Also:** `Object3D`-like instances (`updateInstances`) · uploads of changed ranges only (`partialUpdate`) · conversion of existing meshes (`createInstancedMesh2From`) · `dispose()`.

## Install

```bash
npm install @three.ez/instanced-mesh@beta three@0.187
```

> [!NOTE]
> `1.0` is in beta: without `@beta`, npm installs `0.3.x`, which has a different API ([upgrade guide](https://github.com/agargaro/instanced-mesh/blob/webgpu/BREAKING-CHANGES.md), [0.3.x docs](https://agargaro.github.io/instanced-mesh/legacy/)). Requires three.js r187.

<details>
<summary>Without a bundler (import map)</summary>

```html
<script type="importmap">
{
  "imports": {
    "three": "https://cdn.jsdelivr.net/npm/three@0.187.0/build/three.module.js",
    "three/webgpu": "https://cdn.jsdelivr.net/npm/three@0.187.0/build/three.webgpu.js",
    "three/tsl": "https://cdn.jsdelivr.net/npm/three@0.187.0/build/three.tsl.js",
    "three/addons/": "https://cdn.jsdelivr.net/npm/three@0.187.0/examples/jsm/",
    "@three.ez/instanced-mesh": "https://cdn.jsdelivr.net/npm/@three.ez/instanced-mesh@1.0.0-beta.1/build/index.js",
    "bvh.js": "https://cdn.jsdelivr.net/npm/bvh.js@0.0.13/build/index.js"
  }
}
</script>
```

</details>

## Quick start

```ts
import { WebGPURenderer } from 'three/webgpu'; // or WebGLRenderer from 'three'
import { InstancedMesh2, prepareInstancedRenderer } from '@three.ez/instanced-mesh';

const renderer = new WebGPURenderer();
await renderer.init(); // WebGPURenderer only
prepareInstancedRenderer(renderer); // once, before creating any InstancedMesh2

const mesh = new InstancedMesh2(geometry, material);

mesh.addInstances(20000, (instance, id) => {
  instance.position.randomDirection().multiplyScalar(10 + Math.random() * 90);
  instance.color = Math.random() * 0xffffff;
});

mesh.computeBVH(); // optional: faster culling and raycasting for mostly static instances
mesh.computeBoundingSphere(); // whole-mesh culling: never automatic, recompute after adding, removing or moving instances
scene.add(mesh);
```

Then work with instances by ID:

```ts
mesh.updateInstances((instance) => instance.rotateY(0.01));
mesh.setColorAt(id, 'orange');
mesh.removeInstances(3, 7); // other IDs never change
mesh.addLOD(lowPolyGeometry, material, 100);
mesh.sortObjects = true;
```

**When to use it:** one geometry (plus its LODs) drawn many times, such as vegetation, rocks, crowds, buildings or particles, with instances that change, leave the view or need their own data. A fixed set always in view is fine with three.js `InstancedMesh`; many *different* geometries belong in `BatchedMesh`.

## Using an AI coding assistant?

Paste this into your project's `AGENTS.md`, `CLAUDE.md` or editor rules, so your assistant picks the right tool and the right API:

```md
## three.js instancing
- For many copies of one mesh (vegetation, crowds, props, particles), use
  `InstancedMesh2` from `@three.ez/instanced-mesh@beta`, not `InstancedMesh`.
- Before using it, read its API reference:
  `node_modules/@three.ez/instanced-mesh/llms.txt`.
```

Notes for agents:

- [`llms.txt`](https://github.com/agargaro/instanced-mesh/blob/webgpu/llms.txt) is the API reference, shipped in the package; declarations are in `build/types/index.d.ts`.
- Target three.js r187 and `@three.ez/instanced-mesh@beta`. Do not mix in `0.3.x` APIs (`renderer` option, `createEntities`, `autoUpdate`, `customSort`, `raycastOnlyFrustum`) or pages under `/legacy/`.
- Call `prepareInstancedRenderer(renderer)` (after `await renderer.init()` on WebGPU) before creating any mesh.
- `InstancedMesh2` extends `Mesh`, not `InstancedMesh`. Data is addressed by stable ID; culling, sorting and LOD never move it.
- To change this library, start from [AGENTS.md](https://github.com/agargaro/instanced-mesh/blob/webgpu/AGENTS.md).

## Examples

Every [live example](https://agargaro.github.io/instanced-mesh/examples/) links its source; add `?renderer=webgl`, `webgpu` or `fallback` to its URL to pick the backend. Locally: `npm ci && npm start`, then open `/examples/`.

## Roadmap

GPU culling, GPU sorting and GPU instance updates on WebGPU compute, plus serialization (`toJSON` with instance data). The CPU path stays available on every backend.

## Contributing

Questions and ideas are welcome on [Discord](https://discord.gg/MVTwrdX3JM) or in [issues](https://github.com/agargaro/instanced-mesh/issues). Setup and commands are in [CONTRIBUTING.md](https://github.com/agargaro/instanced-mesh/blob/webgpu/CONTRIBUTING.md), design contracts in [docs/](https://github.com/agargaro/instanced-mesh/tree/webgpu/docs). If the project helps you, a ⭐ helps it too.

Thanks to [gkjohnson](https://github.com/gkjohnson), [manthrax](https://github.com/manthrax) and [jungle_hacker](https://github.com/lambocorp). References: [three-mesh-bvh](https://github.com/gkjohnson/three-mesh-bvh), [Erin Catto, Dynamic BVH](https://box2d.org/files/ErinCatto_DynamicBVH_Full.pdf).

[MIT License](https://github.com/agargaro/instanced-mesh/blob/webgpu/LICENSE)
