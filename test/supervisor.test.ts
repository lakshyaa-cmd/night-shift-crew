import { mkdtemp, mkdir, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { logRestart } from "../src/log/supervisor.js";

const dirs: string[] = [];
afterEach(async () => { await Promise.all(dirs.splice(0).map((dir) => rm(dir, { recursive: true, force: true }))); });

describe("logRestart", () => {
  it("writes supervisor events to the persisted run folder", async () => {
    const runsDir = await mkdtemp(join(tmpdir(), "night-shift-supervisor-"));
    dirs.push(runsDir);
    await mkdir(join(runsDir, "state"));
    await writeFile(join(runsDir, "state/start-time"), "2026-12-20T12:00:00.000Z");
    await logRestart(runsDir, 1);
    expect(await readFile(join(runsDir, "2026-12-20/timeline.log"), "utf8")).toContain(" | supervisor | restart | - | - | - | - | - | crew exited 1");
  });

  it("falls back to today's folder when start-time is missing", async () => {
    const runsDir = await mkdtemp(join(tmpdir(), "night-shift-supervisor-"));
    dirs.push(runsDir);
    await logRestart(runsDir, 1, () => new Date("2026-12-20T12:00:00.000Z"));
    expect(await readFile(join(runsDir, "2026-12-20/timeline.log"), "utf8")).toContain(" | supervisor | restart | - | - | - | - | - | crew exited 1");
  });
});
