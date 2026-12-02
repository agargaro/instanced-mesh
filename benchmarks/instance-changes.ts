import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { cpus } from 'node:os';
import { dirname, resolve } from 'node:path';
import { pathToFileURL } from 'node:url';
import { Bench } from 'tinybench';
import { parseReport } from './results.js';

const sourceRoot = process.env['CHANGES_BENCH_SOURCE_ROOT'] ?? '.';
const { InstanceChanges } = await import(pathToFileURL(resolve(sourceRoot, 'src/core/InstanceChanges.ts')).href) as typeof import('../src/core/InstanceChanges.js');
type Changes = InstanceType<typeof InstanceChanges>;

/** Values per instance matrix (three affine rows). */
const itemSize = 12;
const scatterFixedCost = 16384;
const scatterValueCost = 4;
const scatterRecordCost = 24;
const capacities = (process.env['CHANGES_BENCH_CAPACITIES'] ?? '10000,100000,1000000').split(',').map(Number);
const time = Number(process.env['CHANGES_BENCH_TIME'] ?? 300);
const iterations = 32;
const warmupTime = 100;
const warmupIterations = 8;
for (const capacity of capacities) assert(Number.isSafeInteger(capacity) && capacity >= 100, 'Invalid CHANGES_BENCH_CAPACITIES');
assert(Number.isFinite(time) && time > 0, 'Invalid CHANGES_BENCH_TIME');

function version(name: string): string {
  const value: unknown = JSON.parse(readFileSync(resolve('node_modules', name, 'package.json'), 'utf8'));
  assert(typeof value === 'object' && value !== null && 'version' in value && typeof value.version === 'string');
  return value.version;
}

/** Deterministic uniform values in [0, 1). */
function random(seed: number): () => number {
  let state = seed >>> 0;
  return () => {
    state = (state + 0x6d2b79f5) >>> 0;
    let t = state;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

function contiguous(capacity: number, fraction: number): Uint32Array {
  const ids = new Uint32Array(Math.floor(capacity * fraction));
  for (let i = 0; i < ids.length; i++) ids[i] = i;
  return ids;
}

function spread(capacity: number, fraction: number): Uint32Array {
  const ids = new Uint32Array(Math.floor(capacity * fraction));
  for (let i = 0; i < ids.length; i++) ids[i] = Math.floor(i * capacity / ids.length);
  return ids;
}

/** Distinct seeded random IDs, in random order, each repeated `repeats` times in rounds. */
function shuffled(capacity: number, fraction: number, repeats = 1): Uint32Array {
  const next = random(capacity + Math.round(fraction * 1000));
  const all = new Uint32Array(capacity);
  for (let i = 0; i < capacity; i++) all[i] = i;
  const count = Math.floor(capacity * fraction);
  for (let i = 0; i < count; i++) {
    const j = i + Math.floor(next() * (capacity - i));
    const id = all[j];
    all[j] = all[i];
    all[i] = id;
  }
  const ids = new Uint32Array(count * repeats);
  for (let r = 0; r < repeats; r++) ids.set(all.subarray(0, count), r * count);
  return ids;
}

/** Sources before `ScatterCosts` took the three costs as separate parameters, so baselines of that age still compare. */
type LegacyInstanceChanges = new (itemSize: number, recordHeader: number, fixedCost: number, valueCost: number, recordCost: number) => Changes;

function createChanges(capacity: number): Changes {
  const changes = InstanceChanges.length === 3
    ? new InstanceChanges(itemSize, 1, { scatterFixedCost, scatterValueCost, scatterRecordCost })
    : new (InstanceChanges as unknown as LegacyInstanceChanges)(itemSize, 1, scatterFixedCost, scatterValueCost, scatterRecordCost);
  changes.resize(capacity * itemSize);
  changes.clear(true);
  return changes;
}

/** One frame of marks, then the clear that follows its upload. */
function frame(changes: Changes, ids: Uint32Array): void {
  for (let i = 0, l = ids.length; i < l; i++) changes.mark(ids[i]);
  changes.clear(true);
}

/** One frame of `setMatrixAt`-like writes: the 12 values of each instance, then its mark. */
function frameWithValues(changes: Changes, ids: Uint32Array, array: Float32Array): void {
  for (let i = 0, l = ids.length; i < l; i++) {
    const id = ids[i];
    const offset = id * itemSize;
    for (let j = 0; j < itemSize; j++) array[offset + j] = i + j;
    changes.mark(id);
  }
  changes.clear(true);
}

/** Marks `ids` twice (so a clear that leaves flags behind fails) and checks list and range against a `Set` reference. */
function verify(changes: Changes, ids: Uint32Array, capacity: number): void {
  const limit = changes.ids.length;
  const listed: number[] = [];
  const seen = new Set<number>();
  let min = capacity;
  let max = -1;
  for (const id of ids) {
    min = Math.min(min, id);
    max = Math.max(max, id);
    if (listed.length < limit && !seen.has(id)) listed.push(id);
    seen.add(id);
  }
  frame(changes, ids);
  for (const id of ids) changes.mark(id);
  assert.equal(changes.count, listed.length);
  assert.deepEqual(Array.from(changes.ids.subarray(0, changes.count)), listed);
  assert.equal(changes.listsAll(), listed.length < limit);
  assert.deepEqual([changes.rangeStart, changes.rangeEnd], [min, max]);
  changes.clear(true);
  assert.equal(changes.count, 0);
  assert.equal(changes.rangeStart > changes.rangeEnd, true);
}

const patterns: readonly (readonly [string, (capacity: number) => Uint32Array])[] = [
  ['contiguous 1%', (capacity) => contiguous(capacity, 0.01)],
  ['contiguous 30%', (capacity) => contiguous(capacity, 0.3)],
  ['spread 1%', (capacity) => spread(capacity, 0.01)],
  ['random 1%', (capacity) => shuffled(capacity, 0.01)],
  ['random 10%', (capacity) => shuffled(capacity, 0.1)],
  ['random 30%', (capacity) => shuffled(capacity, 0.3)],
  ['random 1% marked 4 times', (capacity) => shuffled(capacity, 0.01, 4)],
  ['random 60% (past the list limit)', (capacity) => shuffled(capacity, 0.6)]
];

const bench = new Bench({ time, iterations, warmupTime, warmupIterations, retainSamples: false });
for (const capacity of capacities) {
  const changes = createChanges(capacity);
  for (const [name, create] of patterns) {
    const ids = create(capacity);
    verify(changes, ids, capacity);
    bench.add(`mark and clear, ${name} (${String(capacity)} instances)`, () => {
      frame(changes, ids);
    });
  }
  const ids = shuffled(capacity, 0.01);
  const array = new Float32Array(capacity * itemSize);
  bench.add(`write values, mark and clear, random 1% (${String(capacity)} instances)`, () => {
    frameWithValues(changes, ids, array);
  });
  const resized = createChanges(capacity);
  bench.add(`resize and clear (${String(capacity)} instances)`, () => {
    resized.resize(capacity * itemSize);
    resized.clear(true);
  });
}

await bench.run();
const measurements = bench.tasks.map((task) => {
  const result = task.result;
  if (result.state === 'errored') throw result.error;
  assert(result.state === 'completed', `Incomplete benchmark: ${task.name}`);
  return { name: task.name, meanMs: result.latency.mean, rme: result.latency.rme, samples: result.latency.samplesCount };
});
const report = parseReport({
  schema: 1,
  fingerprint: createHash('sha256').update(readFileSync('benchmarks/instance-changes.ts')).digest('hex'),
  context: {
    node: process.version, platform: process.platform, arch: process.arch,
    cpu: cpus()[0]?.model ?? 'unknown', three: version('three'), tinybench: version('tinybench'),
    count: capacities.length, time, iterations, warmupTime, warmupIterations
  },
  measurements
});
const output = resolve(process.env['CHANGES_BENCH_OUTPUT'] ?? 'benchmarks/results/instance-changes.json');
mkdirSync(dirname(output), { recursive: true });
writeFileSync(output, `${JSON.stringify(report, null, 2)}\n`);
for (const item of measurements) console.info(`${item.name}: ${item.meanMs.toFixed(4)} ms, RME ${item.rme.toFixed(2)}%`);
console.info(`source: ${sourceRoot}; results: ${output}`);
