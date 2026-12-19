import { mkdtemp, readFile, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { appendTimelineEvent, runDirFor } from "../src/log/timeline.js";

const directories: string[] = [];

async function makeRunsDir(): Promise<string> {
  const directory = await mkdtemp(join(tmpdir(), "night-shift-timeline-"));
  directories.push(directory);
  return directory;
}

afterEach(async () => {
  await Promise.all(directories.splice(0).map((directory) => rm(directory, { recursive: true, force: true })));
});

describe("appendTimelineEvent", () => {
  it("appends the delimited event and JSONL twin under the run date", async () => {
    const runsDir = await makeRunsDir();
    const startDate = new Date(2026, 11, 20, 12, 0, 0);
    const runDir = runDirFor(runsDir, startDate);
    const date = new Date("2026-12-20T12:34:56.789Z");
    await appendTimelineEvent(runDir, {
      agent: "tester",
      step: "write-tests",
      file: "src/example.ts",
      tirionSession: "session-1",
      sha: "abc123",
      sonarAnalysis: "analysis-2",
      durationMs: 42,
      note: "passed",
    }, () => date);

    const dayDir = runDir;
    expect(await readFile(join(dayDir, "timeline.log"), "utf8")).toBe(
      "2026-12-20T12:34:56.789Z | tester | write-tests | src/example.ts | session-1 | abc123 | analysis-2 | 42 | passed\n",
    );
    expect(await readFile(join(dayDir, "timeline.jsonl"), "utf8")).toBe(`${JSON.stringify({
      time: "2026-12-20T12:34:56.789Z",
      agent: "tester",
      step: "write-tests",
      file: "src/example.ts",
      tirionSession: "session-1",
      sha: "abc123",
      sonarAnalysis: "analysis-2",
      durationMs: 42,
      note: "passed",
    })}\n`);
  });

  it("uses dashes for missing values and neutralizes delimiters and newlines", async () => {
    const runsDir = await makeRunsDir();
    const runDir = runDirFor(runsDir, new Date(2026, 11, 21));
    await appendTimelineEvent(runDir, { agent: "fix|er", note: "first\nsecond\rthird" }, () => new Date("2026-12-21T00:00:00Z"));

    const dayDir = runDir;
    const log = await readFile(join(dayDir, "timeline.log"), "utf8");
    expect(log).toBe("2026-12-21T00:00:00.000Z | fix er | - | - | - | - | - | - | first second third\n");
    expect(log.trimEnd().split("\n")).toHaveLength(1);
    const jsonl = await readFile(join(dayDir, "timeline.jsonl"), "utf8");
    expect(jsonl.trimEnd().split("\n")).toHaveLength(1);
    expect(JSON.parse(jsonl)).toMatchObject({ agent: "fix|er", note: "first\nsecond\rthird" });
  });

  it("keeps events after midnight in the run start date's folder", async () => {
    const runsDir = await makeRunsDir();
    const runDir = runDirFor(runsDir, new Date(2026, 11, 20, 23, 30));
    await appendTimelineEvent(runDir, { agent: "before-midnight" }, () => new Date("2026-12-20T23:59:00Z"));
    await appendTimelineEvent(runDir, { agent: "after-midnight" }, () => new Date("2026-12-21T00:01:00Z"));

    const log = await readFile(join(runDir, "timeline.log"), "utf8");
    expect(log).toContain("2026-12-21T00:01:00.000Z | after-midnight");
    expect(log.match(/\n/g)).toHaveLength(2);
    expect(await readFile(join(runDir, "timeline.jsonl"), "utf8")).toContain("2026-12-21T00:01:00.000Z");
    expect(runDir).toBe(join(runsDir, "2026-12-20"));
  });

  it("only appends when writing multiple events", async () => {
    const runsDir = await makeRunsDir();
    const runDir = runDirFor(runsDir, new Date(2026, 11, 22));
    const clock = () => new Date("2026-12-22T01:02:03Z");
    await appendTimelineEvent(runDir, { agent: "one" }, clock);
    await appendTimelineEvent(runDir, { agent: "two" }, clock);

    const dayDir = runDir;
    expect((await readFile(join(dayDir, "timeline.log"), "utf8")).match(/\n/g)).toHaveLength(2);
    expect((await readFile(join(dayDir, "timeline.jsonl"), "utf8")).match(/\n/g)).toHaveLength(2);
  });
});
