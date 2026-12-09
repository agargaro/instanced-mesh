type Method = (...args: never[]) => unknown;

type TargetMethod<T extends object, K extends keyof T> = Extract<T[K], Method>;

export type MethodWrapper<T extends object, K extends keyof T> = (original: TargetMethod<T, K>) => TargetMethod<T, K>;

interface InstalledValue {
  readonly value?: unknown;
  readonly get?: () => unknown;
}

interface PatchEntry {
  readonly target: object;
  readonly key: PropertyKey;
  readonly originalDescriptor: PropertyDescriptor;
  readonly installed: InstalledValue;
}

const patches: PatchEntry[] = [];
const missingKeyDescriptor: PropertyDescriptor = { value: undefined, writable: true, enumerable: false, configurable: true };

export function patchMethod<T extends object, K extends keyof T>(target: T, key: K, createWrapper: MethodWrapper<T, K>): void {
  const value = createWrapper(getOriginalMethod(target, key));
  const originalDescriptor = getOriginalDescriptor(target, key);

  install(target, key, originalDescriptor, { ...originalDescriptor, value });
}

export function patchProperty<T extends object, K extends keyof T>(target: T, key: K, value: T[K]): void {
  const originalDescriptor = getOriginalDescriptor(target, key);

  install(target, key, originalDescriptor, { ...originalDescriptor, value });
}

/** Installs a getter with the enumerability and configurability of the original property. */
export function patchAccessor<T extends object, K extends keyof T>(target: T, key: K, get: (this: T) => T[K]): void {
  const originalDescriptor = getOriginalDescriptor(target, key);

  install(target, key, originalDescriptor, { get, enumerable: originalDescriptor.enumerable === true, configurable: originalDescriptor.configurable === true });
}

/** Keys are redefined, never deleted, to keep object shapes. A failed restoration stays registered for a retry. */
export function restorePatches(): void {
  for (let i = patches.length - 1; i >= 0; i--) {
    const patch = patches[i];

    if (isInstalled(patch)) {
      Object.defineProperty(patch.target, patch.key, patch.originalDescriptor);
    }

    patches.length = i;
  }
}

function getOriginalMethod<T extends object, K extends keyof T>(target: T, key: K): TargetMethod<T, K> {
  const original = target[key];

  if (typeof original !== 'function') throw new Error(`Method ${String(key)} is not compatible with patching.`);

  return original as TargetMethod<T, K>;
}

function getOriginalDescriptor(target: object, key: PropertyKey): PropertyDescriptor {
  return findInheritedDescriptor(target, key) ?? missingKeyDescriptor;
}

function install(target: object, key: PropertyKey, originalDescriptor: PropertyDescriptor, descriptor: PropertyDescriptor): void {
  Object.defineProperty(target, key, descriptor);
  patches.push({ target, key, originalDescriptor, installed: descriptor });
}

function isInstalled(patch: PatchEntry): boolean {
  const current = Object.getOwnPropertyDescriptor(patch.target, patch.key) as InstalledValue | undefined;

  if (current === undefined) return false;

  const installed = patch.installed;

  return installed.get === undefined ? current.value === installed.value : current.get === installed.get;
}

function findInheritedDescriptor(target: object, key: PropertyKey): PropertyDescriptor | null {
  let object: object | null = target;

  while (object !== null) {
    const descriptor = Object.getOwnPropertyDescriptor(object, key);

    if (descriptor !== undefined) return descriptor;

    object = Object.getPrototypeOf(object) as object | null;
  }

  return null;
}
