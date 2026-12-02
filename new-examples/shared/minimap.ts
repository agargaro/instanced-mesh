import {
  BufferGeometry, CircleGeometry, Color, DoubleSide, Float32BufferAttribute, HalfFloatType, Line, LineBasicMaterial, MathUtils, Mesh,
  MeshBasicMaterial, OrthographicCamera, PlaneGeometry, Scene, Vector3
} from 'three';
import type { Material, Object3D, PerspectiveCamera, RenderTarget } from 'three';
import type { ExampleContext, Rect } from './app.js';

/** Layer of the objects the map draws; the meshes it shows must enable it. */
export const MAP_LAYER = 1;

const backgroundColor = new Color(0x0e1820);
const _corner = new Vector3();
const _clearColor = new Color();

type TargetRenderer = ExampleContext['renderer'] & { setRenderTarget: (target: RenderTarget | null) => void };

/**
 * Top-down map of what a camera draws, around the camera. A static image shows every instance of the meshes; over it, the
 * instances the camera selected in its last render and the outline of its frustum.
 *
 * The selected instances are drawn by rendering the meshes again with their selection frozen (`freeze(true)`, then
 * `freeze(false)`): they reuse the selection of the main render, so the map shows what the library actually drew, not a
 * separate computation.
 *
 * The map is drawn into its own small render target after the main render and shown by a quad in front of the camera in the
 * next main render: no extra pass on the canvas, whose passes are expensive with antialiasing. It lags one frame behind.
 */
export class Minimap {
  public readonly rect: Rect = { x: 0, y: 0, width: 1, height: 1 };
  private readonly _context: ExampleContext;
  private readonly _scene: Scene;
  private readonly _camera: PerspectiveCamera;
  private readonly _freeze: (frozen: boolean) => void;
  private readonly _mapCamera: OrthographicCamera;
  private readonly _background: RenderTarget;
  private readonly _target: RenderTarget;
  private readonly _backScene = new Scene();
  private readonly _frontScene = new Scene();
  private readonly _allMaterial: Material;
  private readonly _drawnMaterial: Material;
  private readonly _fill: Mesh;
  private readonly _outline: Line;
  private readonly _screen: Mesh;
  private readonly _frame: HTMLElement;
  private readonly _hullX = new Float32Array(8);
  private readonly _hullZ = new Float32Array(8);
  private readonly _pointX = new Float32Array(8);
  private readonly _pointZ = new Float32Array(8);
  private _width = 1;
  private _height = 1;
  private _needsBackground = true;

  /** Shows the square of half-size `radius` centered on the camera, which must not move. */
  public constructor(
    context: ExampleContext, scene: Scene, camera: PerspectiveCamera, freeze: (frozen: boolean) => void, radius: number, colors: { all: number; drawn: number }
  ) {
    this._context = context;
    this._scene = scene;
    this._camera = camera;
    this._freeze = freeze;
    this._background = context.createRenderTarget(512, 512, { type: HalfFloatType, samples: 4 });
    this._target = context.createRenderTarget(256, 256, { type: HalfFloatType, samples: 4 });

    const mapCamera = this._mapCamera = new OrthographicCamera(-radius, radius, radius, -radius, 1, 4000);
    mapCamera.position.set(camera.position.x, 2000, camera.position.z);
    mapCamera.up.set(0, 0, -1);
    mapCamera.lookAt(camera.position.x, 0, camera.position.z);
    mapCamera.layers.set(MAP_LAYER);

    const flat = { fog: false, toneMapped: false, depthTest: false, depthWrite: false };
    this._allMaterial = new MeshBasicMaterial({ ...flat, color: colors.all });
    this._drawnMaterial = new MeshBasicMaterial({ ...flat, color: colors.drawn });

    const image = onMap(new Mesh(new PlaneGeometry(2, 2).rotateX(-Math.PI / 2), new MeshBasicMaterial({ ...flat, map: this._background.texture })));
    image.position.set(camera.position.x, 0, camera.position.z);
    image.scale.setScalar(radius);
    image.renderOrder = -1;

    const fillGeometry = new BufferGeometry();
    fillGeometry.setAttribute('position', new Float32BufferAttribute(new Float32Array(18 * 3), 3));
    this._fill = onMap(new Mesh(fillGeometry, new MeshBasicMaterial({ ...flat, color: 0xffffff, transparent: true, opacity: 0.12, side: DoubleSide })));
    const outlineGeometry = new BufferGeometry();
    outlineGeometry.setAttribute('position', new Float32BufferAttribute(new Float32Array(9 * 3), 3));
    this._outline = onMap(new Line(outlineGeometry, new LineBasicMaterial({ ...flat, color: 0xffffff, transparent: true, opacity: 0.85 })));
    const marker = onMap(new Mesh(new CircleGeometry(radius * 0.025, 20).rotateX(-Math.PI / 2), new MeshBasicMaterial({ ...flat, color: 0xffffff })));
    marker.position.set(camera.position.x, 0, camera.position.z);
    // The frustum fill goes under the drawn instances, its outline over them.
    this._backScene.add(image, this._fill);
    this._frontScene.add(this._outline, marker);

    // Quad in front of the camera, drawn last by the main render.
    this._screen = new Mesh(new PlaneGeometry(1, 1), new MeshBasicMaterial({ ...flat, map: this._target.texture }));
    this._screen.frustumCulled = false;
    this._screen.renderOrder = 1e6;
    camera.add(this._screen);
    if (camera.parent === null) scene.add(camera);

    this._frame = document.createElement('div');
    this._frame.className = 'minimap';
    this._frame.innerHTML = '<span>Top view · <b>drawn</b> / culled</span>';
    document.body.appendChild(this._frame);
  }

  /** Shows or hides the map; a hidden map costs nothing. */
  public get visible(): boolean {
    return this._screen.visible;
  }

  public set visible(value: boolean) {
    this._screen.visible = value;
    this._frame.hidden = !value;
  }

  /** Redraws the image of every instance at the next `prepare`, after the instances change. */
  public invalidate(): void {
    this._needsBackground = true;
  }

  /**
   * Places the map in a corner of a `width` × `height` canvas: bottom left above the stats, top left on small screens. The
   * bottom right corner holds the code panel.
   */
  public layout(width: number, height: number): void {
    const compact = width <= 640;
    const size = Math.round(MathUtils.clamp(Math.min(width, height) * (compact ? 0.36 : 0.3), 140, 300));
    const rect = this.rect;
    rect.width = rect.height = size;
    rect.x = 16;
    rect.y = compact ? 16 : height - size - 64;
    this._width = width;
    this._height = height;
    const pixels = Math.round(size * Math.min(window.devicePixelRatio, 2));
    this._target.setSize(pixels, pixels);
    const style = this._frame.style;
    style.left = `${rect.x}px`;
    style.top = `${rect.y}px`;
    style.width = style.height = `${size}px`;
  }

  /** Call before the main render: places the map quad and redraws the image of every instance when needed. */
  public prepare(): void {
    if (!this.visible) return;
    this.placeScreen();
    if (!this._needsBackground) return;
    this._needsBackground = false;
    // A selection with the map camera: it must not run between the main render and `render`.
    this.renderToTarget(this._background, () => {
      this._scene.overrideMaterial = this._allMaterial;
      this._context.renderer.render(this._scene, this._mapCamera);
      this._scene.overrideMaterial = null;
    });
  }

  /** Call after the main render: draws the map that the next main render shows. */
  public render(): void {
    if (!this.visible) return;
    this.updateFrustum();
    const renderer = this._context.renderer;
    const scene = this._scene;
    const camera = this._mapCamera;

    this.renderToTarget(this._target, () => {
      renderer.render(this._backScene, camera);
      renderer.autoClear = false;
      this._freeze(true);
      scene.overrideMaterial = this._drawnMaterial;
      renderer.render(scene, camera);
      scene.overrideMaterial = null;
      this._freeze(false);
      renderer.render(this._frontScene, camera);
      renderer.autoClear = true;
    });
  }

  private renderToTarget(target: RenderTarget, draw: () => void): void {
    const renderer = this._context.renderer as TargetRenderer;
    renderer.getClearColor(_clearColor);
    const clearAlpha = renderer.getClearAlpha();
    renderer.setClearColor(backgroundColor, 1);
    renderer.setRenderTarget(target);
    draw();
    renderer.setRenderTarget(null);
    renderer.setClearColor(_clearColor, clearAlpha);
  }

  /** Sizes the quad so that it covers `rect` on the screen, one unit in front of the camera. */
  private placeScreen(): void {
    const rect = this.rect;
    const unitsPerPixel = (2 * Math.tan(MathUtils.degToRad(this._camera.fov) / 2)) / this._height;
    this._screen.scale.set(rect.width * unitsPerPixel, rect.height * unitsPerPixel, 1);
    this._screen.position.set(
      (rect.x + rect.width / 2 - this._width / 2) * unitsPerPixel,
      (this._height / 2 - rect.y - rect.height / 2) * unitsPerPixel,
      -1
    );
  }

  /** Outline of the camera frustum seen from above: the convex hull of its eight corners. */
  private updateFrustum(): void {
    const camera = this._camera;
    const pointX = this._pointX;
    const pointZ = this._pointZ;
    const tan = Math.tan(MathUtils.degToRad(camera.fov) / 2);
    let n = 0;
    for (const depth of [camera.near, camera.far]) {
      for (const sx of [-1, 1]) {
        for (const sy of [-1, 1]) {
          camera.localToWorld(_corner.set(sx * tan * depth * camera.aspect, sy * tan * depth, -depth));
          pointX[n] = _corner.x;
          pointZ[n++] = _corner.z;
        }
      }
    }

    const hullX = this._hullX;
    const hullZ = this._hullZ;
    const count = convexHull(pointX, pointZ, hullX, hullZ);
    const outline = this._outline.geometry.getAttribute('position');
    const fill = this._fill.geometry.getAttribute('position');
    // A closed line: the first point repeats at the end (node renderers do not support LineLoop).
    for (let i = 0; i <= count; i++) outline.setXYZ(i, hullX[i % count], 0, hullZ[i % count]);
    for (let i = 1; i < count - 1; i++) {
      fill.setXYZ((i - 1) * 3, hullX[0], 0, hullZ[0]);
      fill.setXYZ((i - 1) * 3 + 1, hullX[i], 0, hullZ[i]);
      fill.setXYZ((i - 1) * 3 + 2, hullX[i + 1], 0, hullZ[i + 1]);
    }
    outline.needsUpdate = true;
    fill.needsUpdate = true;
    this._outline.geometry.setDrawRange(0, count + 1);
    this._fill.geometry.setDrawRange(0, Math.max(count - 2, 0) * 3);
  }
}

function onMap<T extends Object3D>(object: T): T {
  object.layers.set(MAP_LAYER);
  object.frustumCulled = false;
  return object;
}

/** Monotone chain: writes the hull of the points in counterclockwise order and returns its size. */
function convexHull(xs: Float32Array, zs: Float32Array, hullX: Float32Array, hullZ: Float32Array): number {
  const order = [0, 1, 2, 3, 4, 5, 6, 7].sort((a, b) => xs[a] - xs[b] || zs[a] - zs[b]);
  const stack: number[] = [];
  const cross = (o: number, a: number, b: number): number => (xs[a] - xs[o]) * (zs[b] - zs[o]) - (zs[a] - zs[o]) * (xs[b] - xs[o]);
  for (const i of order) {
    while (stack.length >= 2 && cross(stack[stack.length - 2], stack[stack.length - 1], i) <= 0) stack.pop();
    stack.push(i);
  }
  const lower = stack.length + 1;
  for (let k = order.length - 2; k >= 0; k--) {
    const i = order[k];
    while (stack.length >= lower && cross(stack[stack.length - 2], stack[stack.length - 1], i) <= 0) stack.pop();
    stack.push(i);
  }
  stack.pop();
  for (let i = 0; i < stack.length; i++) {
    hullX[i] = xs[stack[i]];
    hullZ[i] = zs[stack[i]];
  }
  return stack.length;
}
