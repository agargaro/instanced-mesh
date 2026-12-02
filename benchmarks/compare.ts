import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { compareCullingResults, compareReports, compareUploadResults, parseCullingResults, parseReport, parseUploadResults, resultsKind } from './results.js';
import type { ResultsKind } from './results.js';

const files = process.argv.slice(2);
assert(files.length >= 2 && files.length % 2 === 0, 'Usage: npm run bench:compare -- base.json candidate.json [base-1.json candidate-1.json ...]');
const inputs = files.map((file): unknown => JSON.parse(readFileSync(file, 'utf8')));
const kinds = inputs.map(resultsKind);
assert(kinds.every((kind) => kind === kinds[0]), `Results of different harnesses: ${kinds.join(', ')}`);

function pairs<T>(parse: (value: unknown) => T): [T, T][] {
  const result: [T, T][] = [];
  for (let i = 0; i < inputs.length; i += 2) result.push([parse(inputs[i]), parse(inputs[i + 1])]);
  return result;
}

function compare(kind: ResultsKind): string[] {
  switch (kind) {
    case 'report': return compareReports(pairs(parseReport));
    case 'uploads': return compareUploadResults(pairs(parseUploadResults));
    case 'culling': return compareCullingResults(pairs(parseCullingResults));
  }
}

const regressions = compare(kinds[0]);
assert.equal(regressions.length, 0, `Confirmed regressions: ${regressions.join(', ')}`);
