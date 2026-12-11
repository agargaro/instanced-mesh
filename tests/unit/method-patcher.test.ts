import { afterEach, describe, expect, it, vi } from 'vitest';
import { patchAccessor, patchMethod, patchProperty, restorePatches } from '../../src/install/MethodPatcher.js';
import type { MethodWrapper } from '../../src/install/MethodPatcher.js';

describe('MethodPatcher', () => {
  afterEach(() => {
    restorePatches();
    vi.restoreAllMocks();
  });

  it('installs the factory wrapper directly and preserves receiver, arguments and return identity', () => {
    const result = { value: 7 };
    const originalMethod = vi.fn<(...args: unknown[]) => typeof result>().mockReturnValue(result);
    const target: { method: (...args: unknown[]) => typeof result } = { method: originalMethod };
    const wrapper = function (this: typeof target, ...args: unknown[]): typeof result {
      return originalMethod.apply(this, args);
    };
    const factory = vi.fn<MethodWrapper<typeof target, 'method'>>().mockReturnValue(wrapper);
    patchMethod(target, 'method', factory);
    expect(factory).toHaveBeenCalledExactlyOnceWith(originalMethod);
    expect(target.method).toBe(wrapper);
    expect(target.method(1, 'two')).toBe(result);
    expect(originalMethod.mock.calls).toEqual([[1, 'two']]);
    expect(originalMethod.mock.contexts).toEqual([target]);
  });

  it.each([true, false])('restores own methods with their exact descriptor (enumerable: %s)', (enumerable) => {
    const target = { method: (): number => 1 };
    Object.defineProperty(target, 'method', { enumerable });
    const descriptor = Object.getOwnPropertyDescriptor(target, 'method');
    patchMethod(target, 'method', (original) => () => original() + 1);
    expect(Object.getOwnPropertyDescriptor(target, 'method')).toEqual({ ...descriptor, value: target.method });
    expect(target.method()).toBe(2);
    restorePatches();
    expect(Object.getOwnPropertyDescriptor(target, 'method')).toEqual(descriptor);
  });

  it('installs inherited methods with the attributes of the inherited property', () => {
    class Target {
      public method(): number { return 1; }
    }
    const enumerable = Object.create({ method: (): number => 2 }) as { method: () => number };
    const target = new Target();
    patchMethod(target, 'method', (original) => function (this: Target) {
      return original.call(this) + 1;
    });
    patchMethod(enumerable, 'method', () => () => 3);
    expect(Object.getOwnPropertyDescriptor(target, 'method')).toMatchObject({ writable: true, enumerable: false, configurable: true });
    expect(Object.getOwnPropertyDescriptor(enumerable, 'method')).toMatchObject({ writable: true, enumerable: true, configurable: true });
    const keys: string[] = [];
    for (const key in target) keys.push(key);
    expect(keys).toEqual([]);
  });

  it('restores inherited methods as an own property holding the original', () => {
    class Target {
      public method(): number { return 4; }
    }
    const target = new Target();
    patchMethod(target, 'method', (original) => function (this: Target) {
      return original.call(this) + 1;
    });
    expect(target.method()).toBe(5);
    expect(Target.prototype.method()).toBe(4);
    restorePatches();
    expect(Object.getOwnPropertyDescriptor(target, 'method')).toEqual({
      value: Reflect.get(Target.prototype, 'method'), writable: true, enumerable: false, configurable: true
    });
    expect(target.method()).toBe(4);
  });

  it('chains repeated patches of the same method and restores them in reverse order', () => {
    const target = { method: (): number => 1 };
    const descriptor = Object.getOwnPropertyDescriptor(target, 'method');
    patchMethod(target, 'method', (original) => () => original() + 1);
    const first = target.method;
    patchMethod(target, 'method', (original) => () => original() * 10);
    expect(target.method()).toBe(20);
    expect(first()).toBe(2);
    restorePatches();
    expect(Object.getOwnPropertyDescriptor(target, 'method')).toEqual(descriptor);
  });

  it('tracks different targets and methods independently, including symbol keys', () => {
    const symbol = Symbol('method');
    const first = { method: (): number => 1, [symbol]: (): number => 2 };
    const second = { method: (): number => 3 };
    const factory = (original: () => number) => (): number => original() + 10;
    patchMethod(first, 'method', factory);
    patchMethod(first, symbol, factory);
    patchMethod(second, 'method', factory);
    expect(first.method()).toBe(11);
    expect(first[symbol]()).toBe(12);
    expect(second.method()).toBe(13);
    restorePatches();
    expect(first.method()).toBe(1);
    expect(first[symbol]()).toBe(2);
    expect(second.method()).toBe(3);
  });

  it('allows patching again after restoration', () => {
    const target = { method: (): number => 1 };
    const originalMethod = target.method;
    patchMethod(target, 'method', (original) => () => original() + 1);
    restorePatches();
    restorePatches();
    patchMethod(target, 'method', (original) => () => original() * 3);
    expect(target.method()).toBe(3);
    restorePatches();
    expect(target.method).toBe(originalMethod);
  });

  it('keeps later replacements and leaves captured wrappers active after restoration', () => {
    const target = { method: (): number => 1 };
    patchMethod(target, 'method', (original) => () => original() + 2);
    const captured = target.method;
    const later = (): number => captured() + 10;
    target.method = later;
    restorePatches();
    expect(target.method).toBe(later);
    expect(captured()).toBe(3);
    expect(target.method()).toBe(13);
  });

  it('rejects non-function properties before calling the factory', () => {
    const target = { method: (): number => 1, value: 2 };
    let called = false;
    const factory: MethodWrapper<typeof target, 'value'> = (original) => {
      called = true;
      return original;
    };
    expect(() => {
      patchMethod(target, 'value', factory);
    }).toThrow('Method value is not compatible with patching.');
    expect(called).toBe(false);
    expect(target.value).toBe(2);
  });

  it('does not register a method when wrapper creation or installation fails', () => {
    let rejectInstall = true;
    const source = { method: (): number => 1 };
    const originalMethod = source.method;
    const target = new Proxy(source, {
      defineProperty(object, key, descriptor) {
        if (rejectInstall) throw new Error('installation failure');
        return Reflect.defineProperty(object, key, descriptor);
      }
    });
    expect(() => {
      patchMethod(target, 'method', () => {
        throw new Error('factory failure');
      });
    }).toThrow('factory failure');
    expect(() => {
      patchMethod(target, 'method', (original) => () => original() + 1);
    }).toThrow('installation failure');
    expect(source.method).toBe(originalMethod);
    const locked = Object.freeze({ method: (): number => 1 });
    expect(() => {
      patchMethod(locked, 'method', (original) => () => original() + 1);
    }).toThrow(TypeError);
    expect(locked.method()).toBe(1);
    rejectInstall = false;
    patchMethod(target, 'method', (original) => () => original() + 1);
    expect(source.method()).toBe(2);
    restorePatches();
    expect(source.method).toBe(originalMethod);
  });

  it('restores in reverse order, throws the first failure and retries the remaining patches', () => {
    let rejectRestore = false;
    const source = { first: (): number => 1, second: (): number => 2, third: (): number => 3 };
    const { first, second, third } = source;
    const target = new Proxy(source, {
      defineProperty(object, key, descriptor) {
        if (rejectRestore && key === 'second') throw new Error('restore failure');
        return Reflect.defineProperty(object, key, descriptor);
      }
    });
    patchMethod(target, 'first', (original) => () => original() + 10);
    patchMethod(target, 'second', (original) => () => original() + 20);
    patchMethod(target, 'third', (original) => () => original() + 30);
    rejectRestore = true;
    expect(() => {
      restorePatches();
    }).toThrow('restore failure');
    expect(source.third).toBe(third);
    expect(source.second()).toBe(22);
    expect(source.first()).toBe(11);
    rejectRestore = false;
    restorePatches();
    expect(source.second).toBe(second);
    expect(source.first).toBe(first);
  });

  it('installs property values with the original attributes, or writable non-enumerable ones, and restores the original descriptors', () => {
    const prototype: { flag?: boolean } = {};
    const target = Object.create(prototype) as { own: number };
    Object.defineProperty(target, 'own', { value: 1, writable: false, enumerable: true, configurable: true });
    const ownDescriptor = Object.getOwnPropertyDescriptor(target, 'own');
    patchProperty(target, 'own', 2);
    patchProperty(prototype, 'flag', true);
    expect(Object.getOwnPropertyDescriptor(target, 'own')).toEqual({ ...ownDescriptor, value: 2 });
    expect(Object.getOwnPropertyDescriptor(prototype, 'flag')).toEqual({ value: true, writable: true, enumerable: false, configurable: true });
    expect(Reflect.get(Object.create(prototype) as object, 'flag')).toBe(true);
    restorePatches();
    expect(Object.getOwnPropertyDescriptor(target, 'own')).toEqual(ownDescriptor);
    expect(Object.getOwnPropertyDescriptor(prototype, 'flag')).toEqual({ value: undefined, writable: true, enumerable: false, configurable: true });
  });

  it('installs getters with the original enumerability and restores the original descriptors', () => {
    const prototype: { inherited?: number } = {};
    const target = Object.create(prototype) as { own: number; inherited?: number; scale: number };
    Object.defineProperty(target, 'own', { value: 1, writable: true, enumerable: true, configurable: true });
    target.scale = 10;
    const ownDescriptor = Object.getOwnPropertyDescriptor(target, 'own');
    const own = function (this: typeof target): number {
      return this.scale + 1;
    };
    const inherited = function (this: typeof prototype): number {
      return 2;
    };
    patchAccessor(target, 'own', own);
    patchAccessor(prototype, 'inherited', inherited);
    expect(Object.getOwnPropertyDescriptor(target, 'own')).toEqual({ get: own, set: undefined, enumerable: true, configurable: true });
    expect(Object.getOwnPropertyDescriptor(prototype, 'inherited')).toEqual({ get: inherited, set: undefined, enumerable: false, configurable: true });
    expect(target.own).toBe(11);
    expect(target.inherited).toBe(2);
    restorePatches();
    expect(Object.getOwnPropertyDescriptor(target, 'own')).toEqual(ownDescriptor);
    expect(Object.getOwnPropertyDescriptor(prototype, 'inherited')).toEqual({ value: undefined, writable: true, enumerable: false, configurable: true });
  });

  it('keeps getters replaced after patching', () => {
    const target = { own: 1 };
    patchAccessor(target, 'own', () => 2);
    const replacement = (): number => 3;
    Object.defineProperty(target, 'own', { get: replacement, enumerable: true, configurable: true });
    restorePatches();
    expect(Object.getOwnPropertyDescriptor(target, 'own')?.get).toBe(replacement);
    expect(target.own).toBe(3);
  });

  it('keeps later property replacements and removals', () => {
    const target: Record<string, unknown> = { replaced: 1, removed: 2 };
    patchProperty(target, 'replaced', null);
    patchProperty(target, 'removed', null);
    target['replaced'] = 3;
    Reflect.deleteProperty(target, 'removed');
    restorePatches();
    expect(target['replaced']).toBe(3);
    expect(Object.hasOwn(target, 'removed')).toBe(false);
  });
});
