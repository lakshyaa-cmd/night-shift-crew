import { mkdtemp, mkdir, readFile, rm, writeFile } from "node:fs/promises";
import { execFile as execFileCallback } from "node:child_process";
import { promisify } from "node:util";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import {
  assertSafePush, commitStage, defaultGitDependencies, ghArgs, nightItemId, prepareItem,
  removeStaleIndexLock, type GitDependencies,
} from "../src/crew/git.js";

const execFile = promisify(execFileCallback);
const roots: string[] = [];
const cfg = { targetRepoSlug: "lakshyaa-cmd/chrono", baseBranch: "master" };
const remoteUrl = "https://github.com/lakshyaa-cmd/chrono.git";

afterEach(async () => { await Promise.all(roots.splice(0).map((root) => rm(root, { recursive: true, force: true }))); });

async function repository() {
  const root = await mkdtemp(join(tmpdir(), "night-shift-git-"));
  roots.push(root);
  const target = join(root, "checkout");
  const origin = join(root, "lakshyaa-cmd", "chrono.git");
  await mkdir(dirname(origin), { recursive: true });
  await execFile("git", ["init", "--bare", "-b", "master", origin]);
  await mkdir(target, { recursive: true });
  await execFile("git", ["init", "-b", "master", target]);
  await execFile("git", ["-C", target, "remote", "add", "origin", remoteUrl]);
  await execFile("git", ["-C", target, "config", `url.${origin}.insteadOf`, remoteUrl]);
  await mkdir(join(target, "src"), { recursive: true });
  await mkdir(join(target, "test"), { recursive: true });
  await writeFile(join(target, "src", "file.ts"), "base\n");
  await writeFile(join(target, "test", "placeholder.test.ts"), "base\n");
  await execFile("git", ["-C", target, "add", "."]);
  await execFile("git", ["-C", target, "-c", "user.name=Test", "-c", "user.email=test@example.invalid", "commit", "-m", "base"]);
  await execFile("git", ["-C", target, "push", "origin", "master"]);
  return target;
}

function dependencies(overrides: Partial<GitDependencies> = {}): GitDependencies {
  return { ...defaultGitDependencies, ...overrides };
}

describe("target git safety", () => {
  it("formats public ids from persisted local time without changing store ids", async () => {
    await defaultGitDependencies.sleep(0);
    const start = new Date("2026-12-20T12:00:00.000Z");
    const local = `${start.getFullYear()}${String(start.getMonth() + 1).padStart(2, "0")}${String(start.getDate()).padStart(2, "0")}-${String(start.getHours()).padStart(2, "0")}${String(start.getMinutes()).padStart(2, "0")}`;
    expect(nightItemId(start, "item-3")).toBe(`${local}-3`);
    expect(() => nightItemId(new Date(), "wrong-id")).toThrow("Invalid work item id");
  });

  it("discards staged changes, untracked tests, and a wrong branch before the item", async () => {
    const target = await repository();
    await execFile("git", ["-C", target, "checkout", "-b", "wrong"]);
    await writeFile(join(target, "src", "file.ts"), "mutation\n");
    await execFile("git", ["-C", target, "add", "src/file.ts"]);
    await writeFile(join(target, "test", "new.test.ts"), "untracked\n");
    const prepared: string[] = [];
    const deps = dependencies({ prepared: async (branch, sha) => { prepared.push(`${branch} ${sha}`); } });
    const sha = await prepareItem(target, cfg, "night-shift/20261220-1200-1", undefined, { fetch: true }, deps);
    expect(await readFile(join(target, "src", "file.ts"), "utf8")).toBe("base\n");
    expect(await execFile("git", ["-C", target, "branch", "--show-current"]).then((result) => result.stdout.trim())).toBe("night-shift/20261220-1200-1");
    expect(await execFile("git", ["-C", target, "status", "--porcelain"]).then((result) => result.stdout.trim())).toBe("");
    await expect(readFile(join(target, "test", "new.test.ts"))).rejects.toMatchObject({ code: "ENOENT" });
    expect(prepared).toEqual([`night-shift/20261220-1200-1 ${sha}`]);
  });

  it("resets resume and retry attempts to the last succeeded stage sha", async () => {
    const target = await repository();
    const branch = "night-shift/20261220-1200-2";
    await prepareItem(target, cfg, branch, undefined, { fetch: true });
    await writeFile(join(target, "src", "file.ts"), "checkpoint\n");
    await execFile("git", ["-C", target, "add", "src/file.ts"]);
    await execFile("git", ["-C", target, "-c", "user.name=Test", "-c", "user.email=test@example.invalid", "commit", "-m", "stage checkpoint"]);
    const sha = (await execFile("git", ["-C", target, "rev-parse", "HEAD"])).stdout.trim();
    await writeFile(join(target, "src", "file.ts"), "half edit\n");
    await writeFile(join(target, "test", "half.test.ts"), "half edit\n");
    await prepareItem(target, cfg, branch, sha, { fetch: false });
    expect(await readFile(join(target, "src", "file.ts"), "utf8")).toBe("checkpoint\n");
    expect(await execFile("git", ["-C", target, "rev-parse", "HEAD"]).then((result) => result.stdout.trim())).toBe(sha);
    await expect(readFile(join(target, "test", "half.test.ts"))).rejects.toMatchObject({ code: "ENOENT" });
  });

  it("rejects tracked files that remain dirty after preparation", async () => {
    const target = await repository();
    const deps = dependencies({ exec: async (command, args, cwd) => {
      if (command === "git" && args[0] === "status" && args.includes("--untracked-files=no")) return " M tracked.txt";
      return defaultGitDependencies.exec(command, args, cwd);
    } });
    await expect(prepareItem(target, cfg, "night-shift/20261220-1200-6", undefined, { fetch: true }, deps)).rejects.toThrow("Target repository is not clean after preparing");
  });

  it("rejects files left under src/test after cleanup", async () => {
    const target = await repository();
    const deps = dependencies({ exec: async (command, args, cwd) => {
      if (command === "git" && args[0] === "status" && args.includes("src")) return "?? src/leftover.ts";
      return defaultGitDependencies.exec(command, args, cwd);
    } });
    await expect(prepareItem(target, cfg, "night-shift/20261220-1200-7", undefined, { fetch: true }, deps)).rejects.toThrow("Target repository is not clean after preparing");
  });

  it("keeps untracked files outside src/test while accepting the clean worktree", async () => {
    const target = await repository();
    await writeFile(join(target, "outside.txt"), "leftover\n");
    const warned: string[][] = [];
    await prepareItem(target, cfg, "night-shift/20261220-1200-4", undefined, { fetch: true }, dependencies({ untrackedOutside: async (paths) => { warned.push(paths); } }));
    expect(await readFile(join(target, "outside.txt"), "utf8")).toBe("leftover\n");
    expect(warned).toEqual([["outside.txt"]]);
    expect(await execFile("git", ["-C", target, "status", "--porcelain", "--untracked-files=no"]).then((result) => result.stdout.trim())).toBe("");
  });

  it("resets tracked changes anywhere in the target and removes untracked test files", async () => {
    const target = await repository();
    await writeFile(join(target, "tracked-outside.txt"), "original\n");
    await execFile("git", ["-C", target, "add", "tracked-outside.txt"]);
    await execFile("git", ["-C", target, "-c", "user.name=Test", "-c", "user.email=test@example.invalid", "commit", "-m", "outside tracked file"]);
    await execFile("git", ["-C", target, "push", "origin", "master"]);
    await writeFile(join(target, "tracked-outside.txt"), "changed\n");
    await writeFile(join(target, "test", "new.test.ts"), "untracked\n");
    await prepareItem(target, cfg, "night-shift/20261220-1200-5", undefined, { fetch: true });
    expect(await readFile(join(target, "tracked-outside.txt"), "utf8")).toBe("original\n");
    await expect(readFile(join(target, "test", "new.test.ts"))).rejects.toMatchObject({ code: "ENOENT" });
  });

  it("retries only the fetch, with backoff for about 30 minutes, then throws", async () => {
    const target = await repository();
    const waits: number[] = [];
    let failures = 2;
    const deps = dependencies({
      sleep: async (ms) => { waits.push(ms); },
      exec: async (command, args, cwd) => {
        if (args[0] === "fetch" && failures-- > 0) throw new Error("network down");
        return defaultGitDependencies.exec(command, args, cwd);
      },
    });
    await prepareItem(target, cfg, "night-shift/20261220-1200-8", undefined, { fetch: true }, deps);
    expect(waits).toEqual([10_000, 30_000]);
    waits.length = 0;
    failures = Number.POSITIVE_INFINITY;
    await expect(prepareItem(target, cfg, "night-shift/20261220-1200-8", undefined, { fetch: true }, deps)).rejects.toThrow("network down");
    expect(waits).toEqual([10_000, 30_000, 60_000, 120_000, 300_000, 300_000, 300_000, 300_000, 300_000]);
    waits.length = 0;
    await execFile("git", ["-C", target, "remote", "set-url", "origin", "https://github.com/wanasit/chrono.git"]);
    await expect(prepareItem(target, cfg, "night-shift/20261220-1200-8", undefined, { fetch: true }, deps)).rejects.toThrow("Refusing target origin");
    expect(waits).toEqual([]);
  });

  it("refuses a wrong origin and unsafe force pushes", async () => {
    const target = await repository();
    await execFile("git", ["-C", target, "remote", "set-url", "origin", "https://github.com/wanasit/chrono.git"]);
    await expect(prepareItem(target, cfg, "night-shift/20261220-1200-1", undefined, { fetch: false })).rejects.toThrow("Refusing target origin");
    expect(() => assertSafePush("master", [], cfg)).toThrow("unsafe branch");
    expect(() => assertSafePush("night-shift/", [], cfg)).toThrow("unsafe branch");
    const branch = "night-shift/20261220-1200-1";
    expect(() => assertSafePush(branch, ["--force"], cfg)).toThrow("--force-with-lease");
    expect(() => assertSafePush(branch, ["-f"], cfg)).toThrow("--force-with-lease");
    expect(() => assertSafePush(branch, ["HEAD:master"], cfg)).toThrow("refspec destination");
    expect(() => assertSafePush("night-shift/base", ["HEAD:night-shift/base"], { baseBranch: "night-shift/base" })).toThrow("base branch");
    expect(() => assertSafePush(branch, ["x:refs/heads/master"], cfg)).toThrow("refspec destination");
    expect(() => assertSafePush(branch, [":master"], cfg)).toThrow("refspec destination");
    expect(() => assertSafePush(branch, ["+night-shift/x"], cfg)).toThrow("Force pushes");
    expect(() => assertSafePush(branch, ["+HEAD:night-shift/x"], cfg)).toThrow("Force pushes");
    expect(() => assertSafePush(branch, ["--delete", "release"], cfg)).toThrow("refspec destination");
    expect(() => assertSafePush(branch, ["-d", "refs/heads/release"], cfg)).toThrow("refspec destination");
    expect(() => assertSafePush(branch, ["--delete", "night-shift/old"], cfg)).not.toThrow();
    expect(() => assertSafePush(branch, ["--delete"], cfg)).toThrow("exactly one refspec");
    expect(() => assertSafePush(branch, ["--force-with-lease", "night-shift/x"], cfg)).not.toThrow();
    expect(() => assertSafePush(branch, ["--force-with-lease", "HEAD:night-shift/x"], cfg)).not.toThrow();
    expect(() => assertSafePush(branch, ["--all", "night-shift/x"], cfg)).toThrow("broad git push mode");
    expect(() => assertSafePush(branch, ["--mirror", "night-shift/x"], cfg)).toThrow("broad git push mode");
    expect(() => assertSafePush(branch, ["--tags", "night-shift/x"], cfg)).toThrow("broad git push mode");
    expect(() => assertSafePush(branch, ["--force-with-lease"], cfg)).toThrow("exactly one refspec");
    expect(() => assertSafePush(branch, [], cfg)).toThrow("exactly one refspec");
    expect(() => assertSafePush(branch, ["night-shift/x", "night-shift/y"], cfg)).toThrow("exactly one refspec");
  });

  it("commits stage files with item and session trailers, and skips empty commits", async () => {
    const target = await repository();
    await prepareItem(target, cfg, "night-shift/20261220-1200-3", undefined, { fetch: true });
    expect(await commitStage(target, "20261220-1200-3", "stage", undefined)).toBeUndefined();
    await writeFile(join(target, "src", "file.ts"), "edited\n");
    const sha = await commitStage(target, "20261220-1200-3", "stage", "session-123");
    expect(sha).toBe((await execFile("git", ["-C", target, "rev-parse", "HEAD"])).stdout.trim());
    const message = (await execFile("git", ["-C", target, "show", "-s", "--format=%B", "HEAD"])).stdout;
    expect(message).toContain("Night-Shift-Item: 20261220-1200-3");
    expect(message).toContain("Tirion-Session: session-123");
    await writeFile(join(target, "src", "file.ts"), "edited without session\n");
    await commitStage(target, "20261220-1200-3", "stage without Tirion", undefined);
    const noSession = (await execFile("git", ["-C", target, "show", "-s", "--format=%B", "HEAD"])).stdout;
    expect(noSession).not.toContain("Tirion-Session:");
  });

  it("does nothing when no index lock exists and propagates other lsof errors", async () => {
    const target = await repository();
    expect(await removeStaleIndexLock(target)).toBe(false);
    await writeFile(join(target, ".git", "index.lock"), "lock");
    const deps = dependencies({ exec: async () => { throw Object.assign(new Error("lsof failed"), { code: 2 }); } });
    await expect(removeStaleIndexLock(target, deps)).rejects.toThrow("lsof failed");
  });

  it("treats successful empty lsof output as an error", async () => {
    const target = await repository();
    await writeFile(join(target, ".git", "index.lock"), "lock");
    const deps = dependencies({ exec: async () => "" });
    await expect(removeStaleIndexLock(target, deps)).rejects.toThrow("lsof returned no output without exit 1");
  });

  it("removes an index lock when lsof reports no git process", async () => {
    const target = await repository();
    await writeFile(join(target, ".git", "index.lock"), "lock");
    let checks = 0;
    const deps = dependencies({ exec: async (cmd, args, cwd) => {
      if (cmd === "lsof") { checks += 1; throw Object.assign(new Error("none"), { code: 1 }); }
      return defaultGitDependencies.exec(cmd, args, cwd);
    } });
    expect(await removeStaleIndexLock(target, deps)).toBe(true);
    expect(checks).toBe(1);
    await expect(readFile(join(target, ".git", "index.lock"))).rejects.toMatchObject({ code: "ENOENT" });
  });

  it("waits three times when lsof returns pids with exit 1", async () => {
    const target = await repository();
    await writeFile(join(target, ".git", "index.lock"), "lock");
    let checks = 0;
    let waits = 0;
    const deps = dependencies({
      exec: async (cmd) => { if (cmd === "lsof") { checks += 1; throw Object.assign(new Error("held"), { code: 1, stdout: "123\\n" }); } return ""; },
      sleep: async (ms) => { expect(ms).toBe(10_000); waits += 1; },
    });
    await expect(removeStaleIndexLock(target, deps)).rejects.toThrow("index.lock held by a running git");
    expect(checks).toBe(3);
    expect(waits).toBe(3);
  });

  it("waits three times and refuses a lock while git remains running", async () => {
    const target = await repository();
    await writeFile(join(target, ".git", "index.lock"), "lock");
    let checks = 0;
    let waits = 0;
    const deps = dependencies({
      exec: async (cmd, args, cwd) => cmd === "lsof" ? (++checks, "123") : defaultGitDependencies.exec(cmd, args, cwd),
      sleep: async (ms) => { expect(ms).toBe(10_000); waits += 1; },
    });
    await expect(removeStaleIndexLock(target, deps)).rejects.toThrow("index.lock held by a running git");
    expect(checks).toBe(3);
    expect(waits).toBe(3);
  });

  it("adds repository and PR base arguments for gh", () => {
    expect(ghArgs(cfg, ["issue", "create"])).toEqual(["issue", "create", "--repo", "lakshyaa-cmd/chrono"]);
    expect(ghArgs(cfg, ["pr", "create", "--title", "test"])).toEqual(["pr", "create", "--title", "test", "--repo", "lakshyaa-cmd/chrono", "--base", "master"]);
  });
});
