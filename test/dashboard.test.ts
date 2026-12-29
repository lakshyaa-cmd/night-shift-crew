import { mkdir, readFile, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { newestRunDir } from "../src/dashboard.js";
import { formatDashboard, spokenSummary, writeDashboard, type Speak } from "../src/work/dashboard.js";
import { writeNightReport, type ItemResult } from "../src/work/report.js";
import { cleanup, tempDir } from "./crew-helpers.js";

afterEach(cleanup);

const tested: ItemResult = {
  item: "item-1", file: "src/locales/zh/hant/parsers/ZHHantTimeExpressionParser.ts", coverageBefore: 65.6, newTestsCoverage: 27.37,
  cases: 2, mutantsCaught: 1, mutantsTotal: 12, pastBugsCaught: 1, pastBugsChecked: 3, costUsd: 0.03,
  suspectedBugs: ["下午2點到5點 ends at hour 5"],
};
const stopped: ItemResult = { item: "item-2", file: "", costUsd: 0.01, stoppedFor: "model unavailable" };

describe("spokenSummary", () => {
  it("says the suspected bugs first, then the numbers and the spend", () => {
    const text = spokenSummary([tested, stopped]);
    expect(text).toMatch(/^Good morning\. Last night the crew worked on 2 files and kept new tests for 1 of them\./);
    expect(text).toContain("It found 1 suspected bug worth a look. In ZHHantTimeExpressionParser.ts: 下午2點到5點 ends at hour 5");
    expect(text).toContain("It kept 2 tests");
    expect(text).toContain("caught 1 of 12 planted bugs");
    expect(text).toContain("1 of 3 real bugs");
    expect(text).toContain("1 file stopped early.");
    expect(text).toContain("0.04 dollars");
  });

  it("says plainly when no file finished", () => {
    expect(spokenSummary([])).toContain("didn't finish any files");
  });
});

describe("formatDashboard", () => {
  it("leads with the suspected bugs and escapes text from the night, including inside the script", () => {
    const hostile = { ...tested, suspectedBugs: ["<img src=x onerror=alert(1)></script><script>alert(2)</script>"] };
    const html = formatDashboard({ date: "2026-12-29", results: [hostile], timeline: [], spoken: spokenSummary([hostile]) });
    expect(html).toContain("<h1>1 suspected bug needs a look</h1>");
    expect(html).not.toContain("<img src=x");
    expect(html).not.toContain("</script><script>alert(2)");
    expect(html.match(/<\/script>/g)).toHaveLength(2);
    expect(html).toContain("27.37% from new tests, 65.6% before");
    expect(html).not.toContain("<audio");
  });

  it("shows the timeline's time, agent, step and note", () => {
    const line = "2026-12-29T19:55:57+05:30 | scout | scout | - | - | - | - | - | attempt 1/3 failed";
    const html = formatDashboard({ date: "2026-12-29", results: [], timeline: [line], spoken: "" });
    expect(html).toContain("<h1>No files finished last night</h1>");
    expect(html).toContain("<td class=\"nowrap\">19:55:57</td><td>scout</td><td>scout</td><td></td><td>attempt 1/3 failed</td>");
  });
});

describe("writeDashboard", () => {
  it("writes the page and the spoken text, and plays the voice file that speak made", async () => {
    const runDir = join(await tempDir(), "2026-12-29");
    await mkdir(runDir, { recursive: true });
    await writeFile(join(runDir, "timeline.log"), "2026-12-29T19:55:57+05:30 | crew | git | - | - | - | - | - | prepared\n");
    const spoken: string[] = [];
    const speak: Speak = async (text, dir) => { spoken.push(text); await writeFile(join(dir, "voice-summary.m4a"), "audio"); return "voice-summary.m4a"; };
    const path = await writeDashboard(runDir, [tested], speak);
    const html = await readFile(path, "utf8");
    expect(html).toContain('<audio controls preload="none" src="voice-summary.m4a"');
    expect(html).toContain("prepared");
    expect(await readFile(join(runDir, "spoken-summary.txt"), "utf8")).toBe(`${spoken[0]}\n`);
    // Without speak, a voice file already there is still played.
    expect(await readFile(await writeDashboard(runDir, [tested]), "utf8")).toContain("voice-summary.m4a");
  });

  it("still writes the page when the voice fails", async () => {
    const runDir = await tempDir();
    const html = await readFile(await writeDashboard(runDir, [tested], async () => { throw new Error("no say"); }), "utf8");
    expect(html).toContain("Read it to me");
    expect(html).not.toContain("<audio");
  });

  it("is written with the end-of-night report, with the stopped items", async () => {
    const runDir = await tempDir();
    await writeNightReport(runDir, [stopped]);
    expect(await readFile(join(runDir, "dashboard.html"), "utf8")).toContain("model unavailable");
  });
});

describe("newestRunDir", () => {
  it("picks the newest dated folder and ignores the rest", async () => {
    const runs = await tempDir();
    for (const name of ["2026-12-28", "2026-12-29", "state"]) await mkdir(join(runs, name));
    expect(await newestRunDir(runs)).toBe(join(runs, "2026-12-29"));
    expect(await newestRunDir(join(runs, "missing"))).toBeUndefined();
  });
});
