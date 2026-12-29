import { execFile } from "node:child_process";
import { access, readFile, rm, writeFile } from "node:fs/promises";
import { basename, join } from "node:path";
import { promisify } from "node:util";
import { childEnv } from "../crew/child-env.js";
import type { ItemResult } from "./report.js";

/** Turns text into an audio file in the folder `dir`; returns the file's name, or undefined when there is no voice. */
export type Speak = (text: string, dir: string) => Promise<string | undefined>;

const VOICE_FILES = ["voice-summary.m4a", "voice-summary.aiff"];

/** macOS's own `say`: free, offline, no model. AAC in an .m4a, or AIFF when that fails. Elsewhere, no voice. */
export const macSay: Speak = async (text, dir) => {
  if (process.platform !== "darwin") return undefined;
  const run = (args: string[]) => promisify(execFile)("say", args, { env: childEnv("say"), timeout: 120_000 });
  const textFile = join(dir, "spoken-summary.txt");
  await writeFile(textFile, `${text}\n`);
  try {
    await run(["-o", join(dir, VOICE_FILES[0]), "--file-format=m4af", "--data-format=aac", "-f", textFile]);
    return VOICE_FILES[0];
  } catch {
    await run(["-o", join(dir, VOICE_FILES[1]), "-f", textFile]);
    return VOICE_FILES[1];
  }
};

const total = (results: readonly ItemResult[], key: keyof ItemResult) => results.reduce((sum, result) => sum + (typeof result[key] === "number" ? result[key] as number : 0), 0);
const plural = (count: number, word: string) => `${count} ${word}${count === 1 ? "" : "s"}`;
const shortName = (file: string) => basename(file) || "an unknown file";
const isStopped = (result: ItemResult) => !!result.stoppedFor || result.cases === undefined;

function bugSentences(results: readonly ItemResult[]): string[] {
  const bugs = results.flatMap((result) => (result.suspectedBugs ?? []).map((bug) => ({ file: result.file, bug })));
  if (!bugs.length) return ["It found no suspected bugs."];
  const said = bugs.slice(0, 3).map(({ file, bug }) => `In ${shortName(file)}: ${bug.length > 220 ? bug.slice(0, 220) + "..." : bug}`);
  return [`It found ${plural(bugs.length, "suspected bug")} worth a look.`, ...said];
}

function numberSentences(results: readonly ItemResult[]): string[] {
  const planted = total(results, "mutantsTotal");
  const pastChecked = total(results, "pastBugsChecked");
  const lines = [`It kept ${plural(total(results, "cases"), "test")}, and each one passed three runs in a row.`];
  if (planted) lines.push(`The tests caught ${total(results, "mutantsCaught")} of ${planted} planted bugs.`);
  if (pastChecked) lines.push(`They would have caught ${total(results, "pastBugsCaught")} of ${pastChecked} real bugs from the file's history.`);
  return lines;
}

/** The morning report as a few spoken sentences: what needs a look first, then the numbers. */
export function spokenSummary(results: readonly ItemResult[]): string {
  if (!results.length) return "Good morning. The crew didn't finish any files last night, so there is nothing to report.";
  const tested = results.filter((result) => result.cases !== undefined);
  const stopped = results.filter(isStopped);
  const lines = [
    `Good morning. Last night the crew worked on ${plural(results.length, "file")} and kept new tests for ${tested.length} of them.`,
    ...bugSentences(results),
    ...(tested.length ? numberSentences(results) : []),
  ];
  if (stopped.length) lines.push(`${plural(stopped.length, "file")} stopped early. The dashboard says why.`);
  lines.push(`The night cost ${total(results, "costUsd").toFixed(2)} dollars in model spend.`);
  return lines.join(" ");
}

const escape = (text: string) => text.replace(/[&<>"']/g, (char) => `&#${char.codePointAt(0)};`);
const pct = (part: number, whole: number) => whole ? Math.round((part / whole) * 100) : undefined;
const cell = (value: number | undefined) => value === undefined ? "–" : String(value);
const pair = (part: number | undefined, whole: number | undefined) => whole ? `${part ?? 0}/${whole}` : "–";
const clamp = (value: number) => Math.max(0, Math.min(100, value));

/** Line coverage on one 0-100% track: the fill is the new tests alone, the tick is the file's coverage before the night. */
function coverage(before: number | undefined, after: number | undefined): string {
  if (before === undefined && after === undefined) return `<span class="muted">–</span>`;
  const fill = after === undefined ? "" : `<span class="fill" style="width:${clamp(after)}%"></span>`;
  const tick = before === undefined ? "" : `<span class="tick" style="left:${clamp(before)}%"></span>`;
  const words = [after === undefined ? "" : after + "% from new tests", before === undefined ? "" : before + "% before"].filter(Boolean).join(", ");
  return `<span class="track" aria-hidden="true">${fill}${tick}</span><span class="cov">${escape(words)}</span>`;
}

function tile(label: string, value: string, note = ""): string {
  const noteHtml = note ? '<div class="note">' + escape(note) + "</div>" : "";
  return `<div class="tile"><div class="label">${escape(label)}</div><div class="value">${escape(value)}</div>${noteHtml}</div>`;
}

const codeTag = (file: string) => file ? "<code>" + escape(file) + "</code>" : "";
const bugItems = (results: readonly ItemResult[]) => results.flatMap((result) => (result.suspectedBugs ?? []).map((bug) => `<li>${codeTag(result.file)}<br>${escape(bug)}</li>`));
const problemItems = (results: readonly ItemResult[]) => results.filter(isStopped)
  .map((result) => `<li>${escape(result.item)} ${codeTag(result.file)}<br><span class="muted">${escape(result.stoppedFor ?? "no tests kept")}</span></li>`);
const fileRow = (result: ItemResult) => `<tr><td>${codeTag(result.file || "–")}</td><td class="wide">${coverage(result.coverageBefore, result.newTestsCoverage)}</td>`
  + `<td class="num">${cell(result.cases)}</td><td class="num">${pair(result.mutantsCaught, result.mutantsTotal)}</td>`
  + `<td class="num">${pair(result.pastBugsCaught, result.pastBugsChecked)}</td><td class="num">$${result.costUsd.toFixed(2)}</td></tr>`;

function eventRow(line: string): string {
  const [time = "", agent = "", step = "", file = "", , , , , ...note] = line.split(" | ");
  return `<tr><td class="nowrap">${escape(time.slice(11, 19))}</td><td>${escape(agent)}</td><td>${escape(step)}</td><td>${file === "-" ? "" : codeTag(file)}</td><td>${escape(note.join(" | "))}</td></tr>`;
}

const svg = (path: string) => `<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">${path}</svg>`;
const ICON_SPEAKER = svg(`<path d="M11 5 6 9H3v6h3l5 4z"/><path d="M15.5 8.5a5 5 0 0 1 0 7"/><path d="M18.5 5.5a9 9 0 0 1 0 13"/>`);
const ICON_ALERT = svg(`<path d="M12 3 2 20h20z"/><path d="M12 10v4"/><path d="M12 17h.01"/>`);
const ICON_CHECK = svg(`<circle cx="12" cy="12" r="9"/><path d="m8 12 3 3 5-6"/>`);

/** A panel that reads as a warning with its items, or as all clear with `empty`; the icon and the words carry it, not only the colour. */
function statusPanel(items: readonly string[], empty: string): string {
  if (!items.length) return `<div class="panel status ok">${ICON_CHECK}<div>${escape(empty)}</div></div>`;
  return `<div class="panel status attention">${ICON_ALERT}<ul class="list">${items.join("")}</ul></div>`;
}

function headlineFor(results: number, bugs: number, problems: number): string {
  if (!results) return "No files finished last night";
  if (bugs) return bugs === 1 ? "1 suspected bug needs a look" : `${bugs} suspected bugs need a look`;
  if (problems) return `${plural(problems, "file")} stopped early, no suspected bugs`;
  return "A quiet night: nothing needs you";
}

function tiles(results: readonly ItemResult[]): string {
  const tested = results.filter((result) => result.cases !== undefined).length;
  const caught = total(results, "mutantsCaught");
  const planted = total(results, "mutantsTotal");
  const pastChecked = total(results, "pastBugsChecked");
  const cost = total(results, "costUsd");
  const score = pct(caught, planted);
  return [
    tile("Files with new tests", `${tested} of ${results.length}`),
    tile("Tests kept", String(total(results, "cases")), "each passed 3 runs in a row"),
    tile("Planted bugs caught", score === undefined ? "–" : `${score}%`, planted ? `${caught} of ${planted} mutants` : ""),
    tile("Real past bugs caught", pastChecked ? `${total(results, "pastBugsCaught")} of ${pastChecked}` : "–"),
    tile("Model spend", `$${cost.toFixed(2)}`, tested ? `$${(cost / tested).toFixed(2)} per tested file` : ""),
  ].join("\n");
}

const STYLE = `
:root { color-scheme: light dark; --bg:#f7f7f4; --fg:#1b1b19; --muted:#5f5e58; --panel:#ffffff; --line:#e2e0d9; --track:#ebe9e3; --accent:#2c5a86; --warn:#9a3f18; --warn-bg:#fbf1ec; --good:#256b43; --good-bg:#eef6f0; }
@media (prefers-color-scheme: dark) { :root { --bg:#131312; --fg:#ecebe6; --muted:#a3a29b; --panel:#1c1c1a; --line:#2f2e2b; --track:#2a2927; --accent:#86b6e4; --warn:#eb9a74; --warn-bg:#2a1d17; --good:#82cc9f; --good-bg:#17241c; } }
* { box-sizing:border-box; }
body { margin:0; background:var(--bg); color:var(--fg); font:15px/1.55 -apple-system, BlinkMacSystemFont, "Segoe UI", Roboto, "Helvetica Neue", sans-serif; font-variant-numeric:tabular-nums; -webkit-font-smoothing:antialiased; }
main { max-width:1080px; margin:0 auto; padding:40px 20px 72px; }
.eyebrow { color:var(--muted); font-size:13px; letter-spacing:.02em; margin:0 0 6px; }
h1 { font-size:clamp(24px, 4vw, 34px); line-height:1.15; letter-spacing:-.015em; margin:0; max-width:24ch; text-wrap:balance; }
h2 { font-size:15px; font-weight:600; margin:36px 0 10px; }
.muted { color:var(--muted); }
code { font:12.5px/1.4 ui-monospace, SFMono-Regular, Menlo, monospace; overflow-wrap:anywhere; }
.voice { display:flex; gap:12px; align-items:center; flex-wrap:wrap; margin:22px 0 0; }
.voice audio { height:40px; max-width:100%; }
button { font:inherit; font-weight:500; display:inline-flex; align-items:center; gap:8px; min-height:44px; padding:0 16px; border-radius:10px; border:1px solid var(--line); background:var(--panel); color:var(--fg); cursor:pointer; transition:background .15s ease; }
button:hover { background:var(--track); }
button:disabled { cursor:not-allowed; opacity:.6; }
button svg { width:18px; height:18px; flex:none; }
:focus-visible { outline:2px solid var(--accent); outline-offset:2px; border-radius:6px; }
.tiles { display:grid; grid-template-columns:repeat(auto-fit, minmax(180px, 1fr)); gap:12px; margin-top:28px; }
.tile, .panel { background:var(--panel); border:1px solid var(--line); border-radius:14px; }
.tile { padding:16px 18px; }
.tile .label { color:var(--muted); font-size:13px; }
.tile .value { font-size:28px; font-weight:600; letter-spacing:-.01em; margin-top:2px; }
.tile .note { color:var(--muted); font-size:12.5px; }
.panel { padding:16px 18px; }
.status { display:flex; gap:12px; align-items:flex-start; }
.status svg { width:20px; height:20px; flex:none; margin-top:2px; }
.attention { background:var(--warn-bg); border-color:transparent; } .attention svg { color:var(--warn); }
.ok { background:var(--good-bg); border-color:transparent; } .ok svg { color:var(--good); }
ul.list { margin:0; padding:0; list-style:none; } ul.list li + li { margin-top:12px; padding-top:12px; border-top:1px solid var(--line); }
.scroll { overflow-x:auto; padding:4px 0; }
table { width:100%; border-collapse:collapse; }
caption { caption-side:bottom; text-align:left; padding:10px 14px 0; color:var(--muted); font-size:12.5px; }
th, td { text-align:left; padding:10px 14px; border-bottom:1px solid var(--line); vertical-align:top; }
tbody tr:last-child td { border-bottom:0; }
th { color:var(--muted); font-weight:500; font-size:13px; white-space:nowrap; }
td.num, th.num { text-align:right; white-space:nowrap; }
td.wide { min-width:200px; }
.track { position:relative; display:block; height:8px; border-radius:4px; background:var(--track); margin:6px 0 4px; }
.track .fill { position:absolute; inset:0 auto 0 0; border-radius:4px; background:var(--accent); }
.track .tick { position:absolute; top:-3px; width:2px; height:14px; margin-left:-1px; background:var(--fg); }
.cov { font-size:12.5px; color:var(--muted); }
.nowrap { white-space:nowrap; }
details summary { cursor:pointer; color:var(--accent); font-weight:500; min-height:28px; }
.timeline td { font-size:13px; }
@media (prefers-reduced-motion: reduce) { * { transition:none !important; } }
`;

const SCRIPT = `
const spoken = JSON.parse(document.getElementById("spoken").textContent);
const button = document.getElementById("speak");
const label = button.querySelector("span");
const note = document.getElementById("speak-note");
if (!("speechSynthesis" in window)) { button.disabled = true; note.textContent = "This browser can't read aloud."; }
button.addEventListener("click", () => {
  if (speechSynthesis.speaking) { speechSynthesis.cancel(); label.textContent = "Read it to me"; return; }
  const utterance = new SpeechSynthesisUtterance(spoken);
  utterance.onend = () => { label.textContent = "Read it to me"; };
  label.textContent = "Stop reading";
  speechSynthesis.speak(utterance);
});
`;

export interface DashboardInput {
  date: string;
  results: readonly ItemResult[];
  timeline: readonly string[];
  spoken: string;
  voiceFile?: string;
}

/** One self-contained HTML page: no scripts or styles from elsewhere, so it opens from disk and from a pushed run log. */
export function formatDashboard({ date, results, timeline, spoken, voiceFile }: DashboardInput): string {
  const bugs = bugItems(results);
  const problems = problemItems(results);
  const rows = results.map(fileRow).join("") || `<tr><td colspan="6" class="muted">No files yet.</td></tr>`;
  const audio = voiceFile ? `<audio controls preload="none" src="${escape(voiceFile)}" aria-label="Spoken summary"></audio>` : "";
  const timelineNote = plural(timeline.length, "event") + (timeline.length > 200 ? ", last 200 shown" : "");
  // JSON data, not code: "<" is escaped so no text from the night can close the tag.
  const spokenJson = JSON.stringify(spoken).replace(/</g, "\\u003c");
  return `<!DOCTYPE html>
<html lang="en">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<title>Night Shift · ${escape(date)}</title>
<style>${STYLE}</style>
</head>
<body>
<main>
<p class="eyebrow">Night Shift · morning report · ${escape(date)}</p>
<h1>${escape(headlineFor(results.length, bugs.length, problems.length))}</h1>
<div class="voice">
${audio}
<button id="speak" type="button">${ICON_SPEAKER}<span>Read it to me</span></button>
<span class="muted" id="speak-note" role="status"></span>
</div>
<div class="tiles">
${tiles(results)}
</div>
<h2>Needs your attention</h2>
${statusPanel(bugs, "No suspected bugs.")}
<h2>What went wrong</h2>
${statusPanel(problems, "Nothing.")}
<h2>Per file</h2>
<div class="panel scroll"><table>
<caption>The bar is line coverage from the new tests alone; the tick marks the file's coverage before the night.</caption>
<thead><tr><th>File</th><th>Line coverage</th><th class="num">Tests</th><th class="num">Planted bugs caught</th><th class="num">Past bugs caught</th><th class="num">Cost</th></tr></thead>
<tbody>${rows}</tbody>
</table></div>
<h2>Timeline</h2>
<div class="panel"><details><summary>${timelineNote}</summary>
<div class="scroll"><table class="timeline"><thead><tr><th>Time</th><th>Agent</th><th>Step</th><th>File</th><th>Note</th></tr></thead><tbody>${timeline.slice(-200).map(eventRow).join("")}</tbody></table></div>
</details></div>
</main>
<script type="application/json" id="spoken">${spokenJson}</script>
<script>${SCRIPT}</script>
</body>
</html>
`;
}

/**
 * Writes dashboard.html and spoken-summary.txt next to the morning report. With `speak`, also records the summary
 * as audio (macOS `say` when the crew calls it at the end of the night); a voice failure only skips the audio.
 */
export async function writeDashboard(runDir: string, results: readonly ItemResult[], speak?: Speak): Promise<string> {
  const spoken = spokenSummary(results);
  await writeFile(join(runDir, "spoken-summary.txt"), `${spoken}\n`);
  let voiceFile: string | undefined;
  if (speak) {
    for (const name of VOICE_FILES) await rm(join(runDir, name), { force: true });
    voiceFile = await speak(spoken, runDir).catch(() => undefined);
  } else {
    for (const name of VOICE_FILES) if (!voiceFile && await access(join(runDir, name)).then(() => true, () => false)) voiceFile = name;
  }
  const timeline = (await readFile(join(runDir, "timeline.log"), "utf8").catch(() => "")).split("\n").filter(Boolean);
  const path = join(runDir, "dashboard.html");
  await writeFile(path, formatDashboard({ date: basename(runDir), results, timeline, spoken, voiceFile }));
  return path;
}
