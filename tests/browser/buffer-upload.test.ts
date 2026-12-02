import { expect, it } from 'vitest';
import { bufferUploadProbe } from './buffer-upload-probe.js';

const cases = [['webgl', true], ['fallback', true], ['webgl', false], ['fallback', false]] as const;

it.each(cases)('uploads texture updates on %s with partialUpdate %s', async (backend, partialUpdate) => {
  expect(await bufferUploadProbe(backend, false, partialUpdate)).toEqual([[255, 0, 0, 255], [0, 255, 0, 255], [0, 0, 255, 255]]);
});

it.each(cases)('uploads lifecycle color updates on %s with partialUpdate %s', async (backend, partialUpdate) => {
  expect(await bufferUploadProbe(backend, true, partialUpdate)).toEqual([[255, 0, 0, 255], [0, 255, 0, 255], [0, 0, 255, 255]]);
});
