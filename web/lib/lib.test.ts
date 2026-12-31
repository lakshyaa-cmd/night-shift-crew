import assert from "node:assert/strict";
import { test } from "node:test";
import { readBenchmark, score } from "./benchmark.ts";
import { BUGS, catches } from "./bugs.ts";
import { parseEvent, parseResult, readNights, sum } from "./nights.ts";

for (const bug of BUGS) {
  test(`${bug.id}: every test passes on the right code, and exactly one catches the bug`, () => {
    const right = bug.run(false).output;
    assert.ok(bug.tests.every((one) => one.passes(right)));
    assert.equal(bug.tests.filter((one) => catches(bug, one)).length, 1);
  });
}

test("reads results from both versions of the crew", () => {
  const old = parseResult('{"file":"a.ts","coverageBefore":50,"newTestsCoverage":60,"cases":2,"mutantsCaught":3,"mutantsTotal":4,"costUsd":0.1}');
  const now = parseResult('{"file":"a.ts","coverage_before":50,"coverage_new":60,"cases":2,"planted_caught":3,"planted":4,"cost":0.1,"problem":null}');
  assert.deepEqual(old, now);
  const failed = parseResult('{"file":"b.py","coverage_before":0.0,"coverage_new":null,"cases":null,"problem":"gave up"}');
  assert.deepEqual([failed.after, failed.tests, failed.problem], [null, null, "gave up"]);
  assert.equal(sum([old, failed]).tested, 1);
  assert.throws(() => parseResult("{}"), /without a file/);
});

test("reads both timeline formats", () => {
  const old = parseEvent("2026-12-29T21:59:59+05:30 | timeMachine | timeMachine | src/a.ts | - | abc | - | - | handoff item-20: done");
  assert.deepEqual([old?.clock, old?.stage, old?.file, old?.note], ["21:59:59", "time machine", "src/a.ts", "handoff item-20: done"]);
  const now = parseEvent("2026-12-31T00:51:11+05:30 | test | done | micrograd/nn.py | kept 6 tests | 1 repairs");
  assert.equal(now?.note, "kept 6 tests | 1 repairs");
  assert.equal(parseEvent("2026-12-29T19:55:56+05:30 | crew | git | - | - | baf | - | - | prepared x at baf"), null);
  assert.equal(parseEvent("junk"), null);
});

test("every saved night has files, events and a repo", () => {
  const nights = readNights();
  assert.ok(nights.length >= 5);
  for (const night of nights) {
    assert.ok(night.files.length > 0 && night.events.length > 0, night.id);
    assert.match(night.repo, /^[\w.-]+\/[\w.-]+$/);
    for (const file of night.files) assert.ok(file.caught <= file.planted, file.file);
  }
});

test("the Python nights add up on their own, with their ML bugs", () => {
  const python = readNights().filter((night) => night.kind === "Python and ML" && night.date === "2026-12-31");
  const totals = sum(python.flatMap((night) => night.files));
  assert.deepEqual([totals.caught, totals.planted, totals.mlCaught, totals.mlPlanted], [53, 98, 2, 8]);
});

test("a correction in the saved report reaches the page", () => {
  const night = readNights().find((one) => one.id.endsWith("karpathy-micrograd"))!;
  assert.match(night.correction!, /^engine\.py was rescored .* 17 of 20\.$/);
  assert.equal(readNights().find((one) => one.id === "2026-12-29")!.correction, null);
});

test("the benchmark adds up, and files without tests are counted but not scored", () => {
  const done = { repo: "a/b", commit: "c", file: "x.py", planted: 20, before: 3, after: [9, 10], mlPlanted: 8, mlBefore: 1, mlAfter: [4, 4] };
  const failed = { ...done, file: "y.py", planted: 0, before: null, after: [], mlPlanted: 0, mlBefore: null, mlAfter: [] };
  assert.deepEqual(score([done, done, failed]), { files: 3, tested: 2, better: 2, worse: 0, planted: 40, before: 6, after: [18, 20], mlPlanted: 16, mlBefore: 2, mlAfter: [8, 8] });
  for (const file of readBenchmark().files) {
    assert.equal(file.after.length, file.before === null ? 0 : 2);
    assert.ok(file.after.every((caught) => caught <= file.planted));
  }
});
