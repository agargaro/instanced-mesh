type Method = (...args: never[]) => unknown;

type TargetMethod<T extends object, K extends keyof T> = Extract<T[K], Method>;

export type MethodWrapper<T extends object, K extends keyof T> = (original: TargetMethod<T, K>) => TargetMethod<T, K>;

interface PatchEntry {
  readonly target: Record<PropertyKey, unknown>;
  readonly key: PropertyKey;
  readonly originalDescriptor: PropertyDescriptor;
  readonly value: unknown;
}

const patches: PatchEntry[] = [];
const missingKeyDescriptor: PropertyDescriptor = { value: undefined, writable: true, enumerable: false, configurable: true };

export function patchMethod<T extends object, K extends keyof T>(target: T, key: K, createWrapper: MethodWrapper<T, K>): void {
  install(target, key, createWrapper(getOriginalMethod(target, key)));
}

export function patchProperty<T extends object, K extends keyof T>(target: T, key: K, value: T[K]): void {
  install(target, key, value);
}

/** Keys are redefined, never deleted, to keep object shapes. A failed restoration stays registered for a retry. */
export function restorePatches(): void {
  for (let i = patches.length - 1; i >= 0; i--) {
    const patch = patches[i];

    if (patch.target[patch.key] === patch.value) {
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

function install(target: object, key: PropertyKey, value: unknown): void {
  const originalDescriptor = findInheritedDescriptor(target, key) ?? missingKeyDescriptor;

  Object.defineProperty(target, key, { ...originalDescriptor, value });
  patches.push({ target: target as Record<PropertyKey, unknown>, key, originalDescriptor, value });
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
