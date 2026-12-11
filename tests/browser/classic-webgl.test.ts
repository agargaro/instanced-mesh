import { describe, expect, it, vi } from 'vitest';
import type { Material, Scene } from 'three';
import {
  AmbientLight, BufferAttribute, BufferGeometry, Color, DirectionalLight, DoubleSide, GLSL3, InstancedBufferAttribute, InstancedMesh, Matrix4, Mesh, MeshBasicMaterial, MeshDepthMaterial,
  MeshDistanceMaterial, MeshLambertMaterial, MeshMatcapMaterial, MeshNormalMaterial, MeshPhongMaterial, MeshPhysicalMaterial, MeshStandardMaterial, MeshToonMaterial,
  PlaneGeometry, PointLight, RawShaderMaterial, RGBADepthPacking, ShaderMaterial, SpotLight
} from 'three';
import { GLTFExporter } from 'three/examples/jsm/exporters/GLTFExporter.js';
import { mergeGeometries } from 'three/examples/jsm/utils/BufferGeometryUtils.js';
import { InstancedMesh2, uninstallInstancedRenderer } from '../../src/index.js';
import type { GLDrawIndices } from '../../src/renderers/webgl/GLDrawIndices.js';
import { drawIdAttributeName } from '../../src/renderers/webgl/GLDrawIndices.js';
import { sceneOf, withClassicRenderer } from './classic-probe.js';
import type { ClassicHarness } from './classic-probe.js';

type MaterialSet = Material | Material[];

function disposeMesh(mesh: InstancedMesh2): void {
  mesh._adapter.dispose();
  mesh._matrixBuffer.adapter.dispose();
  mesh._indexBuffer.adapter.dispose();
  mesh._colorBuffer?.adapter.dispose();
}

function instancedMesh(geometry: BufferGeometry, material: MaterialSet, xs: number[], z = 0): InstancedMesh2 {
  const mesh = new InstancedMesh2(geometry, material, { capacity: xs.length });
  mesh.frustumCulled = false;
  mesh.addInstances(xs.length, (instance, id) => {
    instance.position.set(xs[id], 0, z);
  });
  return mesh;
}

function ordinaryMesh(geometry: BufferGeometry, material: MaterialSet, x: number, z = 0): Mesh {
  const mesh = new Mesh(geometry, material);
  mesh.position.set(x, 0, z);
  return mesh;
}

/** Ordinary meshes at the given x positions and colors, sharing the geometry. */
function reference(harness: ClassicHarness, geometry: PlaneGeometry, instances: Array<[number, number]>): Uint8Array {
  const materials = instances.map(([, color]) => new MeshBasicMaterial({ color }));
  try {
    return harness.render(sceneOf(...instances.map(([x], i) => ordinaryMesh(geometry, materials[i], x))));
  } finally {
    for (const material of materials) material.dispose();
  }
}

function rgba(color: number): number[] {
  return [color >> 16, (color >> 8) & 0xff, color & 0xff, 255];
}

/** A plane split into a left and a right cell, each in its own group. */
function groupedGeometry(order: 'ordered' | 'reordered' | 'repeated'): PlaneGeometry {
  const geometry = new PlaneGeometry(0.25, 0.25, 2, 1);
  if (order === 'reordered') {
    geometry.addGroup(6, 6, 1);
    geometry.addGroup(0, 6, 0);
  } else {
    geometry.addGroup(0, 6, 0);
    geometry.addGroup(6, 6, order === 'repeated' ? 0 : 1);
  }
  return geometry;
}

function hooksOf(material: Material): unknown[] {
  return [material.onBeforeCompile, material.customProgramCacheKey, JSON.stringify(material.defines ?? null)];
}

describe('classic WebGLRenderer draws', () => {
  it('draws the lifecycle of instances like ordinary meshes and uploads only the changed matrix', async () => {
    await withClassicRenderer((harness) => {
      const geometry = new PlaneGeometry(0.25, 0.25);
      const material = new MeshBasicMaterial();
      const mesh = new InstancedMesh2(geometry, material, { capacity: 1 });
      mesh.frustumCulled = false;
      const scene = sceneOf(mesh);
      try {
        const verify = (expected: Array<[number, number]>): void => {
          const actual = harness.render(scene);
          expect(mesh.count).toBe(expected.length);
          expect(harness.mismatches(actual, reference(harness, geometry, expected))).toBe(0);
          for (const [x, color] of expected) expect(harness.pixel(actual, x)).toEqual(rgba(color));
        };
        verify([]);
        mesh.addInstances(1, (instance) => {
          instance.position.x = -0.5;
        });
        verify([[-0.5, 0xffffff]]);
        mesh.setColorAt(0, 0xff0000);
        verify([[-0.5, 0xff0000]]);
        mesh.addInstances(2, (instance, id) => {
          instance.position.x = (id - 1) * 0.5;
        });
        mesh.setColorAt(1, 0x00ff00);
        mesh.setColorAt(2, 0x0000ff);
        verify([[-0.5, 0xff0000], [0, 0x00ff00], [0.5, 0x0000ff]]);

        const gl = harness.gl;
        const buffers = vi.spyOn(gl, 'bufferSubData');
        const textures = vi.spyOn(gl, 'texSubImage2D');
        const selection = vi.spyOn(mesh, 'performFrustumCulling');
        verify([[-0.5, 0xff0000], [0, 0x00ff00], [0.5, 0x0000ff]]);
        expect(selection).not.toHaveBeenCalled();
        expect(buffers.mock.calls.filter((call) => call[2] === mesh._indexBuffer.array)).toEqual([]);
        expect(textures).not.toHaveBeenCalled();

        mesh.setMatrixAt(2, new Matrix4().makeTranslation(0.25, 0, 0));
        verify([[-0.5, 0xff0000], [0, 0x00ff00], [0.25, 0x0000ff]]);
        expect(selection).toHaveBeenCalledOnce();
        expect(textures.mock.calls.map((call) => [call[8], call[4] * call[5]])).toEqual([[mesh._matrixBuffer.array, 3]]);
        expect(buffers.mock.calls.filter((call) => call[2] === mesh._indexBuffer.array)).toHaveLength(1);
        vi.restoreAllMocks();

        mesh.setVisibilityAt(1, false);
        verify([[-0.5, 0xff0000], [0.25, 0x0000ff]]);
        mesh.removeInstances(0);
        verify([[0.25, 0x0000ff]]);
        mesh.addInstances(1, (instance) => {
          instance.position.x = -0.5;
        });
        mesh.setColorAt(0, 0xffff00);
        verify([[-0.5, 0xffff00], [0.25, 0x0000ff]]);
        mesh.clearInstances();
        verify([]);
        mesh.addInstances(1);
        verify([[0, 0xffffff]]);
      } finally {
        disposeMesh(mesh);
        geometry.dispose();
        material.dispose();
      }
    });
  });

  it.each(['ordered', 'reordered', 'repeated', 'hidden'] as const)('draws grouped opaque and transparent materials (%s) with one selection', async (order) => {
    await withClassicRenderer((harness) => {
      const geometry = groupedGeometry(order === 'hidden' ? 'ordered' : order);
      const materials = [new MeshBasicMaterial(), new MeshBasicMaterial({ color: 0x0000ff, transparent: true, opacity: 0.5 })];
      const xs = [-0.5, 0, 0.5];
      const colors = [0xffffff, 0xffff00, 0xffffff];
      const mesh = instancedMesh(geometry, materials, xs);
      mesh.setColorAt(1, colors[1]);
      const ordinaryMaterials = colors.map((color) => [
        new MeshBasicMaterial({ color }),
        new MeshBasicMaterial({ color: color & 0x0000ff, transparent: true, opacity: 0.5 })
      ]);
      if (order === 'hidden') {
        materials[1].visible = false;
        for (const pair of ordinaryMaterials) pair[1].visible = false;
      }
      try {
        const selection = vi.spyOn(mesh, 'performFrustumCulling');
        const actual = harness.render(sceneOf(mesh));
        const expected = harness.render(sceneOf(...xs.map((x, id) => ordinaryMesh(geometry, ordinaryMaterials[id], x))));
        expect(harness.mismatches(actual, expected)).toBe(0);
        expect(harness.pixel(actual, -0.5 - 0.0625)).toEqual(rgba(0xffffff));
        expect(harness.pixel(actual, 0.5 + 0.0625)).toEqual(order === 'ordered' || order === 'reordered' ? [0, 0, 128, 255] : order === 'repeated' ? rgba(0xffffff) : [0, 0, 0, 255]);
        expect(selection).toHaveBeenCalledOnce();
        harness.render(sceneOf(mesh));
        expect(selection).toHaveBeenCalledOnce();
      } finally {
        disposeMesh(mesh);
        geometry.dispose();
        for (const material of [...materials, ...ordinaryMaterials.flat()]) material.dispose();
      }
    });
  });

  it('evaluates onFrustumEnter once per render call across groups and reuses selections without it', async () => {
    await withClassicRenderer((harness) => {
      const geometry = groupedGeometry('ordered');
      const materials = [new MeshBasicMaterial({ color: 0xff0000 }), new MeshBasicMaterial({ color: 0x00ff00 })];
      const xs = [-0.5, 0, 0.5];
      const mesh = instancedMesh(geometry, materials, xs);
      const ordinaries = xs.map((x) => ordinaryMesh(geometry, materials, x));
      let skipped = 1;
      const onFrustumEnter = vi.fn((id: number) => id !== skipped);
      const selection = vi.spyOn(mesh, 'performFrustumCulling');
      const expectFrame = (selections: number, callbacks: number, drawn: number[]): void => {
        const actual = harness.render(sceneOf(mesh));
        const expected = harness.render(sceneOf(...drawn.map((id) => ordinaries[id])));
        expect(harness.mismatches(actual, expected)).toBe(0);
        expect(selection).toHaveBeenCalledTimes(selections);
        expect(onFrustumEnter).toHaveBeenCalledTimes(callbacks);
      };
      try {
        expectFrame(1, 0, [0, 1, 2]);
        mesh.onFrustumEnter = onFrustumEnter;
        expectFrame(2, 3, [0, 2]);
        skipped = 2;
        expectFrame(3, 6, [0, 1]);
        mesh.onFrustumEnter = null;
        expectFrame(4, 6, [0, 1, 2]);
        expectFrame(4, 6, [0, 1, 2]);
      } finally {
        disposeMesh(mesh);
        geometry.dispose();
        for (const material of materials) material.dispose();
      }
    });
  });

  it.each(['basic', 'normal', 'depth', 'standard'] as const)('draws scene.overrideMaterial (%s) with groups and a material shared with an ordinary mesh', async (type) => {
    await withClassicRenderer((harness) => {
      const geometry = groupedGeometry('ordered');
      const plane = new PlaneGeometry(0.25, 0.25);
      const shared = new MeshBasicMaterial({ color: 0x00ff00 });
      const transparent = new MeshBasicMaterial({ color: 0x0000ff, transparent: true, opacity: 0.5 });
      const overrides = {
        basic: (): Material => new MeshBasicMaterial({ color: 0xff0000 }),
        normal: (): Material => new MeshNormalMaterial(),
        depth: (): Material => new MeshDepthMaterial(),
        standard: (): Material => new MeshStandardMaterial({ color: 0xff8000, roughness: 1, metalness: 0 })
      };
      const override = overrides[type]();
      const mesh = instancedMesh(geometry, [shared, transparent], [-0.5, 0]);
      mesh.setColorAt(1, 0x808080);
      const sharedHooks = hooksOf(shared);
      const overrideHooks = hooksOf(override);
      const get = harness.renderer.properties.get;
      const light = new DirectionalLight(0xffffff, 2);
      light.position.set(1, 1, 2);
      const scene = sceneOf(mesh, ordinaryMesh(plane, shared, 0.5), light);
      // three.js instanced meshes apply instance colors to every material with color_fragment, overrides included.
      const colored = new InstancedMesh(geometry, [shared, transparent], 1);
      colored.setColorAt(0, new Color(0x808080));
      const expectedScene = sceneOf(ordinaryMesh(geometry, [shared, transparent], -0.5), colored, ordinaryMesh(plane, shared, 0.5), light.clone());
      try {
        scene.overrideMaterial = override;
        expectedScene.overrideMaterial = override;
        const actual = harness.render(scene);
        expect(hooksOf(shared)).toEqual(sharedHooks);
        expect(hooksOf(override)).toEqual(overrideHooks);
        expect(harness.renderer.properties.get).toBe(get);
        const expected = harness.render(expectedScene);
        expect(harness.mismatches(actual, expected)).toBe(0);
        expect(harness.pixel(actual, -0.5)).not.toEqual([0, 0, 0, 255]);

        scene.overrideMaterial = null;
        expectedScene.overrideMaterial = null;
        expect(harness.mismatches(harness.render(scene), harness.render(expectedScene))).toBe(0);
      } finally {
        disposeMesh(mesh);
        geometry.dispose();
        plane.dispose();
        for (const material of [shared, transparent, override]) material.dispose();
        colored.dispose();
        light.dispose();
      }
    });
  });

  it.each(['phong', 'toon', 'matcap'] as const)('draws %s materials with instance colors like an InstancedMesh', async (type) => {
    await withClassicRenderer((harness) => {
      const geometry = new PlaneGeometry(0.25, 0.25);
      const materials = {
        phong: (): Material => new MeshPhongMaterial({ color: 0xffc080, specular: 0x404040, shininess: 20 }),
        toon: (): Material => new MeshToonMaterial({ color: 0xffc080 }),
        matcap: (): Material => new MeshMatcapMaterial({ color: 0xffc080 })
      };
      const material = materials[type]();
      const xs = [-0.5, 0, 0.5];
      const colors = [0xff0000, 0xffffff, 0x4080ff];
      const mesh = instancedMesh(geometry, material, xs);
      mesh.setColorAt(0, colors[0]);
      mesh.setColorAt(2, colors[2]);
      const instanced = new InstancedMesh(geometry, material, xs.length);
      for (let id = 0; id < xs.length; id++) {
        instanced.setMatrixAt(id, new Matrix4().makeTranslation(xs[id], 0, 0));
        instanced.setColorAt(id, new Color(colors[id]));
      }
      const light = new DirectionalLight(0xffffff, 2);
      light.position.set(1, 1, 2);
      const ambient = new AmbientLight(0xffffff, 0.5);
      const hooks = hooksOf(material);
      try {
        const actual = harness.render(sceneOf(mesh, light, ambient));
        expect(hooksOf(material)).toEqual(hooks);
        const expected = harness.render(sceneOf(instanced, light.clone(), ambient.clone()));
        expect(harness.mismatches(actual, expected)).toBe(0);
        expect(harness.pixel(actual, -0.5)).not.toEqual(harness.pixel(actual, 0));
        expect(harness.pixel(actual, 0.5)).not.toEqual(harness.pixel(actual, 0));
      } finally {
        disposeMesh(mesh);
        instanced.dispose();
        geometry.dispose();
        material.dispose();
        light.dispose();
        ambient.dispose();
      }
    });
  });

  it.each(['directional', 'point'] as const)('casts %s shadows with the custom depth material and its user hook', async (type) => {
    await withClassicRenderer((harness) => {
      const ground = new PlaneGeometry(4, 2);
      const plane = new PlaneGeometry(0.25, 0.25);
      const groundMaterial = new MeshLambertMaterial({ color: 0xffffff });
      const casterMaterial = new MeshLambertMaterial({ color: 0x000000, emissive: 0xffffff, shadowSide: DoubleSide });
      // three.js copies maps and alpha test from the drawn material, so the custom material differs by its hook: it drops half the map.
      const custom = type === 'point' ? new MeshDistanceMaterial() : new MeshDepthMaterial({ depthPacking: RGBADepthPacking });
      custom.onBeforeCompile = (parameters): void => {
        parameters.fragmentShader = parameters.fragmentShader.replace('#include <alphatest_fragment>', 'if ( gl_FragCoord.x < 128.0 ) discard;');
      };
      const groundZ = type === 'point' ? -0.2 : -1;
      const xs = [-0.5, 0, 0.5];
      const createLight = (): DirectionalLight | PointLight => {
        let light: DirectionalLight | PointLight;
        if (type === 'directional') {
          light = new DirectionalLight(0xffffff, 2);
          light.position.set(1, 0, 4);
        } else {
          light = new PointLight(0xffffff, 1, 0, 2);
          light.position.set(0, 0, 0.3);
          light.shadow.camera.near = 0.05;
        }
        light.castShadow = true;
        light.shadow.mapSize.set(256, 256);
        return light;
      };
      const groundMesh = (): Mesh => {
        const mesh = ordinaryMesh(ground, groundMaterial, 0, groundZ);
        mesh.receiveShadow = true;
        return mesh;
      };
      const setCustom = (caster: Mesh, material: Material | undefined): void => {
        if (type === 'point') caster.customDistanceMaterial = material;
        else caster.customDepthMaterial = material;
      };
      const mesh = instancedMesh(plane, casterMaterial, xs);
      mesh.castShadow = true;
      setCustom(mesh, custom);
      const casters = xs.map((x) => {
        const caster = ordinaryMesh(plane, casterMaterial, x);
        caster.castShadow = true;
        setCustom(caster, custom);
        return caster;
      });
      const light = createLight();
      const referenceLight = createLight();
      const scene = sceneOf(groundMesh(), mesh, light);
      const expectedScene = sceneOf(groundMesh(), ...casters, referenceLight);
      if (type === 'directional') {
        scene.add((light as DirectionalLight).target);
        expectedScene.add((referenceLight as DirectionalLight).target);
      }
      const hooks = hooksOf(custom);
      const shadowedPixels = (pixels: Uint8Array): number => Array.from({ length: 64 }, (_, column) => harness.pixel(pixels, column / 32 - 1 + 1 / 64)[0])
        .filter((red) => red < 20).length;
      try {
        const actual = harness.render(scene);
        expect(hooksOf(custom)).toEqual(hooks);
        expect(harness.mismatches(actual, harness.render(expectedScene))).toBe(0);
        expect(shadowedPixels(actual)).toBeGreaterThan(0);

        setCustom(mesh, undefined);
        for (const caster of casters) setCustom(caster, undefined);
        const uncustomized = harness.render(scene);
        expect(harness.mismatches(uncustomized, harness.render(expectedScene))).toBe(0);
        expect(shadowedPixels(uncustomized)).toBeGreaterThan(shadowedPixels(actual));
      } finally {
        disposeMesh(mesh);
        ground.dispose();
        plane.dispose();
        groundMaterial.dispose();
        casterMaterial.dispose();
        custom.dispose();
        light.dispose();
        referenceLight.dispose();
      }
    }, true);
  });

  it.each(['directional', 'spot', 'point'] as const)('casts %s shadows with a selection per shadow camera', async (type) => {
    await withClassicRenderer((harness) => {
      const ground = new PlaneGeometry(4, 2);
      const plane = new PlaneGeometry(0.25, 0.25);
      const groundMaterial = new MeshLambertMaterial({ color: 0xffffff });
      const casterMaterial = new MeshLambertMaterial({ color: 0x000000, emissive: 0xffffff, shadowSide: DoubleSide });
      const groundZ = type === 'point' ? -0.2 : -1;
      const xs = [-0.5, 0, 0.5];
      const createLight = (): DirectionalLight | SpotLight | PointLight => {
        let light: DirectionalLight | SpotLight | PointLight;
        if (type === 'directional') {
          light = new DirectionalLight(0xffffff, 2);
          light.position.set(1, 0, 4);
        } else if (type === 'spot') {
          light = new SpotLight(0xffffff, 20, 0, Math.PI / 4, 0, 0);
          light.position.set(0.5, 0, 3);
          light.target.position.set(0, 0, -1);
        } else {
          light = new PointLight(0xffffff, 1, 0, 2);
          light.position.set(0, 0, 0.3);
          light.shadow.camera.near = 0.05;
        }
        light.castShadow = true;
        light.shadow.mapSize.set(256, 256);
        return light;
      };
      const groundMesh = (): Mesh => {
        const mesh = ordinaryMesh(ground, groundMaterial, 0, groundZ);
        mesh.receiveShadow = true;
        return mesh;
      };
      const mesh = instancedMesh(plane, casterMaterial, xs);
      mesh.castShadow = true;
      const light = createLight();
      const referenceLight = createLight();
      const scene = sceneOf(groundMesh(), mesh, light);
      const expectedScene = sceneOf(groundMesh(), ...xs.map((x) => {
        const caster = ordinaryMesh(plane, casterMaterial, x);
        caster.castShadow = true;
        return caster;
      }), referenceLight);
      if (type !== 'point') {
        scene.add((light as DirectionalLight).target);
        expectedScene.add((referenceLight as DirectionalLight).target);
      }
      try {
        const selection = vi.spyOn(mesh, 'performFrustumCulling');
        const actual = harness.render(scene);
        expect(selection).toHaveBeenCalledTimes(type === 'point' ? 7 : 2);
        const expected = harness.render(expectedScene);
        expect(harness.mismatches(actual, expected)).toBe(0);
        const shadowed = Array.from({ length: 64 }, (_, column) => harness.pixel(actual, column / 32 - 1 + 1 / 64)[0]).filter((red) => red < 20);
        expect(shadowed.length).toBeGreaterThan(0);
        mesh.setVisibilityAt(2, false);
        expectedScene.children[3].visible = false;
        expect(harness.mismatches(harness.render(scene), harness.render(expectedScene))).toBe(0);
      } finally {
        disposeMesh(mesh);
        ground.dispose();
        plane.dispose();
        groundMaterial.dispose();
        casterMaterial.dispose();
        light.dispose();
        referenceLight.dispose();
      }
    }, true);
  });

  it('releases every variant program when the material is disposed and compiles them again on reuse', async () => {
    await withClassicRenderer((harness) => {
      const geometry = new PlaneGeometry(0.25, 0.25);
      const material = new MeshBasicMaterial({ color: 0x00ff00 });
      const plain = instancedMesh(geometry, material, [-0.5]);
      const colored = instancedMesh(geometry, material, [0]);
      colored.setColorAt(0, 0xff0000);
      const scene = sceneOf(plain, colored, ordinaryMesh(geometry, material, 0.5));
      try {
        const programs = harness.renderer.info.programs;
        expect(programs?.length).toBe(0);
        const actual = harness.render(scene);
        expect(programs?.length).toBe(3);
        harness.render(scene);
        expect(programs?.length).toBe(3);
        material.dispose();
        expect(programs?.length).toBe(0);
        expect(harness.mismatches(harness.render(scene), actual)).toBe(0);
        expect(programs?.length).toBe(3);
        expect(harness.pixel(actual, 0)).toEqual(rgba(0x000000));
        expect(harness.pixel(actual, -0.5)).toEqual(rgba(0x00ff00));
      } finally {
        disposeMesh(plain);
        disposeMesh(colored);
        geometry.dispose();
        material.dispose();
      }
    });
  });

  it('shares draw indices per geometry with other meshes, instanced meshes and ordinary meshes', async () => {
    await withClassicRenderer((harness) => {
      const geometry = new PlaneGeometry(0.25, 0.25);
      const material = new MeshBasicMaterial();
      const first = instancedMesh(geometry, material, [-0.75, -0.5]);
      const second = instancedMesh(geometry, material, [0, 0.25]);
      second.setColorAt(0, 0xff0000);
      second.setColorAt(1, 0x00ff00);
      const instanced = new InstancedMesh(geometry, material, 1);
      instanced.setMatrixAt(0, new Matrix4().makeTranslation(0.75, 0, 0));
      const scene = sceneOf(first, second, ordinaryMesh(geometry, material, 0.5), instanced);
      try {
        expect((first._indexBuffer.adapter as GLDrawIndices).attribute).toBe((second._indexBuffer.adapter as GLDrawIndices).attribute);
        const expected: Array<[number, number]> = [[-0.75, 0xffffff], [-0.5, 0xffffff], [0, 0xff0000], [0.25, 0x00ff00], [0.5, 0xffffff], [0.75, 0xffffff]];
        expect(harness.mismatches(harness.render(scene), reference(harness, geometry, expected))).toBe(0);
        first.setMatrixAt(1, new Matrix4().makeTranslation(-0.25, 0, 0));
        expected[1][0] = -0.25;
        expect(harness.mismatches(harness.render(scene), reference(harness, geometry, expected))).toBe(0);
        scene.remove(second);
        expect(harness.mismatches(harness.render(scene), reference(harness, geometry, [expected[0], expected[1], expected[4], expected[5]]))).toBe(0);
      } finally {
        disposeMesh(first);
        disposeMesh(second);
        instanced.dispose();
        geometry.dispose();
        material.dispose();
      }
    });
  });

  it('binds the textures of consecutive meshes sharing a material and a program', async () => {
    await withClassicRenderer((harness) => {
      const geometry = new PlaneGeometry(0.25, 0.25);
      const material = new MeshBasicMaterial();
      const first = instancedMesh(geometry, material, [-0.5]);
      const second = instancedMesh(geometry, material, [0.5]);
      const scene = sceneOf(first, second);
      try {
        for (let frame = 0; frame < 2; frame++) {
          expect(harness.mismatches(harness.render(scene), reference(harness, geometry, [[-0.5, 0xffffff], [0.5, 0xffffff]]))).toBe(0);
        }
        second.addInstances(1, (instance) => {
          instance.position.x = 0.75;
        });
        expect(harness.mismatches(harness.render(scene), reference(harness, geometry, [[-0.5, 0xffffff], [0.5, 0xffffff], [0.75, 0xffffff]]))).toBe(0);
      } finally {
        disposeMesh(first);
        disposeMesh(second);
        geometry.dispose();
        material.dispose();
      }
    });
  });

  it.each([false, true])('uploads data changes of consecutive meshes sharing a material with partialUpdate %s', async (partialUpdate) => {
    await withClassicRenderer((harness) => {
      const geometry = new PlaneGeometry(0.25, 0.25);
      const material = new MeshBasicMaterial();
      const first = instancedMesh(geometry, material, [-0.5]);
      const second = instancedMesh(geometry, material, [0.5]);
      first.setColorAt(0, 0xff0000);
      second.setColorAt(0, 0x00ff00);
      for (const mesh of [first, second]) {
        mesh.matricesBuffer.partialUpdate = partialUpdate;
        mesh.colorsBuffer!.partialUpdate = partialUpdate;
      }
      const scene = sceneOf(first, second);
      try {
        expect(harness.mismatches(harness.render(scene), reference(harness, geometry, [[-0.5, 0xff0000], [0.5, 0x00ff00]]))).toBe(0);
        first.setColorAt(0, 0x0000ff);
        second.setColorAt(0, 0xffff00);
        second.setMatrixAt(0, new Matrix4().makeTranslation(0.25, 0, 0));
        expect(harness.mismatches(harness.render(scene), reference(harness, geometry, [[-0.5, 0x0000ff], [0.25, 0xffff00]]))).toBe(0);
      } finally {
        disposeMesh(first);
        disposeMesh(second);
        geometry.dispose();
        material.dispose();
      }
    });
  });

  it('moves draw indices to a new geometry and survives geometry disposal', async () => {
    await withClassicRenderer((harness) => {
      const small = new PlaneGeometry(0.25, 0.25);
      const large = new PlaneGeometry(0.375, 0.375);
      const material = new MeshBasicMaterial();
      const mesh = instancedMesh(small, material, [-0.5, 0.5]);
      const scene = sceneOf(mesh);
      try {
        expect(harness.mismatches(harness.render(scene), reference(harness, small, [[-0.5, 0xffffff], [0.5, 0xffffff]]))).toBe(0);
        mesh.geometry = large;
        expect(small.getAttribute(drawIdAttributeName)).toBeUndefined();
        expect(large.getAttribute(drawIdAttributeName)).toBe((mesh._indexBuffer.adapter as GLDrawIndices).attribute);
        expect(harness.mismatches(harness.render(scene), reference(harness, large, [[-0.5, 0xffffff], [0.5, 0xffffff]]))).toBe(0);
        large.dispose();
        expect(harness.mismatches(harness.render(scene), reference(harness, large, [[-0.5, 0xffffff], [0.5, 0xffffff]]))).toBe(0);
        const clone = large.clone();
        expect(clone.getAttribute(drawIdAttributeName)).toBeUndefined();
        expect(new BufferGeometry().copy(large).toJSON().data?.attributes).not.toHaveProperty(drawIdAttributeName);
        const json = mesh.toJSON();
        expect(json.object).toHaveProperty('type', 'InstancedMesh2');
        expect(json.object).not.toHaveProperty('instanceMatrix');
        expect(json.object).not.toHaveProperty('count');
        expect(large.getAttribute(drawIdAttributeName)).toBe((mesh._indexBuffer.adapter as GLDrawIndices).attribute);
        expect(harness.mismatches(harness.render(scene), reference(harness, large, [[-0.5, 0xffffff], [0.5, 0xffffff]]))).toBe(0);
        clone.dispose();
      } finally {
        disposeMesh(mesh);
        small.dispose();
        large.dispose();
        material.dispose();
      }
    });
  });

  it('draws transparent double-sided passes and transmission with the cached selection', async () => {
    await withClassicRenderer((harness) => {
      const geometry = new PlaneGeometry(0.25, 0.25);
      const doubleSided = new MeshBasicMaterial({ color: 0x00ff00, transparent: true, opacity: 0.5, side: DoubleSide });
      const opaque = new MeshBasicMaterial({ color: 0xff0000 });
      const transmissive = new MeshPhysicalMaterial({ transmission: 1, roughness: 0, thickness: 0 });
      const back = instancedMesh(geometry, opaque, [-0.5, 0.5], -0.5);
      const front = instancedMesh(geometry, transmissive, [-0.5, 0]);
      const sides = instancedMesh(geometry, doubleSided, [0.5, 0.75], 0.25);
      try {
        const selection = vi.spyOn(sides, 'performFrustumCulling');
        const backSelection = vi.spyOn(back, 'performFrustumCulling');
        const actual = harness.render(sceneOf(back, front, sides));
        expect(selection).toHaveBeenCalledOnce();
        expect(backSelection).toHaveBeenCalledOnce();
        const expected = harness.render(sceneOf(
          ordinaryMesh(geometry, opaque, -0.5, -0.5), ordinaryMesh(geometry, opaque, 0.5, -0.5),
          ordinaryMesh(geometry, transmissive, -0.5), ordinaryMesh(geometry, transmissive, 0),
          ordinaryMesh(geometry, doubleSided, 0.5, 0.25), ordinaryMesh(geometry, doubleSided, 0.75, 0.25)
        ));
        expect(harness.mismatches(actual, expected)).toBe(0);
      } finally {
        for (const mesh of [back, front, sides]) disposeMesh(mesh);
        geometry.dispose();
        for (const material of [doubleSided, opaque, transmissive]) material.dispose();
      }
    });
  });

  it('composes user shader hooks and keeps shader material uniforms', async () => {
    await withClassicRenderer((harness) => {
      const geometry = new PlaneGeometry(0.25, 0.25);
      // The default program cache key is the hook source, so the two hooks differ in source, not only in captured values.
      const half = new MeshBasicMaterial();
      half.onBeforeCompile = (parameters): void => {
        parameters.fragmentShader = parameters.fragmentShader.replace('#include <dithering_fragment>', '#include <dithering_fragment>\n  gl_FragColor.rgb *= 0.5;');
      };
      const quarter = new MeshBasicMaterial();
      quarter.onBeforeCompile = (parameters): void => {
        parameters.fragmentShader = parameters.fragmentShader.replace('#include <dithering_fragment>', '#include <dithering_fragment>\n  gl_FragColor.rgb *= 0.25;');
      };
      const keyed = new MeshBasicMaterial({ color: 0xff0000 });
      keyed.userData['key'] = 'keyed';
      keyed.customProgramCacheKey = function (this: Material): string {
        return String(this.userData['key']);
      };
      const shader = new ShaderMaterial({
        uniforms: { tint: { value: 0.5 } },
        vertexShader: '#include <common>\nvoid main() {\n#include <begin_vertex>\n#include <project_vertex>\n}',
        fragmentShader: 'uniform float tint;\nvoid main() { gl_FragColor = vec4(1.0, tint, 0.0, 1.0); }'
      });
      const meshes = [instancedMesh(geometry, half, [-0.75]), instancedMesh(geometry, quarter, [-0.25]), instancedMesh(geometry, keyed, [0.25]),
        instancedMesh(geometry, shader, [0.75])];
      try {
        const actual = harness.render(sceneOf(...meshes));
        const expected = harness.render(sceneOf(ordinaryMesh(geometry, half, -0.75), ordinaryMesh(geometry, quarter, -0.25), ordinaryMesh(geometry, keyed, 0.25),
          ordinaryMesh(geometry, shader, 0.75)));
        expect(harness.mismatches(actual, expected)).toBe(0);
        expect(harness.pixel(actual, -0.75)).toEqual([128, 128, 128, 255]);
        expect(harness.pixel(actual, -0.25)).toEqual([64, 64, 64, 255]);
        expect(harness.pixel(actual, 0.75)).toEqual([255, 128, 0, 255]);
        expect(Object.keys(shader.uniforms)).toEqual(['tint']);
        expect(half.customProgramCacheKey).toBe(MeshBasicMaterial.prototype.customProgramCacheKey);
        expect(keyed.customProgramCacheKey()).toBe('keyed');
      } finally {
        for (const mesh of meshes) disposeMesh(mesh);
        geometry.dispose();
        for (const material of [half, quarter, keyed, shader]) material.dispose();
      }
    });
  });

  it('draws raw shader materials without a draw scope', async () => {
    await withClassicRenderer((harness) => {
      const geometry = new PlaneGeometry(0.25, 0.25);
      const raw = new RawShaderMaterial({
        glslVersion: GLSL3,
        vertexShader: 'in vec3 position; uniform mat4 modelViewMatrix; uniform mat4 projectionMatrix; void main() { gl_Position = projectionMatrix * modelViewMatrix * vec4(position, 1.0); }',
        fragmentShader: 'precision highp float; out vec4 color; void main() { color = vec4(0.0, 0.0, 1.0, 1.0); }'
      });
      const mesh = instancedMesh(geometry, raw, [-0.5, 0.5]);
      try {
        const actual = harness.render(sceneOf(mesh));
        expect(harness.pixel(actual, 0)).toEqual(rgba(0x0000ff));
        expect(harness.pixel(actual, 0.5)).toEqual(rgba(0x000000));
        expect(Object.hasOwn(raw, 'onBeforeCompile')).toBe(false);
      } finally {
        disposeMesh(mesh);
        geometry.dispose();
        raw.dispose();
      }
    });
  });

  it('restores the prototype flags on uninstall and keeps the class draw hooks', async () => {
    const onBeforeRender = InstancedMesh2.prototype.onBeforeRender;
    const onAfterShadow = InstancedMesh2.prototype.onAfterShadow;
    await withClassicRenderer(() => {
      expect(InstancedMesh2.prototype).toHaveProperty('isInstancedMesh', true);
      expect(InstancedMesh2.prototype.onBeforeRender).toBe(onBeforeRender);
    });
    expect(InstancedMesh2.prototype.onBeforeRender).toBe(onBeforeRender);
    expect(InstancedMesh2.prototype.onAfterShadow).toBe(onAfterShadow);
    expect(Reflect.get(InstancedMesh2.prototype, 'isInstancedMesh')).toBeUndefined();
    const inert = Reflect.get(InstancedMesh2.prototype, 'instanceMatrix') as InstancedBufferAttribute;
    expect(inert.isInstancedBufferAttribute).toBe(true);
    expect(inert.array).toHaveLength(0);
    expect(Reflect.get(InstancedMesh2.prototype, 'instanceColor')).toBeNull();
  });

  it('disposes a drawn mesh after uninstall, through the dispose listener three.js keeps on it', async () => {
    await withClassicRenderer((harness) => {
      const geometry = new PlaneGeometry(0.25, 0.25);
      const material = new MeshBasicMaterial();
      const mesh = instancedMesh(geometry, material, [-0.5, 0.5]);
      try {
        expect(harness.mismatches(harness.render(sceneOf(mesh)), reference(harness, geometry, [[-0.5, 0xffffff], [0.5, 0xffffff]]))).toBe(0);
        uninstallInstancedRenderer();
        expect(() => {
          mesh.dispose();
        }).not.toThrow();
        expect(harness.gl.getError()).toBe(harness.gl.NO_ERROR);
      } finally {
        geometry.dispose();
        material.dispose();
      }
    });
  });

  it('keeps draw indices out of geometry enumeration, copies, utilities and exporters', async () => {
    await withClassicRenderer(async (harness) => {
      const geometry = new PlaneGeometry(0.25, 0.25);
      const undrawn = geometry.clone();
      const material = new MeshBasicMaterial();
      const mesh = instancedMesh(geometry, material, [-0.5, 0.5]);
      const scene = sceneOf(mesh);
      const expected = reference(harness, undrawn, [[-0.5, 0xffffff], [0.5, 0xffffff]]);
      try {
        expect(harness.mismatches(harness.render(scene), expected)).toBe(0);
        const names: string[] = [];
        for (const name in geometry.attributes) names.push(name);
        expect(names).toEqual(Object.keys(undrawn.attributes));
        expect(Object.keys(geometry.attributes)).toEqual(Object.keys(undrawn.attributes));
        expect(geometry.getAttribute(drawIdAttributeName)).toBe((mesh._indexBuffer.adapter as GLDrawIndices).attribute);
        expect(geometry.toNonIndexed().toJSON().data).toEqual(undrawn.toNonIndexed().toJSON().data);
        const merged = mergeGeometries([geometry, undrawn]) as BufferGeometry | null;
        expect(merged?.toJSON().data).toEqual(mergeGeometries([undrawn, undrawn]).toJSON().data);
        const exported = await new GLTFExporter().parseAsync(new Mesh(geometry, material)) as { meshes: Array<{ primitives: Array<{ attributes: object }> }> };
        expect(Object.keys(exported.meshes[0].primitives[0].attributes)).toEqual(['POSITION', 'NORMAL', 'TEXCOORD_0']);
        expect(harness.mismatches(harness.render(scene), expected)).toBe(0);
      } finally {
        disposeMesh(mesh);
        geometry.dispose();
        undrawn.dispose();
        material.dispose();
      }
    });
  });

  it.each(['copy', 'assignment'] as const)('defines the draw indices again on a drawn geometry whose attributes were replaced by %s', async (replacement) => {
    await withClassicRenderer((harness) => {
      const geometry = new PlaneGeometry(0.25, 0.25);
      const larger = new PlaneGeometry(0.375, 0.375);
      const material = new MeshBasicMaterial();
      const mesh = instancedMesh(geometry, material, [-0.5, 0, 0.5]);
      const scene = sceneOf(mesh);
      try {
        harness.render(scene);
        if (replacement === 'copy') geometry.copy(larger);
        else geometry.attributes = { ...larger.attributes };
        expect(geometry.getAttribute(drawIdAttributeName)).toBeUndefined();
        expect(harness.mismatches(harness.render(scene), reference(harness, larger, [[-0.5, 0xffffff], [0, 0xffffff], [0.5, 0xffffff]]))).toBe(0);
        expect(geometry.getAttribute(drawIdAttributeName)).toBe((mesh._indexBuffer.adapter as GLDrawIndices).attribute);
        expect(Object.keys(geometry.attributes)).toEqual(Object.keys(larger.attributes));
        mesh.setVisibilityAt(1, false);
        expect(harness.mismatches(harness.render(scene), reference(harness, larger, [[-0.5, 0xffffff], [0.5, 0xffffff]]))).toBe(0);
      } finally {
        disposeMesh(mesh);
        geometry.dispose();
        larger.dispose();
        material.dispose();
      }
    });
  });

  it('draws meshes sharing a copied geometry after a frame that drew none of their instances', async () => {
    await withClassicRenderer((harness) => {
      const geometry = new PlaneGeometry(0.25, 0.25);
      const larger = new PlaneGeometry(0.375, 0.375);
      const material = new MeshBasicMaterial();
      const first = instancedMesh(geometry, material, [-0.5]);
      const second = instancedMesh(geometry, material, [0.5]);
      const scene = sceneOf(first, second);
      try {
        harness.render(scene);
        geometry.copy(larger);
        first.setVisibilityAt(0, false);
        second.setVisibilityAt(0, false);
        expect(harness.mismatches(harness.render(scene), reference(harness, larger, []))).toBe(0);
        first.setVisibilityAt(0, true);
        second.setVisibilityAt(0, true);
        expect(harness.mismatches(harness.render(scene), reference(harness, larger, [[-0.5, 0xffffff], [0.5, 0xffffff]]))).toBe(0);
        expect(geometry.getAttribute(drawIdAttributeName)).toBe((second._indexBuffer.adapter as GLDrawIndices).attribute);
      } finally {
        disposeMesh(first);
        disposeMesh(second);
        geometry.dispose();
        larger.dispose();
        material.dispose();
      }
    });
  });

  it('defines the draw indices again in the shadow pass, the first draw of a copied geometry', async () => {
    await withClassicRenderer((harness) => {
      const ground = new PlaneGeometry(4, 2);
      const geometry = new PlaneGeometry(0.25, 0.25);
      const larger = new PlaneGeometry(0.375, 0.375);
      const groundMaterial = new MeshLambertMaterial({ color: 0xffffff });
      const casterMaterial = new MeshLambertMaterial({ color: 0x000000, emissive: 0xffffff, shadowSide: DoubleSide });
      const xs = [-0.5, 0.5];
      const createScene = (...casters: Mesh[]): Scene => {
        const light = new DirectionalLight(0xffffff, 2);
        light.position.set(1, 0, 4);
        light.castShadow = true;
        light.shadow.mapSize.set(256, 256);
        const groundMesh = ordinaryMesh(ground, groundMaterial, 0, -1);
        groundMesh.receiveShadow = true;
        for (const caster of casters) caster.castShadow = true;
        return sceneOf(groundMesh, ...casters, light, light.target);
      };
      const mesh = instancedMesh(geometry, casterMaterial, xs);
      const scene = createScene(mesh);
      const expectedScene = createScene(...xs.map((x) => ordinaryMesh(larger, casterMaterial, x)));
      const shadowedPixels = (pixels: Uint8Array): number => Array.from({ length: 64 }, (_, column) => harness.pixel(pixels, column / 32 - 1 + 1 / 64)[0])
        .filter((red) => red < 20).length;
      try {
        harness.render(scene);
        geometry.copy(larger);
        const actual = harness.render(scene);
        expect(harness.mismatches(actual, harness.render(expectedScene))).toBe(0);
        expect(shadowedPixels(actual)).toBeGreaterThan(0);
      } finally {
        disposeMesh(mesh);
        ground.dispose();
        geometry.dispose();
        larger.dispose();
        groundMaterial.dispose();
        casterMaterial.dispose();
      }
    }, true);
  });

  it.each(['deleteAttribute', 'setAttribute'] as const)('defines the draw indices again after %s of their reserved name on a drawn geometry', async (method) => {
    await withClassicRenderer((harness) => {
      const geometry = new PlaneGeometry(0.25, 0.25);
      const material = new MeshBasicMaterial();
      const mesh = instancedMesh(geometry, material, [-0.5, 0.5]);
      const scene = sceneOf(mesh);
      try {
        harness.render(scene);
        if (method === 'deleteAttribute') geometry.deleteAttribute(drawIdAttributeName);
        else geometry.setAttribute(drawIdAttributeName, new BufferAttribute(new Float32Array(4), 1));
        mesh.setVisibilityAt(0, false);
        expect(harness.mismatches(harness.render(scene), reference(harness, geometry, [[0.5, 0xffffff]]))).toBe(0);
        expect(geometry.getAttribute(drawIdAttributeName)).toBe((mesh._indexBuffer.adapter as GLDrawIndices).attribute);
      } finally {
        disposeMesh(mesh);
        geometry.dispose();
        material.dispose();
      }
    });
  });

  it('gives geometry clones no draw indices, so a disposed clone leaves the mesh drawing new selections', async () => {
    await withClassicRenderer((harness) => {
      const geometry = new PlaneGeometry(0.25, 0.25);
      const material = new MeshBasicMaterial();
      const mesh = instancedMesh(geometry, material, [-0.5, 0.5]);
      const scene = sceneOf(mesh);
      try {
        expect(harness.mismatches(harness.render(scene), reference(harness, geometry, [[-0.5, 0xffffff], [0.5, 0xffffff]]))).toBe(0);
        const clone = geometry.clone();
        expect(clone.getAttribute(drawIdAttributeName)).toBeUndefined();
        harness.render(sceneOf(ordinaryMesh(clone, material, 0)));
        clone.dispose();
        mesh.setVisibilityAt(0, false);
        expect(harness.mismatches(harness.render(scene), reference(harness, geometry, [[0.5, 0xffffff]]))).toBe(0);
      } finally {
        disposeMesh(mesh);
        geometry.dispose();
        material.dispose();
      }
    });
  });

  it('keeps the draw indices of a geometry shared with a disposed mesh, which draws again', async () => {
    await withClassicRenderer((harness) => {
      const geometry = new PlaneGeometry(0.25, 0.25);
      const material = new MeshBasicMaterial();
      const disposed = instancedMesh(geometry, material, [-0.5]);
      const kept = instancedMesh(geometry, material, [0.5]);
      try {
        expect(harness.mismatches(harness.render(sceneOf(disposed, kept)), reference(harness, geometry, [[-0.5, 0xffffff], [0.5, 0xffffff]]))).toBe(0);
        disposed.dispose();
        kept.addInstances(1, (instance) => instance.position.set(0, 0, 0));
        expect(harness.mismatches(harness.render(sceneOf(kept)), reference(harness, geometry, [[0, 0xffffff], [0.5, 0xffffff]]))).toBe(0);
        expect(harness.mismatches(harness.render(sceneOf(disposed, kept)), reference(harness, geometry, [[-0.5, 0xffffff], [0, 0xffffff], [0.5, 0xffffff]]))).toBe(0);
      } finally {
        disposeMesh(disposed);
        disposeMesh(kept);
        geometry.dispose();
        material.dispose();
      }
    });
  });

  it('draws a mesh first drawn by a render inside the dispose listener of another mesh, then and in later frames', async () => {
    await withClassicRenderer((harness) => {
      const geometry = new PlaneGeometry(0.25, 0.25);
      const freshGeometry = new PlaneGeometry(0.25, 0.25);
      const material = new MeshBasicMaterial();
      const disposed = instancedMesh(geometry, material, [-0.5]);
      const fresh = instancedMesh(freshGeometry, material, [0.5]);
      const expected = reference(harness, freshGeometry, [[0.5, 0xffffff]]);
      const nested: Uint8Array[] = [];
      try {
        harness.render(sceneOf(disposed));
        disposed.addEventListener('dispose', () => {
          nested.push(harness.render(sceneOf(fresh)));
        });
        disposed.dispose();
        expect(nested).toHaveLength(1);
        expect(harness.mismatches(nested[0], expected)).toBe(0);
        expect(harness.mismatches(harness.render(sceneOf(fresh)), expected)).toBe(0);
      } finally {
        disposeMesh(fresh);
        geometry.dispose();
        freshGeometry.dispose();
        material.dispose();
      }
    });
  });

  it('draws a mesh on a new geometry after one of its dispose listeners threw', async () => {
    await withClassicRenderer((harness) => {
      const geometry = new PlaneGeometry(0.25, 0.25);
      const nextGeometry = new PlaneGeometry(0.25, 0.25);
      const material = new MeshBasicMaterial();
      const mesh = instancedMesh(geometry, material, [-0.5, 0.5]);
      const fail = (): void => {
        throw new Error('listener');
      };
      try {
        harness.render(sceneOf(mesh));
        mesh.addEventListener('dispose', fail);
        expect(() => {
          mesh.dispose();
        }).toThrow('listener');
        mesh.removeEventListener('dispose', fail);
        mesh.geometry = nextGeometry;
        expect(harness.mismatches(harness.render(sceneOf(mesh)), reference(harness, nextGeometry, [[-0.5, 0xffffff], [0.5, 0xffffff]]))).toBe(0);
      } finally {
        disposeMesh(mesh);
        geometry.dispose();
        nextGeometry.dispose();
        material.dispose();
      }
    });
  });

  it('switches program variants of a material shared with an ordinary mesh when the output color space changes', async () => {
    await withClassicRenderer((harness) => {
      const geometry = new PlaneGeometry(0.25, 0.25);
      const shared = new MeshBasicMaterial({ color: 0x808080 });
      const mesh = instancedMesh(geometry, shared, [-0.5]);
      const ordinary = ordinaryMesh(geometry, shared, 0.5);
      ordinary.renderOrder = 1;
      const scene = sceneOf(mesh, ordinary);
      try {
        const linear = harness.render(scene);
        expect(harness.pixel(linear, -0.5)).toEqual(harness.pixel(linear, 0.5));
        for (let i = 0; i < 2; i++) {
          harness.renderer.setRenderTarget(null);
          harness.renderer.render(scene, harness.camera);
          expect(harness.gl.getError()).toBe(harness.gl.NO_ERROR);
          const again = harness.render(scene);
          expect(harness.mismatches(again, linear)).toBe(0);
        }
      } finally {
        disposeMesh(mesh);
        shared.dispose();
        geometry.dispose();
      }
    });
  });
});
