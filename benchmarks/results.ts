import assert from 'node:assert/strict';

export interface Measurement {
  name: string;
  meanMs: number;
  rme: number;
  samples: number;
}

export interface Report {
  schema: 1;
  fingerprint: string;
  context: {
    node: string;
    platform: string;
    arch: string;
    cpu: string;
    three: string;
    tinybench: string;
    count: number;
    time: number;
    iterations: number;
    warmupTime: number;
    warmupIterations: number;
  };
  measurements: Measurement[];
}

function record(value: unknown): Record<string, unknown> {
  assert(typeof value === 'object' && value !== null && !Array.isArray(value), 'Expected an object');
  return value as Record<string, unknown>;
}

function positive(value: unknown, integer = false): number {
  assert(typeof value === 'number' && Number.isFinite(value) && value > 0, 'Expected a finite positive number');
  if (integer) assert(Number.isInteger(value), 'Expected an integer');
  return value;
}

function nonnegative(value: unknown): number {
  assert(typeof value === 'number' && Number.isFinite(value) && value >= 0, 'Expected a finite nonnegative number');
  return value;
}

function text(value: unknown): string {
  assert(typeof value === 'string' && value.length > 0, 'Expected a nonempty string');
  return value;
}

export function parseReport(value: unknown): Report {
  const input = record(value);
  assert(input['schema'] === 1, 'Unsupported benchmark schema');
  const context = record(input['context']);
  assert(Array.isArray(input['measurements']) && input['measurements'].length > 0, 'No benchmark measurements');
  const names = new Set<string>();
  const measurements = input['measurements'].map((item: unknown): Measurement => {
    const measurement = record(item);
    const name = text(measurement['name']);
    assert(!names.has(name), 'Duplicate benchmark task');
    names.add(name);
    const samples = positive(measurement['samples'], true);
    assert(samples >= 2, 'At least two samples are required');
    return { name, meanMs: positive(measurement['meanMs']), rme: nonnegative(measurement['rme']), samples };
  });
  const iterations = positive(context['iterations'], true);
  assert(iterations >= 2);
  for (const item of measurements) assert(item.samples >= iterations, 'Insufficient samples');
  return {
    schema: 1,
    fingerprint: text(input['fingerprint']),
    context: {
      node: text(context['node']), platform: text(context['platform']), arch: text(context['arch']),
      cpu: text(context['cpu']), three: text(context['three']), tinybench: text(context['tinybench']),
      count: positive(context['count'], true), time: nonnegative(context['time']), iterations,
      warmupTime: nonnegative(context['warmupTime']), warmupIterations: positive(context['warmupIterations'], true)
    },
    measurements
  };
}

export function compareReports(pairs: readonly (readonly [Report, Report])[], threshold = 1.1): string[] {
  assert(pairs.length > 0, 'No benchmark pairs');
  positive(threshold);
  assert(threshold > 1, 'Regression threshold must exceed 1');
  const confirmed = new Map<string, number>();
  let reference: Report | undefined;
  for (const [baseInput, candidateInput] of pairs) {
    const base = parseReport(baseInput);
    const candidate = parseReport(candidateInput);
    reference ??= base;
    assert.equal(base.fingerprint, candidate.fingerprint, 'Benchmark harness differs');
    assert.equal(base.fingerprint, reference.fingerprint, 'Benchmark rounds differ');
    assert.deepEqual(base.context, candidate.context, 'Benchmark contexts differ');
    assert.deepEqual(base.context, reference.context, 'Round contexts differ');
    assert.deepEqual(base.measurements.map((item) => item.name).sort(), candidate.measurements.map((item) => item.name).sort(), 'Task sets differ');
    assert.deepEqual(base.measurements.map((item) => item.name).sort(), reference.measurements.map((item) => item.name).sort(), 'Round task sets differ');
    for (const before of base.measurements) {
      const after = candidate.measurements.find((item) => item.name === before.name);
      assert(after !== undefined);
      const lower = after.meanMs * Math.max(0, 1 - after.rme / 100);
      const upper = before.meanMs * (1 + before.rme / 100);
      if (lower / upper > threshold) confirmed.set(before.name, (confirmed.get(before.name) ?? 0) + 1);
      console.info(`${before.name}: ${(after.meanMs / before.meanMs).toFixed(3)}x latency`);
    }
  }
  return confirmedInEveryPair(confirmed, pairs.length);
}

/** Names counted in every pair; fewer than three pairs are diagnostic and confirm nothing. */
function confirmedInEveryPair(counts: ReadonlyMap<string, number>, pairs: number): string[] {
  if (pairs < 3) {
    console.warn('Fewer than three pairs: diagnostic only, no regression certification');
    return [];
  }
  return [...counts].filter(([, rounds]) => rounds === pairs).map(([name]) => name);
}

/** Median and extremes of the samples of a case, in milliseconds. */
export interface SampleRange {
  median: number;
  min: number;
  max: number;
}

export interface UploadCaseResult {
  name: string;
  calls: number;
  cpuMs: SampleRange;
  frameMs: SampleRange;
}

export interface BackendResults<Case> {
  options: Record<string, unknown>;
  reports: { backend: string; gpu: string; cases: Case[] }[];
}

export type UploadResults = BackendResults<UploadCaseResult>;

export interface CullingCaseResult {
  name: string;
  ms: SampleRange;
  selected: number;
}

export type CullingResults = BackendResults<CullingCaseResult>;

/** Harness family of a results file: tinybench reports, or the per-backend cases of `uploads.ts` or `culling.ts`. */
export type ResultsKind = 'report' | 'uploads' | 'culling';

/**
 * Tells results files apart. `uploads.ts` and `culling.ts` both write `{ context, reports }`, so per-backend results are
 * recognized by the fields of their first case (`cpuMs` or `nsPerInstance`); those of other harnesses are rejected.
 */
export function resultsKind(value: unknown): ResultsKind {
  const input = record(value);
  if (!('reports' in input)) return 'report';
  const reports = input['reports'];
  assert(Array.isArray(reports) && reports.length > 0, 'No per-backend reports');
  const cases = record(reports[0])['cases'];
  assert(Array.isArray(cases) && cases.length > 0, 'No per-backend cases');
  const first = record(cases[0]);
  if ('cpuMs' in first) return 'uploads';
  if ('nsPerInstance' in first) return 'culling';
  assert.fail('Unsupported per-backend results: bench:compare reads uploads.ts and culling.ts results');
}

function range(value: unknown): SampleRange {
  const input = record(value);
  const result = { median: nonnegative(input['median']), min: nonnegative(input['min']), max: nonnegative(input['max']) };
  assert(result.min <= result.median && result.median <= result.max, 'Expected min <= median <= max');
  return result;
}

function parseBackendResults<Case extends { name: string }>(value: unknown, parseCase: (input: Record<string, unknown>) => Case): BackendResults<Case> {
  const input = record(value);
  const context = record(input['context']);
  assert(Array.isArray(input['reports']) && input['reports'].length > 0, 'No per-backend reports');
  const reports = input['reports'].map((item: unknown) => {
    const report = record(item);
    assert(Array.isArray(report['cases']) && report['cases'].length > 0, 'No per-backend cases');
    const cases = report['cases'].map((entry: unknown) => parseCase(record(entry)));
    assert.equal(new Set(cases.map((parsed) => parsed.name)).size, cases.length, 'Duplicate case');
    return { backend: text(report['backend']), gpu: text(report['gpu']), cases };
  });
  return { options: record(context['options']), reports };
}

export function parseUploadResults(value: unknown): UploadResults {
  return parseBackendResults(value, (input): UploadCaseResult => ({
    name: text(input['name']), calls: nonnegative(input['calls']), cpuMs: range(input['cpuMs']), frameMs: range(input['frameMs'])
  }));
}

export function parseCullingResults(value: unknown): CullingResults {
  return parseBackendResults(value, (input): CullingCaseResult => {
    nonnegative(input['nsPerInstance']);
    return { name: text(input['name']), ms: range(input['ms']), selected: nonnegative(input['selected']) };
  });
}

/** Whether a case is slower in one pair: its median exceeds `threshold` times the base median and even its fastest sample is slower than the base median. */
function slowerThanBase(before: SampleRange, after: SampleRange, threshold: number): boolean {
  return after.median / before.median > threshold && after.min > before.median;
}

function increment(counts: Map<string, number>, name: string): void {
  counts.set(name, (counts.get(name) ?? 0) + 1);
}

/**
 * Compares `uploads.ts` results pair by pair. A case is slower in a pair when its median exceeds the base median by `threshold`
 * and even its fastest sample is slower than the base median; a regression is confirmed only when that holds in every pair.
 * Changed upload calls (a different upload plan) are reported, not failed.
 */
export function compareUploadResults(pairs: readonly (readonly [UploadResults, UploadResults])[], threshold = 1.1): string[] {
  assert(pairs.length > 0, 'No benchmark pairs');
  assert(threshold > 1, 'Regression threshold must exceed 1');
  const slower = new Map<string, number>();
  for (const [base, candidate] of pairs) {
    assert.deepEqual(base.options, candidate.options, 'Upload benchmark options differ');
    assert.deepEqual(base.reports.map((report) => report.backend), candidate.reports.map((report) => report.backend), 'Backends differ');
    for (const [index, baseReport] of base.reports.entries()) {
      const candidateReport = candidate.reports[index];
      for (const before of baseReport.cases) {
        const after = candidateReport.cases.find((item) => item.name === before.name);
        assert(after !== undefined, `Missing case: ${baseReport.backend} ${before.name}`);
        const label = `${baseReport.backend} ${before.name}`;
        const plan = after.calls === before.calls ? '' : `, upload calls ${String(before.calls)} -> ${String(after.calls)}`;
        console.info(`${label}: cpu ${(after.cpuMs.median / before.cpuMs.median).toFixed(3)}x, frame ${(after.frameMs.median / before.frameMs.median).toFixed(3)}x${plan}`);
        if (slowerThanBase(before.cpuMs, after.cpuMs, threshold)) increment(slower, `${label} cpu`);
        if (slowerThanBase(before.frameMs, after.frameMs, threshold)) increment(slower, `${label} frame`);
      }
    }
  }
  return confirmedInEveryPair(slower, pairs.length);
}

function caseLabels(results: CullingResults): string[] {
  return results.reports.flatMap((report) => report.cases.map((item) => `${report.backend} ${item.name}`));
}

/**
 * Compares `culling.ts` results pair by pair with the rule of `compareUploadResults` on the selection time: a regression is
 * confirmed only when a case is slower in every pair. All files must measure the same options, backends and cases;
 * changed selected counts are reported, not failed.
 */
export function compareCullingResults(pairs: readonly (readonly [CullingResults, CullingResults])[], threshold = 1.1): string[] {
  assert(pairs.length > 0, 'No benchmark pairs');
  assert(threshold > 1, 'Regression threshold must exceed 1');
  const reference = pairs[0][0];
  const labels = caseLabels(reference);
  const slower = new Map<string, number>();
  for (const [base, candidate] of pairs) {
    for (const results of [base, candidate]) {
      assert.deepEqual(results.options, reference.options, 'Culling benchmark options differ');
      assert.deepEqual(caseLabels(results), labels, 'Culling backends or cases differ');
    }
    for (const [index, baseReport] of base.reports.entries()) {
      const candidateCases = candidate.reports[index].cases;
      for (const [caseIndex, before] of baseReport.cases.entries()) {
        const after = candidateCases[caseIndex];
        const label = `${baseReport.backend} ${before.name}`;
        const selected = after.selected === before.selected ? '' : `, selected ${String(before.selected)} -> ${String(after.selected)}`;
        console.info(`${label}: ${(after.ms.median / before.ms.median).toFixed(3)}x, median ${before.ms.median.toFixed(3)} -> ${after.ms.median.toFixed(3)} ms${selected}`);
        if (slowerThanBase(before.ms, after.ms, threshold)) increment(slower, label);
      }
    }
  }
  return confirmedInEveryPair(slower, pairs.length);
}
