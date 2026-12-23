import { chmod, mkdtemp, mkdir, readFile, rm, writeFile } from "node:fs/promises";
import { spawn } from "node:child_process";
import { once } from "node:events";
import { tmpdir } from "node:os";
import { delimiter, join } from "node:path";
import { fileURLToPath } from "node:url";
import { afterEach, describe, expect, it } from "vitest";
import { logRestart } from "../src/log/supervisor.js";

const dirs: string[] = [];
afterEach(async () => { await Promise.all(dirs.splice(0).map((dir) => rm(dir, { recursive: true, force: true }))); });

describe("night supervisor", () => {
  it("handles signals once and waits for the background crew process", async () => {
    const script = await readFile(new URL("../scripts/night.sh", import.meta.url), "utf8");
    expect(script).toContain(`trap 'trap "" INT TERM; kill 0; exit 130' INT TERM`);
    expect(script).toContain("trap '' HUP");
    expect(script).toContain("node --import tsx src/main.ts &");
    expect(script).toContain('wait "$crew_pid"');
  });
});

async function until(check: () => boolean | Promise<boolean>, what: string): Promise<void> {
  const deadline = Date.now() + 5_000;
  while (!(await check())) {
    if (Date.now() > deadline) throw new Error(`Timed out waiting for ${what}`);
    await new Promise((resolve) => setTimeout(resolve, 20));
  }
}

function alive(pid: number): boolean {
  try { process.kill(pid, 0); return true; } catch { return false; }
}

async function startNight(nodeStub: string) {
  const dir = await mkdtemp(join(tmpdir(), "night-shift-sh-"));
  dirs.push(dir);
  for (const [name, body] of [["node", nodeStub], ["npx", "echo restart > restarted"]] as const) {
    await writeFile(join(dir, name), `#!/bin/sh\n${body}\n`);
    await chmod(join(dir, name), 0o755);
  }
  // Detached: the script's trap signals its whole process group.
  const child = spawn("sh", [fileURLToPath(new URL("../scripts/night.sh", import.meta.url))], {
    cwd: dir, detached: true, stdio: "ignore", env: { ...process.env, PATH: `${dir}${delimiter}${process.env.PATH}` },
  });
  const read = (name: string) => readFile(join(dir, name), "utf8").catch(() => "");
  return { child, read };
}

async function terminate(child: ReturnType<typeof spawn>): Promise<void> {
  const closed = once(child, "close", { signal: AbortSignal.timeout(5_000) });
  child.kill("SIGTERM");
  expect((await closed)[0]).toBe(130);
  await until(() => !alive(-child.pid!), "the process group to end");
}

function cleanup(child: ReturnType<typeof spawn>): void {
  try { process.kill(-child.pid!, "SIGKILL"); } catch { /* already gone */ }
}

describe("night.sh signals", () => {
  it("stops at once on SIGTERM while the crew runs", async () => {
    const { child, read } = await startNight("echo $$ > crew.pid\nexec sleep 30");
    try {
      await until(async () => (await read("crew.pid")).endsWith("\n"), "the stub crew");
      const crewPid = Number(await read("crew.pid"));
      await terminate(child);
      expect(alive(crewPid)).toBe(false);
    } finally { cleanup(child); }
  }, 15_000);

  it("stops at once on SIGTERM during the restart sleep", async () => {
    const { child, read } = await startNight("exit 1");
    try {
      await until(async () => (await read("restarted")) !== "", "the supervisor call");
      await new Promise((resolve) => setTimeout(resolve, 500));
      await terminate(child);
    } finally { cleanup(child); }
  }, 15_000);
});

describe("logRestart", () => {
  it("uses today's folder when the stored start time is invalid", async () => {
    const runsDir = await mkdtemp(join(tmpdir(), "night-shift-supervisor-"));
    dirs.push(runsDir);
    await mkdir(join(runsDir, "state"));
    await writeFile(join(runsDir, "state/start-time"), "not a date");
    await logRestart(runsDir, 1, () => new Date("2026-12-20T12:00:00.000Z"));
    expect(await readFile(join(runsDir, "2026-12-20/timeline.log"), "utf8")).toContain("crew exited 1");
  });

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
