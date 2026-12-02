import { Color, MOUSE, MeshBasicMaterial, Plane, PlaneGeometry, Raycaster, Vector3 } from 'three';
import { InstancedMesh2 } from '@three.ez/instanced-mesh';
import { runExample } from '../shared/app.js';
import { formatInteger } from '../shared/format.js';
import { hint } from '../shared/hints.js';
import { PALETTE, STUDIO } from '../shared/look.js';
import { Pointer } from '../shared/pointer.js';
import { createStage } from '../shared/stage.js';

const sides = { '256 × 256': 256, '512 × 512': 512, '1024 × 1024': 1024 };
const rains = { None: 0, 10: 10, 100: 100, '1,000': 1_000, '10,000': 10_000 };
const base = new Color(0x34495c);
const colors = PALETTE.map((hex) => new Color(hex));
const rainColors = [base, ...colors];

runExample((context) => {
  const { renderer, gui, addMetric } = context;
  const canvas = renderer.domElement;
  const { scene, camera, controls } = createStage(context, { atmosphere: STUDIO, fogNear: 4000, fogFar: 5000, fov: 50, near: 1, camera: [0, 230, 205] });
  // The left button paints: the right one turns the view, the wheel zooms.
  controls.mouseButtons = { LEFT: null, MIDDLE: MOUSE.DOLLY, RIGHT: MOUSE.ROTATE };

  const settings = { partialUpdate: true, rain: 1_000, brush: 4, side: 512 };
  let changed = 0;

  // #region InstancedMesh2
  const geometry = new PlaneGeometry(0.92, 0.92).rotateX(-Math.PI / 2);
  const tiles = new InstancedMesh2(geometry, new MeshBasicMaterial());
  // Every tile is in view: skip the per-instance test.
  tiles.perObjectFrustumCulled = false;
  scene.add(tiles);

  function build(side: number): void {
    tiles.clearInstances();
    tiles.addInstances(side * side, (tile) => {
      const x = (tile.id % side) - side / 2 + 0.5;
      const z = Math.floor(tile.id / side) - side / 2 + 0.5;
      tile.position.set(x, 0, z);
      tile.color = base;
    });
    tiles.computeBoundingSphere();
    setPartialUpdate(settings.partialUpdate);
  }

  /** A setting of each data buffer; the colors exist after the first color. */
  function setPartialUpdate(value: boolean): void {
    if (tiles.colorsBuffer !== null) tiles.colorsBuffer.partialUpdate = value;
  }

  /** The tiles under the brush: a clustered change, uploaded as one range. */
  function paint(centerX: number, centerZ: number, color: Color): void {
    const side = settings.side;
    const brush = settings.brush;
    for (let z = centerZ - brush; z <= centerZ + brush; z++) {
      for (let x = centerX - brush; x <= centerX + brush; x++) {
        if (x < 0 || z < 0 || x >= side || z >= side) continue;
        tiles.setColorAt(z * side + x, color);
        changed++;
      }
    }
  }

  /** Random tiles every frame: a sparse change, scattered on the GPU. */
  function rain(): void {
    const count = tiles.instancesCount;
    for (let i = 0; i < settings.rain; i++) {
      const id = Math.floor(Math.random() * count);
      const color = rainColors[Math.floor(Math.random() * rainColors.length)];
      tiles.setColorAt(id, color);
    }
    changed += settings.rain;
  }
  // #endregion

  build(settings.side);

  // Painting with the left button: the tile under the pointer, on the floor plane.
  const pointer = new Pointer(canvas);
  const raycaster = new Raycaster();
  const floor = new Plane(new Vector3(0, 1, 0), 0);
  const hit = new Vector3();
  let painting = false;
  let strokes = 0;

  function paintAtPointer(): void {
    raycaster.setFromCamera(pointer.position, camera);
    if (raycaster.ray.intersectPlane(floor, hit) === null) return;
    paint(Math.floor(hit.x + settings.side / 2), Math.floor(hit.z + settings.side / 2), colors[strokes % colors.length]);
  }

  canvas.addEventListener('pointerdown', (event) => {
    if (event.button !== 0) return;
    painting = true;
    strokes++;
    paintAtPointer();
  });
  canvas.addEventListener('pointermove', () => {
    if (painting) paintAtPointer();
  });
  window.addEventListener('pointerup', () => {
    painting = false;
  });

  hint(gui.add(settings, 'partialUpdate').name('Partial update'), 'On: only the changed tiles are uploaded, as one range or scattered on the GPU. Off: any change uploads the whole color buffer.').onChange(setPartialUpdate);
  hint(gui.add(settings, 'rain', rains).name('Rain'), 'Random tiles changed every frame: sparse changes.');
  hint(gui.add(settings, 'brush', 0, 20, 1).name('Brush size'), 'Drag with the left button to paint: clustered changes. The right button turns the view.');
  hint(gui.add(settings, 'side', sides).name('Tiles'), 'Size of the floor. The color buffer holds 4 floats per tile.').onChange((side: number) => {
    build(side);
    camera.position.set(0, side * 0.45, side * 0.4);
    controls.target.set(0, 0, 0);
  });

  const showTiles = addMetric('Tiles');
  const showBuffer = addMetric('Color buffer');
  const showChanged = addMetric('Changed per frame');
  const renderTimer = context.addTimer('Render (CPU)');
  let changedTotal = 0;
  let frames = 0;

  return {
    scene,
    camera,
    controls,
    update: rain,
    render: () => {
      renderTimer.begin();
      renderer.render(scene, camera);
      renderTimer.end();
      changedTotal += changed;
      changed = 0;
      frames++;
    },
    refresh: () => {
      const count = tiles.instancesCount;
      showTiles(formatInteger(count));
      showBuffer(`${((count * 16) / 1024 / 1024).toFixed(1)} MB`);
      showChanged(formatInteger(Math.round(changedTotal / Math.max(frames, 1))));
      changedTotal = 0;
      frames = 0;
    }
  };
});
