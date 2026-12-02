import { Color, DirectionalLight, GridHelper, HemisphereLight, Mesh, PerspectiveCamera, Scene, Vector3 } from 'three';
import type { BufferGeometry, Material, MeshStandardMaterial } from 'three';
import { OrbitControls } from 'three/addons/controls/OrbitControls.js';
import type { Controller, GUI } from 'three/addons/libs/lil-gui.module.min.js';
import { InstancedMesh2 } from '../../src/index.js';
import { runExample } from '../shared/example.js';
import {
  createDefaultLevels, createNextLevel, DEFAULT_BASE, getPixelError, getScreenForPixelError, parseCalibration, simplifyKey, simplifyModel
} from './levels.js';
import type { CalibrationExport, LevelSettings, SimplifiedGeometry, SimplifySettings } from './levels.js';
import { loadFile, loadPreset, PRESETS } from './model.js';
import type { CalibrationModel } from './model.js';

/** Field of view of the baked armies, used for the distances of the export. */
const FOV = 35;
/** Tints of the base level and of the simplified levels with "color levels". */
const LEVEL_COLORS = [0xffffff, 0x7fd4ff, 0xffd166, 0xff7b7b, 0xb18cff, 0x7dffa1, 0xff9fd6, 0xffa64d];
const AUTOMATIC = -1;
const HUD_INTERVAL = 100;

interface LevelInfo {
  triangles: string;
  error: string;
  pixels: string;
}

/** A level of the GUI: its settings, its folder and the geometry built for `key`. */
interface LevelEntry {
  settings: LevelSettings;
  folder: GUI;
  info: LevelInfo;
  key: string;
  result: SimplifiedGeometry | null;
}

/**
 * Calibrates the levels of a model for screen-size LOD: each level is simplified with `@three.ez/simplify-geometry` and drawn by an
 * `InstancedMesh2` with `useDistanceForLOD: false`, so zooming shows the level the library picks. Thresholds come from the current
 * view, from a pixel error at a reference view height, or from the sliders; the result is exported as JSON.
 */
class Calibrator {
  public readonly view = { level: AUTOMATIC, colorLevels: true, wireframe: false, showOriginal: false };
  public readonly calibration = { referenceHeight: 720, pixelError: 1.5 };
  public readonly base: SimplifySettings = { ...DEFAULT_BASE };
  public readonly baseInfo: LevelInfo = { triangles: '', error: '', pixels: '' };
  public readonly entries: LevelEntry[] = [];
  public dirty = true;
  public holdOriginal = false;
  private _mesh: InstancedMesh2 | null = null;
  private readonly _preview = new Mesh();
  private readonly _grid = new GridHelper(1, 20, 0x526879, 0x2a3a46);
  private _baseKey = '';
  private _baseResult: SimplifiedGeometry | null = null;
  private _materials: Material[] = [];
  /** Materials of the previous model, disposed once the mesh no longer uses them. */
  private _oldMaterials: Material[] = [];
  private _modelChanged = true;
  private readonly _trash: BufferGeometry[] = [];
  private _warnings: string[] = [];
  private _building = false;
  private readonly _center = new Vector3();

  public constructor(
    public model: CalibrationModel, private readonly _scene: Scene, private readonly _camera: PerspectiveCamera,
    private readonly _controls: OrbitControls
  ) {
    this._preview.visible = false;
    _scene.add(this._preview, this._grid);
  }

  public get radius(): number {
    return this._baseResult?.geometry.boundingSphere?.radius ?? this.model.geometry.boundingSphere?.radius ?? 1;
  }

  /** Screen size of the model in the current view: `r·P[5]/d`, as the library measures it. */
  public get cameraScreen(): number {
    const distance = this._camera.position.distanceTo(this._center);
    return distance > 0 ? Math.round(this.radius * this._camera.projectionMatrix.elements[5] / distance * 1e4) / 1e4 : Infinity;
  }

  /** Moves the camera along its view direction so the model has screen size `screen`. */
  public set cameraScreen(screen: number) {
    if (!(screen > 0)) return;
    const distance = this.radius * this._camera.projectionMatrix.elements[5] / screen;
    const direction = this._camera.position.clone().sub(this._controls.target).normalize();
    this._camera.position.copy(this._controls.target).addScaledVector(direction, distance);
  }

  public setModel(model: CalibrationModel): void {
    if (this._baseResult !== null) this._trash.push(this._baseResult.geometry);
    this._trash.push(this.model.geometry);
    for (let i = 0, l = this.entries.length; i < l; i++) this.dropResult(this.entries[i]);
    this._oldMaterials = this._materials;
    this._materials = [];
    this._baseResult = null;
    this._baseKey = '';
    this.model = model;
    this._modelChanged = true;
    this.dirty = true;
  }

  public dropResult(entry: LevelEntry): void {
    if (entry.result !== null) this._trash.push(entry.result.geometry);
    entry.result = null;
    entry.key = '';
  }

  public frame(): void {
    this.cameraScreen = 0.5;
  }

  /** Rebuilds what changed, at most one rebuild at a time; called every frame. */
  public update(): void {
    if (!this.dirty || this._building) return;
    this._building = true;
    this.rebuild().catch((error: unknown) => {
      this._warnings = [error instanceof Error ? error.message : String(error)];
    }).finally(() => {
      this._building = false;
    });
  }

  /** The original, a forced level or the level the library picks. */
  public updateVisibility(): void {
    const mesh = this._mesh;
    if (mesh === null) return;
    const preview = this._preview;
    const level = this.view.level;
    const forced = level === 0 ? this._baseResult : level > 0 ? this.entries[level - 1]?.result ?? null : null;
    if (this.view.showOriginal || this.holdOriginal) {
      preview.geometry = this.model.geometry;
      preview.material = this.model.material;
    } else if (forced !== null) {
      preview.geometry = forced.geometry;
      preview.material = this.getMaterial(level);
    }
    preview.visible = this.view.showOriginal || this.holdOriginal || forced !== null;
    mesh.visible = !preview.visible;
  }

  public setLevelColors(): void {
    const base = (this.model.material as Partial<MeshStandardMaterial>).color;
    for (let i = 0, l = this._materials.length; i < l; i++) {
      const color = (this._materials[i] as Partial<MeshStandardMaterial>).color;
      if (color === undefined || base === undefined) continue;
      color.copy(base);
      if (this.view.colorLevels) color.multiply(new Color(LEVEL_COLORS[i % LEVEL_COLORS.length]));
    }
  }

  public setWireframe(): void {
    const materials = [this.model.material, ...this._materials];
    for (let i = 0, l = materials.length; i < l; i++) {
      (materials[i] as Partial<MeshStandardMaterial>).wireframe = this.view.wireframe;
      materials[i].needsUpdate = true;
    }
  }

  /** Name of the level the library drew in the last frame, with its triangles. */
  public getDrawnLevel(): string {
    const mesh = this._mesh;
    if (mesh === null) return 'building…';
    if (!mesh.visible) return this.view.showOriginal || this.holdOriginal ? 'original' : `${getLevelName(this.view.level)} (forced)`;
    const levels = mesh.LODInfo?.render?.levels ?? [];
    for (let i = 0, l = levels.length; i < l; i++) {
      if (levels[i].object.count === 0) continue;
      const geometry = levels[i].object.geometry;
      if (geometry === this._baseResult?.geometry) return `${getLevelName(0)} (${formatCount(this._baseResult.triangles)} triangles)`;
      for (let e = 0, m = this.entries.length; e < m; e++) {
        const result = this.entries[e].result;
        if (result?.geometry === geometry) return `${getLevelName(e + 1)} (${formatCount(result.triangles)} triangles)`;
      }
    }
    return levels.length === 0 && mesh.count > 0 ? getLevelName(0) : 'none';
  }

  public get warnings(): readonly string[] {
    return this._warnings;
  }

  /** Triangles of the base level, once built. */
  public get baseTriangles(): number {
    return this._baseResult?.triangles ?? 0;
  }

  /** Simplifies the base and the levels whose settings changed, then rebuilds the LOD list. */
  private async rebuild(): Promise<void> {
    this.dirty = false;
    const model = this.model;
    const baseKey = simplifyKey(this.base);
    if (this._baseResult === null || this._baseKey !== baseKey) {
      const result = await simplifyModel(model, this.base);
      if (model !== this.model) {
        result.geometry.dispose();
        return;
      }
      if (this._baseResult !== null) this._trash.push(this._baseResult.geometry);
      this._baseResult = result;
      this._baseKey = baseKey;
    }
    for (let i = 0; i < this.entries.length; i++) {
      const entry = this.entries[i];
      const key = simplifyKey(entry.settings);
      if (entry.result !== null && entry.key === key) continue;
      const result = await simplifyModel(model, entry.settings);
      if (model !== this.model || !this.entries.includes(entry)) {
        result.geometry.dispose();
        return;
      }
      this.dropResult(entry);
      entry.result = result;
      entry.key = key;
    }
    this.apply();
  }

  /** Rebuilds the levels of the mesh (created at the first build) and frees the replaced geometries. */
  private apply(): void {
    const base = this._baseResult;
    if (base === null) return;
    const mesh = this._mesh ?? this.createMesh(base.geometry);
    mesh.clearLOD(true);
    if (mesh.geometry !== base.geometry) mesh.geometry = base.geometry;
    mesh.material = this.getMaterial(0);
    this._warnings = [];
    for (let i = 0, l = this.entries.length; i < l; i++) {
      const entry = this.entries[i];
      if (entry.result === null) continue;
      try {
        mesh.addLOD(entry.result.geometry, this.getMaterial(i + 1), entry.settings.screen);
      } catch (error) {
        this._warnings.push(`${getLevelName(i + 1)} skipped: ${error instanceof Error ? error.message : String(error)}`);
      }
      if (i > 0 && entry.settings.screen > this.entries[i - 1].settings.screen) {
        this._warnings.push(`${getLevelName(i + 1)} starts before ${getLevelName(i)}: levels are drawn in screen-size order`);
      }
    }
    if (this._modelChanged) this.placeModel(base.geometry);
    this.updateInfo();
    this.setLevelColors();
    this.setWireframe();
    this.updateVisibility();
    for (let i = 0, l = this._trash.length; i < l; i++) this._trash[i].dispose();
    this._trash.length = 0;
    for (let i = 0, l = this._oldMaterials.length; i < l; i++) this._oldMaterials[i].dispose();
    this._oldMaterials = [];
  }

  private createMesh(geometry: BufferGeometry): InstancedMesh2 {
    const mesh = new InstancedMesh2(geometry, this.getMaterial(0), { capacity: 1, useDistanceForLOD: false });
    mesh.addInstances(1);
    this._scene.add(mesh);
    this._mesh = mesh;
    return mesh;
  }

  /** Aims the camera at the model, at screen size 0.5, with the grid under it. */
  private placeModel(geometry: BufferGeometry): void {
    this._modelChanged = false;
    const sphere = geometry.boundingSphere;
    const box = geometry.boundingBox;
    if (sphere === null || box === null) return;
    this._center.copy(sphere.center);
    this._controls.target.copy(sphere.center);
    this._camera.near = sphere.radius / 100;
    this._camera.far = sphere.radius * 2000;
    this._camera.updateProjectionMatrix();
    this._controls.minDistance = sphere.radius * 0.5;
    this._grid.scale.setScalar(sphere.radius * 8);
    this._grid.position.set(sphere.center.x, box.min.y, sphere.center.z);
    this._camera.position.copy(sphere.center).add(new Vector3(0.6, 0.25, 1));
    this.frame();
  }

  /** The material of level `level`: a clone of the model's, tinted by `setLevelColors`. */
  private getMaterial(level: number): Material {
    while (this._materials.length <= level) this._materials.push(this.model.material.clone());
    return this._materials[level];
  }

  public updateInfo(): void {
    const total = this.model.geometry.getIndex()?.count ?? 0;
    const base = this._baseResult;
    if (base !== null) writeInfo(this.baseInfo, base, total / 3, null, this);
    for (let i = 0, l = this.entries.length; i < l; i++) {
      const entry = this.entries[i];
      if (entry.result !== null) writeInfo(entry.info, entry.result, total / 3, entry.settings.screen, this);
    }
  }
}

runExample(async ({ renderer, canvas, gui }) => {
  const scene = new Scene();
  scene.background = new Color(0x1a2630);
  const camera = new PerspectiveCamera(FOV, 1, 0.01, 1000);
  const light = new DirectionalLight(0xffffff, 2.2);
  light.position.set(0.5, 1, 0.8);
  camera.add(light);
  scene.add(camera, new HemisphereLight(0xdfeeff, 0x3a3020, 1.4));
  const controls = new OrbitControls(camera, canvas);
  controls.enableDamping = true;

  const calibrator = new Calibrator(await loadPreset(renderer, PRESETS[0]), scene, camera, controls);
  const hud = createHud();
  const dialog = createExportDialog();
  const input = createFileInput();
  const levels = createDefaultLevels();
  const state = { preset: PRESETS[0] };

  async function openFile(file: File): Promise<void> {
    if (file.name.toLowerCase().endsWith('.json')) {
      const parsed = parseCalibration(JSON.parse(await file.text()));
      Object.assign(calibrator.base, parsed.base);
      updateBaseDisplay();
      setLevels(parsed.levels);
    } else {
      calibrator.setModel(await loadFile(renderer, file));
      calibrator.updateInfo();
    }
  }

  input.addEventListener('change', () => {
    const file = input.files?.[0];
    if (file !== undefined) openFile(file).catch(showError);
    input.value = '';
  });
  window.addEventListener('dragover', (event) => {
    event.preventDefault();
  });
  window.addEventListener('drop', (event) => {
    event.preventDefault();
    const file = event.dataTransfer?.files[0];
    if (file !== undefined) openFile(file).catch(showError);
  });
  window.addEventListener('keydown', (event) => {
    if (event.code === 'Space' && !(event.target instanceof HTMLInputElement)) calibrator.holdOriginal = true;
  });
  window.addEventListener('keyup', (event) => {
    if (event.code === 'Space') calibrator.holdOriginal = false;
  });

  function showError(error: unknown): void {
    hud.dataset['error'] = error instanceof Error ? error.message : String(error);
  }

  const modelFolder = gui.addFolder('Model');
  modelFolder.add(state, 'preset', PRESETS).name('monster').onChange((name: string) => {
    loadPreset(renderer, name).then((model) => {
      calibrator.setModel(model);
    }).catch(showError);
  });
  addButton(modelFolder, 'load GLB or JSON… (or drop)', input.click.bind(input));

  const viewFolder = gui.addFolder('View');
  viewFolder.add(calibrator.view, 'colorLevels').name('color levels').onChange(calibrator.setLevelColors.bind(calibrator));
  viewFolder.add(calibrator.view, 'wireframe').onChange(calibrator.setWireframe.bind(calibrator));
  viewFolder.add(calibrator.view, 'showOriginal').name('original (hold Space)');
  viewFolder.add(calibrator, 'cameraScreen', 0.005, 1, 0.001).name('camera screen size').listen();
  addButton(viewFolder, 'frame model', calibrator.frame.bind(calibrator));
  let viewController = viewFolder.add(calibrator.view, 'level', getViewOptions(0)).name('draw') as unknown as Controller;

  const calibrationFolder = gui.addFolder('Calibration');
  calibrationFolder.add(calibrator.calibration, 'referenceHeight', 240, 2160, 1).name('reference height (px)').onChange(calibrator.updateInfo.bind(calibrator));
  calibrationFolder.add(calibrator.calibration, 'pixelError', 0.25, 8, 0.05).name('max error (px)').onChange(calibrator.updateInfo.bind(calibrator));
  addButton(calibrationFolder, 'fit every threshold to max error', () => {
    for (let i = 0, l = calibrator.entries.length; i < l; i++) fitToPixelError(calibrator.entries[i]);
  });
  addButton(calibrationFolder, 'export JSON…', () => {
    dialog.show(createExport(calibrator));
  });

  const baseFolder = gui.addFolder('Base (level 0)');
  addSimplifyControls(baseFolder, calibrator.base, () => {
    calibrator.dirty = true;
  });
  addInfoControls(baseFolder, calibrator.baseInfo);
  baseFolder.close();

  function updateBaseDisplay(): void {
    const controllers = baseFolder.controllersRecursive();
    for (let i = 0, l = controllers.length; i < l; i++) controllers[i].updateDisplay();
  }

  addButton(gui, '＋ add LOD', () => {
    const entries = calibrator.entries;
    addLevel(createNextLevel(entries[entries.length - 1]?.settings), true);
  });

  function addLevel(settings: LevelSettings, open: boolean): void {
    const folder = gui.addFolder('');
    const entry: LevelEntry = { settings, folder, info: { triangles: '', error: '', pixels: '' }, key: '', result: null };
    const changed = (): void => {
      calibrator.dirty = true;
    };
    folder.add(settings, 'screen', 0.001, 1, 0.0005).name('below screen size').onChange(changed);
    addSimplifyControls(folder, settings, changed);
    addInfoControls(folder, entry.info);
    addButton(folder, 'use current view as threshold', () => {
      settings.screen = round(calibrator.cameraScreen);
      updateFolderDisplay(folder);
      changed();
    });
    addButton(folder, 'move camera to threshold', () => {
      calibrator.cameraScreen = settings.screen;
    });
    addButton(folder, 'fit threshold to max error', () => {
      fitToPixelError(entry);
    });
    addButton(folder, 'draw only this level', () => {
      calibrator.view.level = calibrator.entries.indexOf(entry) + 1;
      viewController.updateDisplay();
    });
    addButton(folder, 'remove', () => {
      removeLevel(entry);
    });
    if (!open) folder.close();
    calibrator.entries.push(entry);
    calibrator.dirty = true;
    refreshLevels();
  }

  function removeLevel(entry: LevelEntry): void {
    const entries = calibrator.entries;
    entries.splice(entries.indexOf(entry), 1);
    calibrator.dropResult(entry);
    entry.folder.destroy();
    if (calibrator.view.level > entries.length) calibrator.view.level = AUTOMATIC;
    calibrator.dirty = true;
    refreshLevels();
  }

  function setLevels(settings: LevelSettings[]): void {
    while (calibrator.entries.length > 0) removeLevel(calibrator.entries[0]);
    for (let i = 0, l = settings.length; i < l; i++) addLevel(settings[i], false);
  }

  function refreshLevels(): void {
    const entries = calibrator.entries;
    for (let i = 0, l = entries.length; i < l; i++) entries[i].folder.title(getLevelName(i + 1));
    viewController = viewController.options(getViewOptions(entries.length)).name('draw');
  }

  function fitToPixelError(entry: LevelEntry): void {
    const result = entry.result;
    if (result === null) return;
    const { referenceHeight, pixelError } = calibrator.calibration;
    const screen = getScreenForPixelError(result.error, pixelError, calibrator.radius, referenceHeight);
    entry.settings.screen = Number.isFinite(screen) ? round(Math.min(screen, 1)) : 1;
    updateFolderDisplay(entry.folder);
    calibrator.dirty = true;
  }

  setLevels(levels);
  let hudTime = 0;

  return {
    scene,
    camera,
    update: () => {
      controls.update();
      calibrator.update();
      calibrator.updateVisibility();
    },
    afterRender: () => {
      const now = performance.now();
      if (now < hudTime) return;
      hudTime = now + HUD_INTERVAL;
      writeHud(hud, calibrator, canvas.clientHeight);
    }
  };
});

function addButton(folder: GUI, name: string, action: () => void): void {
  folder.add({ action }, 'action').name(name);
}

function updateFolderDisplay(folder: GUI): void {
  const controllers = folder.controllersRecursive();
  for (let i = 0, l = controllers.length; i < l; i++) controllers[i].updateDisplay();
}

function addSimplifyControls(folder: GUI, settings: SimplifySettings, changed: () => void): void {
  folder.add(settings, 'error', 0, 0.25, 0.0001).name('max error').onChange(changed);
  folder.add(settings, 'ratio', 0, 1, 0.01).name('target ratio').onChange(changed);
  folder.add(settings, 'lockBorder').name('lock border').onChange(changed);
  folder.add(settings, 'prune').onChange(changed);
  folder.add(settings, 'sparse').onChange(changed);
  folder.add(settings, 'errorAbsolute').name('absolute error').onChange(changed);
}

function addInfoControls(folder: GUI, info: LevelInfo): void {
  folder.add(info, 'triangles').disable().listen();
  folder.add(info, 'error').name('reached error').disable().listen();
  folder.add(info, 'pixels').name('error at threshold').disable().listen();
}

function writeInfo(info: LevelInfo, result: SimplifiedGeometry, total: number, screen: number | null, calibrator: Calibrator): void {
  const { referenceHeight } = calibrator.calibration;
  info.triangles = `${formatCount(result.triangles)} (${(result.triangles / total * 100).toFixed(1)}%)`;
  info.error = `${(result.error / calibrator.model.extent).toFixed(4)} × size`;
  info.pixels = screen === null ? '—' : `${getPixelError(result.error, screen, calibrator.radius, referenceHeight).toFixed(2)} px at ${String(referenceHeight)}p`;
}

function getViewOptions(levels: number): Record<string, number> {
  const options: Record<string, number> = { 'automatic (screen size)': AUTOMATIC };
  for (let i = 0; i <= levels; i++) options[getLevelName(i)] = i;
  return options;
}

function getLevelName(level: number): string {
  return level === 0 ? 'base' : `LOD ${String(level)}`;
}

function createExport(calibrator: Calibrator): CalibrationExport {
  const { referenceHeight } = calibrator.calibration;
  const radius = calibrator.radius;
  const projection = 1 / Math.tan(FOV * Math.PI / 360);
  return {
    model: calibrator.model.name,
    fov: FOV,
    radius: round(radius),
    referenceHeight,
    base: { ...calibrator.base, triangles: calibrator.baseTriangles },
    levels: calibrator.entries.map((entry) => {
      const error = entry.result?.error ?? 0;
      return {
        ...entry.settings,
        triangles: entry.result?.triangles ?? 0,
        resultError: round(error / calibrator.model.extent),
        pixelError: round(getPixelError(error, entry.settings.screen, radius, referenceHeight)),
        distance: round(radius * projection / entry.settings.screen)
      };
    })
  };
}

function writeHud(hud: HTMLElement, calibrator: Calibrator, height: number): void {
  const screen = calibrator.cameraScreen;
  const { referenceHeight } = calibrator.calibration;
  const lines = [
    `model         ${calibrator.model.name}`,
    `screen size   ${screen.toFixed(4)}`,
    `radius        ${(screen * height / 2).toFixed(0)} px here · ${(screen * referenceHeight / 2).toFixed(0)} px at ${String(referenceHeight)}p`,
    `drawn         ${calibrator.getDrawnLevel()}`
  ];
  const warnings = calibrator.warnings;
  for (let i = 0, l = warnings.length; i < l; i++) lines.push(`⚠ ${warnings[i]}`);
  const error = hud.dataset['error'];
  if (error !== undefined) lines.push(`⚠ ${error}`);
  hud.textContent = lines.join('\n');
}

function createHud(): HTMLElement {
  const hud = document.createElement('pre');
  hud.className = 'hud';
  document.body.appendChild(hud);
  return hud;
}

function createFileInput(): HTMLInputElement {
  const input = document.createElement('input');
  input.type = 'file';
  input.accept = '.glb,.gltf,.json';
  input.hidden = true;
  document.body.appendChild(input);
  return input;
}

/** A dialog with the export as JSON, to copy or download. */
function createExportDialog(): { show: (data: CalibrationExport) => void } {
  const dialog = document.createElement('dialog');
  dialog.className = 'export';
  const text = document.createElement('textarea');
  text.readOnly = true;
  const copy = document.createElement('button');
  copy.textContent = 'Copy';
  const download = document.createElement('button');
  download.textContent = 'Download';
  const close = document.createElement('button');
  close.textContent = 'Close';
  const actions = document.createElement('div');
  actions.append(copy, download, close);
  dialog.append(text, actions);
  document.body.appendChild(dialog);
  let name = 'lods.json';

  copy.addEventListener('click', () => {
    navigator.clipboard.writeText(text.value).then(() => {
      copy.textContent = 'Copied';
    }).catch(() => {
      text.select();
    });
  });
  download.addEventListener('click', () => {
    const link = document.createElement('a');
    link.href = URL.createObjectURL(new Blob([text.value], { type: 'application/json' }));
    link.download = name;
    link.click();
    URL.revokeObjectURL(link.href);
  });
  close.addEventListener('click', () => {
    dialog.close();
  });

  return {
    show: (data) => {
      name = `${data.model.replace(/\.[^.]+$/, '')}-lods.json`;
      text.value = JSON.stringify(data, null, 2);
      copy.textContent = 'Copy';
      dialog.showModal();
    }
  };
}

function formatCount(value: number): string {
  return value.toLocaleString('en-US');
}

function round(value: number): number {
  return Math.round(value * 1e5) / 1e5;
}
