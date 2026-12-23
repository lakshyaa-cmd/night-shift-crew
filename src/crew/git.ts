import { access, rm } from "node:fs/promises";
import { execFile } from "node:child_process";
import { promisify } from "node:util";
import type { NightshiftConfig } from "../config.js";
import { childEnv } from "./child-env.js";

const execFileAsync = promisify(execFile);

export interface GitDependencies {
  exec: (command: string, args: string[], cwd: string) => Promise<string>;
  sleep: (ms: number) => Promise<void>;
  prepared?: (branch: string, sha: string) => Promise<void>;
  untrackedOutside?: (paths: string[]) => Promise<void>;
  /** Called before each wait to fetch again; throwing gives up at once. */
  fetchRetry?: (waitMs: number, error: unknown) => Promise<void>;
}

// About 30 minutes in total: enough to ride out a network drop.
const FETCH_RETRY_MS = [10_000, 30_000, 60_000, 120_000, 300_000, 300_000, 300_000, 300_000, 300_000];

async function fetchBase(target: string, baseBranch: string, deps: GitDependencies): Promise<void> {
  for (let attempt = 0; ; attempt += 1) {
    try {
      await git(target, ["fetch", "origin", baseBranch], deps);
      return;
    } catch (error) {
      const waitMs = FETCH_RETRY_MS[attempt];
      if (waitMs === undefined) throw error;
      await deps.fetchRetry?.(waitMs, error);
      await deps.sleep(waitMs);
    }
  }
}

export const defaultGitDependencies: GitDependencies = {
  // A push that would prompt or hang must fail instead of stalling the night.
  exec: async (command, args, cwd) => (await execFileAsync(command, args, { cwd, env: { ...childEnv(command, process.env, args), GIT_TERMINAL_PROMPT: "0" }, timeout: args[0] === "push" ? 120_000 : 0 })).stdout.trim(),
  sleep: (ms) => new Promise((resolve) => setTimeout(resolve, ms)),
};

async function git(target: string, args: string[], deps: GitDependencies): Promise<string> {
  return deps.exec("git", args, target);
}

export function nightItemId(startTime: Date, item: string): string {
  const number = /^item-(\d+)$/.exec(item);
  if (!number) throw new Error(`Invalid work item id ${item}`);
  const local = `${startTime.getFullYear()}${String(startTime.getMonth() + 1).padStart(2, "0")}${String(startTime.getDate()).padStart(2, "0")}-${String(startTime.getHours()).padStart(2, "0")}${String(startTime.getMinutes()).padStart(2, "0")}`;
  return `${local}-${number[1]}`;
}

export async function prepareItem(
  target: string,
  cfg: Pick<NightshiftConfig, "targetRepoSlug" | "baseBranch">,
  branch: string,
  startSha: string | undefined,
  options: { fetch: boolean },
  deps: GitDependencies = defaultGitDependencies,
): Promise<string> {
  const origin = await git(target, ["config", "--get", "remote.origin.url"], deps);
  const escaped = cfg.targetRepoSlug.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
  if (!new RegExp(`^(?:https://|ssh://git@|git@)?github\\.com[:/]${escaped}(?:\\.git)?$`).test(origin)) {
    throw new Error(`Refusing target origin ${origin}; expected GitHub ${cfg.targetRepoSlug}`);
  }
  if (options.fetch) await fetchBase(target, cfg.baseBranch, deps);
  const sha = startSha ?? `origin/${cfg.baseBranch}`;
  await git(target, ["checkout", "-f", "-B", branch, sha], deps);
  await git(target, ["clean", "-fd", "--", "src", "test"], deps);
  const trackedStatus = await git(target, ["status", "--porcelain", "--untracked-files=no"], deps);
  const scopedStatus = await git(target, ["status", "--porcelain", "--", "src", "test"], deps);
  if (trackedStatus || scopedStatus) throw new Error(`Target repository is not clean after preparing ${branch}: ${trackedStatus || scopedStatus}`);
  const untracked = await git(target, ["status", "--porcelain", "--untracked-files=all"], deps);
  const outside = untracked.split("\n").filter((line) => line.startsWith("?? ")).map((line) => line.slice(3)).filter((path) => !path.startsWith("src/") && !path.startsWith("test/"));
  if (outside.length) await deps.untrackedOutside?.(outside);
  const head = await git(target, ["rev-parse", "--short", "HEAD"], deps);
  await deps.prepared?.(branch, head);
  return head;
}

export async function commitStage(
  target: string,
  publicId: string,
  message: string,
  tirionSession?: string,
  deps: GitDependencies = defaultGitDependencies,
): Promise<string | undefined> {
  await git(target, ["add", "-A", "--", "src", "test"], deps);
  if (!(await git(target, ["diff", "--cached", "--name-only"], deps))) return undefined;
  const trailers = [`Night-Shift-Item: ${publicId}`, ...(tirionSession ? [`Tirion-Session: ${tirionSession}`] : [])];
  await git(target, ["-c", "user.name=Night Shift Crew", "-c", "user.email=night-shift@localhost", "commit", "-m", message, ...trailers.flatMap((trailer) => ["--trailer", trailer])], deps);
  return git(target, ["rev-parse", "HEAD"], deps);
}

export async function removeStaleIndexLock(
  target: string,
  deps: GitDependencies = defaultGitDependencies,
): Promise<boolean> {
  const lock = `${target}/.git/index.lock`;
  if (!(await access(lock).then(() => true, () => false))) return false;
  for (let check = 0; check < 3; check += 1) {
    try {
      const pids = await deps.exec("lsof", ["-t", lock], target);
      if (pids.trim()) {
        await deps.sleep(10_000);
        continue;
      }
      throw new Error("lsof returned no output without exit 1");
    } catch (error) {
      const result = error as { code?: number; stdout?: string | Buffer };
      const output = String(result.stdout ?? "").trim();
      if (result.code === 1 && !output) {
        await rm(lock);
        return true;
      }
      if (result.code === 1 && output) {
        await deps.sleep(10_000);
        continue;
      }
      throw error;
    }
  }
  throw new Error("index.lock held by a running git");
}

export function assertSafePush(branch: string, args: string[], cfg: Pick<NightshiftConfig, "baseBranch">): void {
  const isNightBranch = (ref: string) => ref.startsWith("night-shift/") && ref.length > "night-shift/".length;
  if (!isNightBranch(branch)) throw new Error(`Refusing to push unsafe branch ${branch}`);
  if (args.some((arg) => ["--all", "--mirror", "--tags"].includes(arg))) throw new Error("Refusing broad git push mode");
  if (args.includes("--force") || args.includes("-f") || args.some((arg) => arg.startsWith("+"))) {
    throw new Error("Force pushes require --force-with-lease and non-force refspecs");
  }
  const refspecs = args.filter((arg) => !arg.startsWith("-"));
  if (refspecs.length !== 1) throw new Error("A push must specify exactly one refspec");
  const refspec = refspecs[0];
  const destination = refspec.includes(":") ? refspec.slice(refspec.lastIndexOf(":") + 1) : refspec;
  if (!isNightBranch(destination)) throw new Error(`Refusing refspec destination ${destination}`);
  if (destination.replace(/^refs\/heads\//, "") === cfg.baseBranch.replace(/^refs\/heads\//, "")) {
    throw new Error(`Refusing refspec targeting base branch ${cfg.baseBranch}`);
  }
}

export function ghArgs(cfg: Pick<NightshiftConfig, "targetRepoSlug" | "baseBranch">, args: string[]): string[] {
  return [...args, "--repo", cfg.targetRepoSlug, ...(args[0] === "pr" && args[1] === "create" ? ["--base", cfg.baseBranch] : [])];
}
