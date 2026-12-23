import { execFile as execFileCallback } from "node:child_process";
import { mkdir, mkdtemp, readdir, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { promisify } from "node:util";
import type { DurableRunRecord } from "@future-agi/omega-core";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { childEnv } from "../src/crew/child-env.js";
import { defaultGitDependencies } from "../src/crew/git.js";
import { resultRefs } from "../src/crew/stages.js";
import { publishRunLog } from "../src/log/publish.js";
import { redact, redactConsoleError } from "../src/log/redact.js";
import { appendTimelineEvent, runDirFor } from "../src/log/timeline.js";

const execFile = promisify(execFileCallback);
const directories: string[] = [];

async function makeRunsDir(): Promise<string> {
  const directory = await mkdtemp(join(tmpdir(), "night-shift-timeline-"));
  directories.push(directory);
  return directory;
}

// A fixed zone, so the expected local times hold on every machine.
beforeEach(() => { vi.stubEnv("TZ", "Asia/Kolkata"); });

afterEach(async () => {
  vi.unstubAllEnvs();
  await Promise.all(directories.splice(0).map((directory) => rm(directory, { recursive: true, force: true })));
});

describe("appendTimelineEvent", () => {
  it("appends the delimited event, in local time with its offset, to timeline.log only", async () => {
    const runsDir = await makeRunsDir();
    const runDir = runDirFor(runsDir, new Date(2026, 11, 20, 12, 0, 0));
    await appendTimelineEvent(runDir, {
      agent: "tester",
      step: "write-tests",
      file: "src/example.ts",
      tirionSession: "session-1",
      sha: "abc123",
      sonarAnalysis: "analysis-2",
      durationMs: 42,
      note: "passed",
    }, () => new Date("2026-12-20T12:34:56.789Z"));

    expect(await readFile(join(runDir, "timeline.log"), "utf8")).toBe(
      "2026-12-20T18:04:56+05:30 | tester | write-tests | src/example.ts | session-1 | abc123 | analysis-2 | 42 | passed\n",
    );
    expect(await readdir(runDir)).toEqual(["timeline.log"]);
  });

  it("writes a negative offset west of UTC", async () => {
    vi.stubEnv("TZ", "America/St_Johns");
    const runDir = runDirFor(await makeRunsDir(), new Date(2026, 11, 20));
    await appendTimelineEvent(runDir, {}, () => new Date("2026-12-20T12:00:00Z"));
    expect(await readFile(join(runDir, "timeline.log"), "utf8")).toMatch(/^2026-12-20T08:30:00-03:30 \| /);
  });

  it("uses dashes for missing values and neutralizes delimiters and newlines", async () => {
    const runsDir = await makeRunsDir();
    const runDir = runDirFor(runsDir, new Date(2026, 11, 21));
    await appendTimelineEvent(runDir, { agent: "fix|er", note: "first\nsecond\rthird" }, () => new Date("2026-12-21T00:00:00Z"));

    const log = await readFile(join(runDir, "timeline.log"), "utf8");
    expect(log).toBe("2026-12-21T05:30:00+05:30 | fix er | - | - | - | - | - | - | first second third\n");
    expect(log.trimEnd().split("\n")).toHaveLength(1);
  });

  it("keeps events after midnight in the run start date's folder", async () => {
    const runsDir = await makeRunsDir();
    const runDir = runDirFor(runsDir, new Date(2026, 11, 20, 23, 30));
    await appendTimelineEvent(runDir, { agent: "before-midnight" }, () => new Date("2026-12-20T18:29:00Z"));
    await appendTimelineEvent(runDir, { agent: "after-midnight" }, () => new Date("2026-12-20T18:31:00Z"));

    const log = await readFile(join(runDir, "timeline.log"), "utf8");
    expect(log).toContain("2026-12-20T23:59:00+05:30 | before-midnight");
    expect(log).toContain("2026-12-21T00:01:00+05:30 | after-midnight");
    expect(log.match(/\n/g)).toHaveLength(2);
    expect(runDir).toBe(join(runsDir, "2026-12-20"));
  });

  it("only appends when writing multiple events", async () => {
    const runDir = runDirFor(await makeRunsDir(), new Date(2026, 11, 22));
    const clock = () => new Date("2026-12-22T01:02:03Z");
    await appendTimelineEvent(runDir, { agent: "one" }, clock);
    await appendTimelineEvent(runDir, { agent: "two" }, clock);
    expect((await readFile(join(runDir, "timeline.log"), "utf8")).match(/\n/g)).toHaveLength(2);
  });

  it("redacts secrets in every column", async () => {
    vi.stubEnv("DISCORD_WEBHOOK", "https://example.invalid/hook|abc");
    const runDir = runDirFor(await makeRunsDir(), new Date(2026, 11, 22));
    await appendTimelineEvent(runDir, { file: "https://example.invalid/hook|abc", note: "failed: https://example.invalid/hook|abc" });
    const log = await readFile(join(runDir, "timeline.log"), "utf8");
    expect(log).toContain("| [redacted] |");
    expect(log).toContain("failed: [redacted]");
    expect(log).not.toContain("example.invalid");
  });
});

describe("redact", () => {
  it("masks secret env values of 8+ characters and leaves the rest", () => {
    vi.stubEnv("MY_API_KEY", "value-one-123");
    vi.stubEnv("MY_TOKEN", "value-one-123-longer");
    vi.stubEnv("MY_SECRET", "sec-ret-9");
    vi.stubEnv("DB_PASSWORD", "hunter2hunter2");
    vi.stubEnv("SHORT_KEY", "abc1234");
    vi.stubEnv("PLAIN_NAME", "not-a-secret-value");
    expect(redact("value-one-123-longer value-one-123 sec-ret-9 hunter2hunter2 abc1234 not-a-secret-value"))
      .toBe("[redacted] [redacted] [redacted] [redacted] abc1234 not-a-secret-value");
  });

  it("masks token-like strings no env var holds", () => {
    for (const prefix of ["ghp_", "gho_", "github_pat_", "sqp_", "squ_", "AIza"]) {
      expect(redact(`token ${prefix}${"a1B2".repeat(9)} end`)).toBe("token [redacted] end");
    }
    expect(redact("the ghp_ prefix")).toBe("the ghp_ prefix");
  });

  it("masks URL userinfo, bearer values, webhook paths and Sonar tokens of any length", () => {
    expect(redact("push https://user:pass@github.com/a/b failed")).toBe("push https://[redacted]@github.com/a/b failed");
    expect(redact("Authorization: Bearer a.b+c/d= end")).toBe("Authorization: Bearer [redacted] end");
    expect(redact("post https://discord.com/api/webhooks/123/ab-c end")).toBe("post https://discord.com/api/webhooks/[redacted] end");
    expect(redact("squ_a sqp_1")).toBe("[redacted] [redacted]");
  });

  it("wraps console.error, including error objects", () => {
    vi.stubEnv("SONAR_TOKEN", "sonar-value-12345");
    const written: string[] = [];
    const original = console.error;
    console.error = (...args: unknown[]) => { written.push(args.join(" ")); };
    try {
      redactConsoleError();
      console.error("failed with", new Error("sonar-value-12345"));
    } finally { console.error = original; }
    expect(written.join("")).toContain("failed with Error: [redacted]");
    expect(written.join("")).not.toContain("sonar-value-12345");
  });
});

describe("childEnv", () => {
  const source = { PATH: "/bin", GEMINI_API_KEY: "g", SONAR_TOKEN: "s", TIRION_VORTEX_TOKEN: "v", TIRION_HOME: "/t" };

  it("drops provider, Sonar and Tirion variables", () => {
    for (const command of ["git", "npx", "gh"]) expect({ ...childEnv(command, source) }).toEqual({ PATH: "/bin" });
  });

  it("keeps TIRION_* for tirion only", () => {
    expect({ ...childEnv("/usr/local/bin/tirion", source) }).toEqual({ PATH: "/bin", TIRION_VORTEX_TOKEN: "v", TIRION_HOME: "/t" });
  });

  it("gives GitHub tokens only to gh and git push, and webhooks to no child", () => {
    const tokens = { PATH: "/bin", GH_TOKEN: "a", GITHUB_TOKEN: "b", DISCORD_WEBHOOK_URL: "c" };
    const kept = { PATH: "/bin", GH_TOKEN: "a", GITHUB_TOKEN: "b" };
    expect({ ...childEnv("gh", tokens, ["pr", "list"]) }).toEqual(kept);
    expect({ ...childEnv("git", tokens, ["push", "origin", "main"]) }).toEqual(kept);
    for (const [command, args] of [["git", ["fetch"]], ["npx", ["push"]], ["tirion", []]] as const) {
      expect({ ...childEnv(command, tokens, args) }).toEqual({ PATH: "/bin" });
    }
  });

  it("is what the crew's child processes get", async () => {
    vi.stubEnv("SONAR_TOKEN", "sonar-value-12345");
    expect(await defaultGitDependencies.exec("env", [], tmpdir())).not.toContain("SONAR_TOKEN");
  });
});

describe("resultRefs", () => {
  it("takes the timeline columns a stage result knows", () => {
    const record = (content: string) => ({ output: { toolResults: [{ ok: true, content }] } }) as unknown as DurableRunRecord;
    expect(resultRefs(record(JSON.stringify({ tirionSession: "s-1", sha: "abc", sonarAnalysis: "a-1" })))).toEqual({ tirionSession: "s-1", sha: "abc", sonarAnalysis: "a-1" });
    expect(resultRefs(record("not json"))).toEqual({ tirionSession: undefined, sha: undefined, sonarAnalysis: undefined });
  });
});

describe("publishRunLog", () => {
  async function crewRepo(branch: string) {
    const root = await makeRunsDir();
    const git = async (...args: string[]) => (await execFile("git", ["-C", root, ...args])).stdout.trim();
    await git("init", "-b", branch);
    await git("config", "user.name", "Test");
    await git("config", "user.email", "test@example.invalid");
    await git("config", "commit.gpgsign", "false");
    await git("commit", "--allow-empty", "-m", "initial");
    const runDir = join(root, "runs", "2026-12-21");
    await appendTimelineEvent(runDir, { agent: "crew" });
    await mkdir(join(root, "runs", "state"));
    await writeFile(join(root, "runs", "state", "runs.json"), "{}");
    await writeFile(join(root, "other.txt"), "staged by someone else");
    await git("add", "other.txt");
    return { runDir, git };
  }
  const now = () => new Date("2026-12-21T17:35:12Z");

  it("commits only the run folder, and logs a failed push without throwing", async () => {
    const { runDir, git } = await crewRepo("main"); // no origin, so the push fails
    await publishRunLog(runDir, now, defaultGitDependencies.exec);
    expect(await git("log", "-1", "--format=%s")).toBe("run log 2026-12-21T23:05:12+05:30 [skip ci]");
    expect(await git("show", "--name-only", "--format=", "HEAD")).toBe("runs/2026-12-21/timeline.log");
    expect(await readFile(join(runDir, "timeline.log"), "utf8")).toContain("| crew | run-log | - | - | - | - | - | run log not published: ");
  });

  it("does not push from another branch", async () => {
    const { runDir, git } = await crewRepo("work");
    await publishRunLog(runDir, now, defaultGitDependencies.exec);
    expect(await git("log", "-1", "--format=%s")).toContain("run log ");
    expect(await readFile(join(runDir, "timeline.log"), "utf8")).not.toContain("not published");
    expect(await readFile(join(runDir, "timeline.log"), "utf8")).toContain("run log committed on work, not pushed");
  });

  it("pushes run logs, but not while a code commit is unpushed", async () => {
    const { runDir, git } = await crewRepo("main");
    const origin = await makeRunsDir();
    await execFile("git", ["init", "--bare", "-b", "main", origin]);
    await git("remote", "add", "origin", origin);
    await git("push", "origin", "main");
    await publishRunLog(runDir, now, defaultGitDependencies.exec);
    const pushed = await git("rev-parse", "HEAD");
    expect(await git("rev-parse", "origin/main")).toBe(pushed);
    await git("commit", "-m", "code"); // other.txt is already staged
    await appendTimelineEvent(runDir, { agent: "crew" });
    await publishRunLog(runDir, now, defaultGitDependencies.exec);
    expect(await git("rev-parse", "origin/main")).toBe(pushed);
    expect(await readFile(join(runDir, "timeline.log"), "utf8")).toContain("run log not pushed: unpushed code commits");
  });
});
