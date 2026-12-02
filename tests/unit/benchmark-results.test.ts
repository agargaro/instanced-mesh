import { describe, expect, it } from 'vitest';
import { compareCullingResults, compareReports, compareUploadResults, parseCullingResults, parseReport, parseUploadResults, resultsKind } from '../../benchmarks/results.js';
import type { CullingResults, Report, UploadResults } from '../../benchmarks/results.js';

function report(meanMs = 1, rme = 1): Report {
  return {
    schema: 1,
    fingerprint: 'same harness',
    context: {
      node: 'v22', platform: 'test', arch: 'test', cpu: 'test', three: 'test', tinybench: 'test',
      count: 1, time: 0, iterations: 2, warmupTime: 0, warmupIterations: 1
    },
    measurements: [{ name: 'task', meanMs, rme, samples: 2 }]
  };
}

describe('benchmark comparison gate', () => {
  it('requires at least three pairs to confirm a regression', () => {
    const pair: [Report, Report] = [report(), report(2)];
    expect(compareReports([pair])).toEqual([]);
    expect(compareReports([pair, pair, pair])).toEqual(['task']);
  });

  it('does not fail noisy or inconsistent pairs', () => {
    const noisy: [Report, Report] = [report(1, 50), report(2, 50)];
    expect(compareReports([noisy, noisy, noisy])).toEqual([]);
    const regression: [Report, Report] = [report(), report(2)];
    expect(compareReports([regression, regression, [report(), report()]])).toEqual([]);
  });

  it('rejects malformed reports, duplicates, incompatible workloads and missing tasks', () => {
    expect(() => parseReport(null)).toThrow();
    expect(() => parseReport({ ...report(), schema: 2 })).toThrow();
    expect(() => parseReport({ ...report(), measurements: [] })).toThrow();
    expect(() => parseReport({ ...report(), measurements: [{ name: 'task', meanMs: NaN, rme: 0, samples: 2 }] })).toThrow();
    expect(() => parseReport({ ...report(), measurements: [{ name: 'task', meanMs: 1, rme: 0, samples: 1 }] })).toThrow();
    expect(() => parseReport({ ...report(), measurements: [...report().measurements, ...report().measurements] })).toThrow();
    expect(() => compareReports([[report(), { ...report(), context: { ...report().context, count: 2 } }]])).toThrow();
    expect(() => compareReports([[report(), { ...report(), fingerprint: 'changed' }]])).toThrow();
    expect(() => compareReports([[report(), { ...report(), measurements: [{ name: 'other', meanMs: 1, rme: 1, samples: 2 }] }]])).toThrow();
  });
});

function uploadFile(median = 1, min = median, calls = 2) {
  const range = { median, min, max: median * 2 };
  return {
    context: { options: { instances: 100, partialUpdate: true } },
    reports: [{ backend: 'webgpu', gpu: 'test', cases: [{ name: 'case', dirtyInstances: 1, calls, cpuMs: range, frameMs: { median: 1, min: 1, max: 1 } }] }]
  };
}

function uploads(median = 1, min = median, calls = 2): UploadResults {
  return parseUploadResults(uploadFile(median, min, calls));
}

describe('upload benchmark comparison gate', () => {
  it('recognizes upload results and confirms a regression only when every pair is slower beyond the base median', () => {
    expect(resultsKind(uploadFile())).toBe('uploads');
    expect(resultsKind(report())).toBe('report');
    const slower: [UploadResults, UploadResults] = [uploads(), uploads(2, 1.5)];
    expect(compareUploadResults([slower])).toEqual([]);
    expect(compareUploadResults([slower, slower, slower])).toEqual(['webgpu case cpu']);
    const overlapping: [UploadResults, UploadResults] = [uploads(), uploads(2, 0.9)];
    expect(compareUploadResults([slower, slower, overlapping])).toEqual([]);
    expect(compareUploadResults([[uploads(), uploads(1, 1, 5)], [uploads(), uploads()], [uploads(), uploads()]])).toEqual([]);
  });

  it('rejects malformed results and incompatible options, backends or cases', () => {
    expect(() => parseUploadResults({ context: { options: {} }, reports: [] })).toThrow();
    expect(() => uploads(1, 2)).toThrow();
    expect(() => compareUploadResults([[uploads(), { ...uploads(), options: { instances: 1 } }]])).toThrow();
    expect(() => compareUploadResults([[uploads(), { ...uploads(), reports: [{ ...uploads().reports[0], backend: 'webgl' }] }]])).toThrow();
    expect(() => compareUploadResults([[uploads(), { ...uploads(), reports: [{ ...uploads().reports[0], cases: [] }] }]])).toThrow();
    const file = uploadFile();
    expect(() => parseUploadResults({ ...file, reports: [{ ...file.reports[0], cases: [...file.reports[0].cases, ...file.reports[0].cases] }] })).toThrow();
  });
});

const cullingCases = ['centered geometry', 'centered geometry, BVH'];

/** A `culling.ts` results file: `{ context, reports }` like `uploads.ts`, with `{ name, ms, nsPerInstance, selected }` cases. */
function cullingFile(median = 1, min = median, selected = 500, backends = ['webgl']) {
  return {
    context: {
      cpu: 'test', platform: 'test', node: 'v22', browser: 'test', three: 'test', args: [],
      options: { instances: 1000, samples: 3, warmup: 1, cases: [] }, source: '.'
    },
    reports: backends.map((backend) => ({
      userAgent: 'test', backend, gpu: 'test', errors: [],
      cases: cullingCases.map((name, index) => {
        const ms = index === 0 ? { median, min, max: median * 2 } : { median: 1, min: 1, max: 1 };
        return { name, ms, nsPerInstance: ms.median * 1000, selected };
      })
    }))
  };
}

function culling(median = 1, min = median, selected = 500): CullingResults {
  return parseCullingResults(cullingFile(median, min, selected));
}

describe('culling benchmark comparison gate', () => {
  it('tells culling results apart from upload results and rejects other per-backend results', () => {
    expect(resultsKind(cullingFile())).toBe('culling');
    expect(() => parseUploadResults(cullingFile())).toThrow();
    const skeleton = { context: { options: {} }, reports: [{ backend: 'webgl', gpu: 'test', cases: [{ mode: 'static', ms: { median: 1, min: 1, max: 1 } }] }] };
    expect(() => resultsKind(skeleton)).toThrow();
    expect(() => resultsKind({ reports: [] })).toThrow();
    expect(() => resultsKind({ reports: [{ cases: [] }] })).toThrow();
    expect(() => resultsKind(null)).toThrow();
  });

  it('confirms a regression only when every pair is slower beyond the base median', () => {
    const slower: [CullingResults, CullingResults] = [culling(), culling(2, 1.5)];
    expect(compareCullingResults([slower])).toEqual([]);
    expect(compareCullingResults([slower, slower, slower])).toEqual(['webgl centered geometry']);
    const overlapping: [CullingResults, CullingResults] = [culling(), culling(2, 0.9)];
    expect(compareCullingResults([slower, slower, overlapping])).toEqual([]);
    const withinThreshold: [CullingResults, CullingResults] = [culling(), culling(1.1, 1.05)];
    expect(compareCullingResults([withinThreshold, withinThreshold, withinThreshold])).toEqual([]);
    const faster: [CullingResults, CullingResults] = [culling(2), culling()];
    expect(compareCullingResults([faster, faster, faster])).toEqual([]);
  });

  it('reports changed selected counts without failing', () => {
    const changed: [CullingResults, CullingResults] = [culling(), culling(1, 1, 501)];
    expect(compareCullingResults([changed, changed, changed])).toEqual([]);
  });

  it('rejects malformed results and different options, backends or cases in any file', () => {
    const file = cullingFile();
    const [first, second] = file.reports[0].cases;
    expect(() => parseCullingResults({ ...file, reports: [] })).toThrow();
    expect(() => culling(1, 2)).toThrow();
    expect(() => culling(1, 1, -1)).toThrow();
    expect(() => parseCullingResults({ ...file, reports: [{ ...file.reports[0], cases: [{ ...first, nsPerInstance: NaN }] }] })).toThrow();
    expect(() => parseCullingResults({ ...file, reports: [{ ...file.reports[0], cases: [first, first] }] })).toThrow();
    const options = parseCullingResults({ ...file, context: { ...file.context, options: { ...file.context.options, instances: 10 } } });
    expect(() => compareCullingResults([[culling(), options]])).toThrow();
    expect(() => compareCullingResults([[culling(), culling()], [options, options]])).toThrow();
    expect(() => compareCullingResults([[culling(), parseCullingResults(cullingFile(1, 1, 500, ['webgpu']))]])).toThrow();
    expect(() => compareCullingResults([[culling(), parseCullingResults(cullingFile(1, 1, 500, ['webgl', 'webgpu']))]])).toThrow();
    expect(() => compareCullingResults([[culling(), parseCullingResults({ ...file, reports: [{ ...file.reports[0], cases: [second, first] }] })]])).toThrow();
    expect(() => compareCullingResults([[culling(), parseCullingResults({ ...file, reports: [{ ...file.reports[0], cases: [first] }] })]])).toThrow();
  });
});
