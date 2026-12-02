# Code style

How code in `src/` is shaped. Formatting (indent, quotes, semicolons, braces) is enforced by `npm run lint`; this document covers what a formatter cannot.

The performance and V8 rules in [AGENTS.md](../AGENTS.md) always win. Where a rule here would slow a hot path, keep the faster code and declare the exception (see [Hot paths](#hot-paths)).

## Limits

Reported by `npm run lint:style` ([eslint.style.config.js](../eslint.style.config.js)) as warnings.

| Rule | Limit | ESLint rule |
| --- | --- | --- |
| Lines per function (blank lines and comments excluded) | 20 | `max-lines-per-function` |
| Lines per file (blank lines and comments excluded) | 400 | `max-lines` |
| Nesting depth | 3 | `max-depth` |
| Parameters (as SonarQube S107) | 7 | `max-params` |
| Cyclomatic complexity | 10 | `complexity` |
| Line length (comments, strings and member signatures excluded) | 160 | `@stylistic/max-len` |
| Nested ternaries | none | `no-nested-ternary` |
| Blank line after blocks and declaration groups | required | `@stylistic/padding-line-between-statements` |
| Loop bodies in braces, on their own lines | required | `style/loop-braces` (local) |
| `if`/`else` bodies in braces, on their own lines, except a single `return`, `continue`, `break` or `throw` | required | `style/if-braces` (local) |

## Names

A name tells a reader who has not seen the declaration what the value is, without reading the code that produces it.

- Use the domain word, not a generic container word: `patches`, not `entries`, `items`, `data` or `info`.
- A name covers everything it holds or does: `restorePatches` restores properties too, so not `restoreMethods`.
- When the bare noun suggests another type, name the type: `originalDescriptor` (a property descriptor), not `original` (which reads as the original method).
- Say which case a sentinel or fallback is for: `missingKeyDescriptor`, not `absentDescriptor`.
- Name a search by where it looks: `findInheritedDescriptor` walks the prototype chain, `findDescriptor` does not say so.
- Full words over abbreviations, except the established ones (`i`, `l`, `gl`, `TRS`, `LOD`, `BVH`).
- Plain words a reader understands over technical jargon.
- Name intermediate values: store a field read or a sub-expression in a local with a clear name (`const instanceCount = this._count;`) instead of repeating it or inlining it in a longer expression. Locals are also the fast choice in hot paths (see the V8 rules in AGENTS.md).

## Functions

- One task per function, at one level of abstraction. An orchestrating function calls named steps instead of inlining them: `performFrustumCulling` → `frustumCulling` → `BVHCulling` / `linearCulling`.
- Guard clauses first: early `return`, `continue` or `throw` instead of `else` and nested `if`.
- An `if` stays on one line without braces only when its body is a single `return`, `continue`, `break` or `throw`, and the line stays short; a `throw` with a long message gets braces. Every other body uses braces.
- Loops (`for`, `while`, `do`) always use braces, with the body on its own lines, even when it is a single statement.
- Check only what can realistically go wrong: public input and documented error cases. No guards for states the code never produces.
- Errors are full sentences naming the parameter: `throw new RangeError('"capacity" must be a non-negative integer.')`.
- Give a non-trivial condition a name with a local `const` before the `if`.
- Never nest a call or a ternary inside an argument list when it makes the line hard to read: use intermediate locals.
- Getters and setters fit on one or two lines and hide no logic.

## Paragraphs

A function body is a sequence of paragraphs separated by one blank line, in this order:

1. Guards.
2. Local declarations, grouped without blank lines (typically reads of `this` fields).
3. The main logic or loop.
4. Writing the result and returning.

```ts
function selectAvailable(availability: boolean[], end: number, array: Uint32Array): number {
  if (end > array.length) throw new RangeError('"array" must hold every selected ID.');

  let count = 0;

  for (let i = 0; i < end; i++) {
    const isActive = availability[i * 2];
    const isVisible = availability[i * 2 + 1];

    if (isActive && isVisible) array[count++] = i;
  }

  return count;
}
```

Exactly one blank line separates top-level declarations.

## Files

- Keep logic centralized: each computation lives in one place, and related functions sit next to each other in the file. Do not spread one concern across files or repeat it across functions.
- Types and interfaces a module declares come right after its imports.
- Declarations without a body (interface members, `declare module` augmentations, overload signatures) stay on one line whatever their length.
- Feature file order: imports, types, `declare module` augmentation (short JSDoc on public API, one-line `/** @internal */` signatures for the rest), module-level constants, prototype methods (public before internal), module-level helpers.
- Split a file by responsibility when it approaches the line limit.
- Module-level mutable state is only for hot-path scratch values, and must stay correct under re-entrant calls (nested rendering, nested culling).

## Comments

As in AGENTS.md, JSDoc only and as short as possible; contracts, errors and edge cases go in the feature docs.

- Public methods and functions: one sentence on what it does, plus the parameters and the return value only where the name and types do not make them clear. No `@throws`.
- Types and interfaces: JSDoc only when the public API shows them to the user, whether exported or not.
- Private members and non-exported functions: no JSDoc. Other internal code: a short note only for behavior the code does not make obvious.
- `@internal` and `@default` are always kept; `/** @internal */` goes only on declarations reachable from the public declarations.

No `TODO`s in code: open an issue or add the item to [PROPOSALS.md](PROPOSALS.md).

## Hot paths

Per-frame and per-instance code (selection, culling, sorting, LOD, uploads, raycasting loops) may exceed the limits when splitting would cost performance; splitting changes V8 inlining. The benchmark decides, and the exception is explicit and justified on the function:

```ts
// eslint-disable-next-line max-lines-per-function -- hot path: one pass over availability and bounds
```

The directive goes on the line right before the reported one, after the JSDoc. `npm run lint` does not run the limits and ignores unused directives in `src/`; `npm run lint:style` runs every rule and reports a directive that no longer suppresses anything, so remove it when the function fits again.

## Adoption

Existing code does not meet these limits yet. New or changed code must not add `lint:style` warnings. Existing warnings are fixed only in dedicated refactors, measured with `npm run bench` before and after, which must show equal or better performance. When `src/` is clean, the rules move into `eslint.config.js` as errors.
