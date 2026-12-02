/// <reference types="vite/client" />
import { Mesh, Object3D } from 'three';
import * as library from '@three.ez/instanced-mesh';
import { InstancedEntity, InstancedMesh2 } from '@three.ez/instanced-mesh';

/**
 * The code panel shows the InstancedMesh2 code of the page's own `main.ts`: its imports from the library and every block
 * between `// #region InstancedMesh2` and `// #endregion`. The code shown is the code that runs.
 */
const sources = import.meta.glob<string>('../*/main.ts', { query: '?raw', import: 'default' });

const regionStart = /^\s*\/\/ #region InstancedMesh2\b/;
const regionEnd = /^\s*\/\/ #endregion\b/;
const libraryImport = /^import .* from '@three\.ez\/instanced-mesh';$/;
const storageKey = 'instanced-mesh2-examples:code';

/** The imports from the library, then each region, without the indentation they share. */
export function extractCode(source: string): string[] {
  const blocks: string[] = [];
  const imports: string[] = [];
  let block: string[] | null = null;
  for (const line of source.split(/\r?\n/)) {
    if (block !== null) {
      if (!regionEnd.test(line)) block.push(line);
      else {
        blocks.push(dedent(block));
        block = null;
      }
    } else if (regionStart.test(line)) block = [];
    else if (libraryImport.test(line)) imports.push(line);
  }
  if (imports.length > 0 && blocks.length > 0) blocks.unshift(imports.join('\n'));
  return blocks;
}

function dedent(lines: string[]): string {
  let indent = Infinity;
  for (const line of lines) if (line.trim() !== '') indent = Math.min(indent, line.length - line.trimStart().length);
  const text = lines.map((line) => line.slice(Math.min(indent, line.length))).join('\n');
  return text.replace(/^\n+|\s+$/g, '');
}

const keywords = new Set([
  'as', 'async', 'await', 'break', 'case', 'class', 'const', 'continue', 'default', 'do', 'else', 'export', 'extends', 'false', 'for',
  'from', 'function', 'if', 'import', 'in', 'instanceof', 'interface', 'let', 'new', 'null', 'of', 'return', 'satisfies', 'switch',
  'this', 'throw', 'true', 'type', 'typeof', 'undefined', 'void', 'while'
]);

/** Names of the library: its exports, and members of InstancedMesh2 and InstancedEntity that Object3D and Mesh do not have. */
function libraryNames(): { exports: Set<string>; members: Set<string> } {
  const generic = new Set(['constructor', 'color', 'visible', 'opacity']);
  for (const prototype of [Object3D.prototype, Mesh.prototype]) {
    for (const name of Object.getOwnPropertyNames(prototype)) generic.add(name);
  }
  const members = new Set(['autoFrustumCulling', 'autoUpdateBVH', 'onFrustumEnter', 'instances']);
  for (const prototype of [InstancedMesh2.prototype, InstancedEntity.prototype]) {
    for (const name of Object.getOwnPropertyNames(prototype)) if (!generic.has(name) && !name.startsWith('_')) members.add(name);
  }
  return { exports: new Set(Object.keys(library)), members };
}

const token = /(\/\/[^\n]*|\/\*[\s\S]*?\*\/)|('(?:\\.|[^'\\\n])*'|`(?:\\.|[^`\\])*`)|(\b(?:0x[\da-fA-F_]+|\d[\d_]*(?:\.\d+)?(?:e[+-]?\d+)?)\b)|([A-Za-z_$][\w$]*)/g;

function escape(text: string): string {
  return text.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;');
}

const names = libraryNames();

/** Class of a token: groups 1–4 of `token` are comment, string, number and name. */
function tokenKind(groups: (string | undefined)[], member: boolean): string {
  if (groups[1] !== undefined) return 'comment';
  if (groups[2] !== undefined) return 'string';
  if (groups[3] !== undefined) return 'number';
  const name = groups[4] ?? '';
  if (!member && keywords.has(name)) return 'keyword';
  if (member ? names.members.has(name) : names.exports.has(name)) return 'api';
  return /^[A-Z]/.test(name) ? 'type' : '';
}

/** Highlighted HTML of TypeScript code: names of the library stand out. */
export function highlight(code: string): string {
  let html = '';
  let last = 0;
  for (const match of code.matchAll(token)) {
    const text = match[0];
    html += escape(code.slice(last, match.index));
    last = match.index + text.length;
    const kind = tokenKind(match, code[match.index - 1] === '.');
    html += kind === '' ? escape(text) : `<span class="${kind}">${escape(text)}</span>`;
  }
  return html + escape(code.slice(last));
}

function readOpen(): boolean {
  try {
    return localStorage.getItem(storageKey) === 'open';
  } catch {
    return false;
  }
}

function writeOpen(open: boolean): void {
  try {
    localStorage.setItem(storageKey, open ? 'open' : 'closed');
  } catch {
    // Storage unavailable: the panel forgets its state.
  }
}

const codeIcon = '<svg viewBox="0 0 16 16" width="14" height="14" aria-hidden="true"><path fill="none" stroke="currentColor" stroke-width="1.6" stroke-linecap="round" stroke-linejoin="round" d="M5.5 4 1.5 8l4 4M10.5 4l4 4-4 4"/></svg>';

/**
 * Adds the collapsible code panel in the bottom right corner, under `above` (the controls). Pages without regions, or that
 * are not an example folder, get no panel.
 */
export async function createCodePanel(above: HTMLElement): Promise<void> {
  const folder = /([^/]+)\/(?:index\.html)?$/.exec(location.pathname);
  const load = folder === null ? undefined : sources[`../${folder[1]}/main.ts`];
  if (load === undefined) return;
  const blocks = extractCode(await load());
  if (blocks.length === 0) return;

  const panel = document.createElement('section');
  panel.className = 'code';
  panel.setAttribute('aria-label', 'InstancedMesh2 code');

  const header = document.createElement('header');
  const toggle = document.createElement('button');
  toggle.type = 'button';
  toggle.className = 'code-toggle';
  toggle.innerHTML = `${codeIcon}<span>InstancedMesh2 code</span><span class="chevron" aria-hidden="true"></span>`;
  const copy = document.createElement('button');
  copy.type = 'button';
  copy.className = 'code-copy';
  copy.textContent = 'Copy';
  header.append(toggle, copy);

  const body = document.createElement('pre');
  body.className = 'code-body';
  const code = document.createElement('code');
  code.innerHTML = blocks.map(highlight).join('\n<span class="gap" aria-hidden="true">⋯</span>\n');
  body.appendChild(code);
  panel.append(header, body);
  document.body.appendChild(panel);

  const text = blocks.join('\n\n');
  copy.addEventListener('click', () => {
    void navigator.clipboard.writeText(text).then(() => {
      copy.textContent = 'Copied';
      setTimeout(() => {
        copy.textContent = 'Copy';
      }, 1500);
    });
  });

  // The open panel fills the height left under the controls.
  const layout = (): void => {
    const top = above.getBoundingClientRect().bottom + 12;
    body.style.maxHeight = `${Math.max(window.innerHeight - top - 16 - header.offsetHeight, 80)}px`;
  };
  const setOpen = (open: boolean): void => {
    panel.classList.toggle('open', open);
    toggle.setAttribute('aria-expanded', String(open));
    if (open) layout();
  };
  toggle.addEventListener('click', () => {
    const open = !panel.classList.contains('open');
    writeOpen(open);
    setOpen(open);
  });
  new ResizeObserver(layout).observe(above);
  window.addEventListener('resize', layout);
  setOpen(readOpen());
}
