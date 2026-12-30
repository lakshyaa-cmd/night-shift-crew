import type { Night } from "./types.ts";

export const percent = (part: number, whole: number) => (whole ? Math.round((part / whole) * 100) : 0);
export const money = (usd: number) => (usd > 0 && usd < 0.01 ? "under $0.01" : `$${usd.toFixed(2)}`);
export const plural = (count: number, word: string) => `${count} ${word}${count === 1 ? "" : "s"}`;
export const shortRepo = (repo: string) => repo.split("/").at(-1)!;
export const day = (date: string) =>
  new Date(`${date}T00:00:00Z`).toLocaleDateString("en-US", { month: "long", day: "numeric", timeZone: "UTC" });

/** The night in a few sentences, for reading aloud. */
export function spoken(night: Night): string {
  const { totals } = night;
  const bugs = night.files.reduce((total, file) => total + file.suspected.length, 0);
  return [
    `Good morning. The crew worked on ${plural(totals.files, "file")} in ${shortRepo(night.repo)}, and kept new tests for ${totals.tested} of them.`,
    `Those ${plural(totals.tests, "test")} caught ${totals.caught} of ${totals.planted} planted bugs.`,
    totals.pastChecked ? `They would have caught ${totals.pastCaught} of ${plural(totals.pastChecked, "real past bug")}.` : "",
    bugs ? `The model suspects ${plural(bugs, "bug")} in the code. Check ${bugs === 1 ? "it" : "each one"} by hand.` : "",
    `The night cost ${totals.cost < 0.01 ? "less than one cent" : `${Math.round(totals.cost * 100)} cents`}.`,
  ].filter(Boolean).join(" ");
}
