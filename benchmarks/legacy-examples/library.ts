/**
 * Library under test. The new-library server serves this re-export; the legacy server resolves the same import to the legacy
 * `src/index.ts` (and `three` to the legacy repository's copy), so the scenes are written once against both.
 */
export * from '../../src/index.js';
