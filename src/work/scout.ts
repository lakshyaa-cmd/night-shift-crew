import { mkdir, readFile, writeFile } from "node:fs/promises";
import { dirname } from "node:path";
import type { FileMeasures } from "../sonar/client.js";

/** Source files worth testing, weakest first: most uncovered lines, then lowest coverage. */
export function rankCandidates(files: readonly FileMeasures[]): FileMeasures[] {
  return files
    .filter((file) => file.path.startsWith("src/") && file.path.endsWith(".ts") && !file.path.endsWith(".d.ts") && file.linesToCover > 0 && file.uncoveredLines > 0)
    .sort((a, b) => b.uncoveredLines - a.uncoveredLines || a.coverage - b.coverage || a.path.localeCompare(b.path));
}

/**
 * Picks the item's file and remembers it in `scoutedPath` ({ item: file }), so a re-run of the same item gets the
 * same file and later items never get it again.
 */
export async function pickFile(scoutedPath: string, item: string, files: readonly FileMeasures[]): Promise<FileMeasures | undefined> {
  const scouted = JSON.parse(await readFile(scoutedPath, "utf8").catch(() => "{}")) as Record<string, string>;
  const ranked = rankCandidates(files);
  if (scouted[item]) return ranked.find((file) => file.path === scouted[item]) ?? files.find((file) => file.path === scouted[item]);
  const taken = new Set(Object.values(scouted));
  const next = ranked.find((file) => !taken.has(file.path));
  if (!next) return undefined;
  await mkdir(dirname(scoutedPath), { recursive: true });
  await writeFile(scoutedPath, JSON.stringify({ ...scouted, [item]: next.path }, null, 2));
  return next;
}
