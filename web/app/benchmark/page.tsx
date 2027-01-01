import type { Metadata } from "next";
import { Meter } from "@/components/NightsDashboard";
import { PageHead, Shell } from "@/components/Shell";
import { readBenchmark, score } from "@/lib/benchmark";
import { day, percent, plural, shortRepo } from "@/lib/format";

export const metadata: Metadata = { title: "Benchmark", description: "Does the crew write better tests after seeing which bugs it missed? Scores before and after, on bugs it was never shown." };

const RULES = [
  ["The score uses hidden bugs", "Each file’s possible bugs are split in two. The model sees only misses from the practice half. Every score here comes from the other half."],
  ["Files were picked by a rule", "From each repo, up to four files with the most possible ML bugs that can be imported and are small enough to send whole. The list was fixed before any score was known."],
  ["The same start, two runs", "Both runs of lessons began from the same first tests, and lessons only add tests. Where the runs differ, that’s the luck in the model’s answers."],
  ["Copied math doesn’t count", "A test that repeats the code’s own math would pass even if the code were wrong. Those tests were found in four files after the first results and left out, which lowered the scores by about two points. The crew now rejects them."],
  ["Some bugs can’t be caught", "A few planted bugs don’t change what the code does. No test could notice those, so 100% isn’t possible."],
  ["One small model", "All of this is one cheap model on one laptop. Another model or another choice of files would score differently."],
] as const;

/** Before and after on one bar. The gain drawn is the smaller of the two runs. */
function Gain({ planted, before, after }: { planted: number; before: number; after: number[] }) {
  return (
    <span className="track gain" aria-hidden>
      <span style={{ width: `${percent(before, planted)}%` }} />
      <span style={{ width: `${percent(Math.min(...after) - before, planted)}%` }} />
    </span>
  );
}

export default function BenchmarkPage() {
  const { date, model, requests, files } = readBenchmark();
  const total = score(files);
  const repos = [...new Set(files.map((file) => file.repo))]
    .map((repo) => ({ repo, files: files.filter((file) => file.repo === repo) }))
    .map((entry) => ({ ...entry, total: score(entry.files) }));
  const low = Math.min(...total.after);
  const high = Math.max(...total.after);
  return (
    <Shell theme="morning" page="/benchmark">
      <PageHead title={<>Does it learn <em>from its misses?</em></>}>
        <p>Yes, though it still misses about half. After lessons, tests caught {percent(low, total.planted)}% to {percent(high, total.planted)}% of hidden bugs, up from {percent(total.before, total.planted)}%. This is {files.length} files in {repos.length} open source ML repos the crew wasn’t tuned on.</p>
      </PageHead>
      <div className="wrap frame">
        <dl className="facts">
          <div><dt>Before lessons</dt><dd><b>{total.before} of {total.planted}</b><small>Hidden bugs caught</small></dd></div>
          <div><dt>After lessons</dt><dd><b>{low} to {high}</b><small>Of the same {total.planted}, in two runs</small></dd></div>
          <div><dt>ML bugs</dt><dd><b>{total.mlBefore} → {Math.min(...total.mlAfter)}</b><small>Of {total.mlPlanted}. The better run caught {Math.max(...total.mlAfter)}</small></dd></div>
          <div><dt>Files that improved</dt><dd><b>{total.better} of {total.files}</b><small>{total.tested - total.better - total.worse} stayed the same{total.worse > 0 && `, ${total.worse} got worse`}{total.files > total.tested && `, ${total.files - total.tested} never got working tests`}</small></dd></div>
          <div><dt>Model requests</dt><dd><b>{requests}</b><small>{model}, {day(date)}</small></dd></div>
        </dl>

        <section className="cell">
          <h2>Repo by repo</h2>
          <p className="legend"><span><i className="was" />Caught before lessons</span><span><i className="now" />Gained after, in the weaker run</span></p>
          <ul className="repos">
            {repos.map(({ repo, total: one }) => (
              <li key={repo}>
                <a href={`https://github.com/${repo}`}>{shortRepo(repo)}</a>
                {one.tested > 0 ? <><Gain {...one} /><span className="num">{one.before} → {Math.min(...one.after)} of {one.planted}</span></> : <span className="none">No working tests</span>}
              </li>
            ))}
          </ul>
        </section>

        <section className="cell">
          <h2>File by file</h2>
          <div className="scroll" tabIndex={0} role="region" aria-label="File by file">
            <table className="files">
              <thead><tr><th scope="col">File</th><th scope="col">Before</th><th scope="col">After, first run</th><th scope="col">After, second run</th><th scope="col">ML bugs</th></tr></thead>
              <tbody>
                {files.map((file) => (
                  <tr key={file.repo + file.file}>
                    <th scope="row">{file.file.split("/").at(-1)}<small>{shortRepo(file.repo)}</small></th>
                    {file.before === null ? <td data-label="Result" colSpan={4} className="none">No working tests after three tries</td> : (
                      <>
                        <td data-label="Before"><Meter part={file.before} whole={file.planted} /></td>
                        <td data-label="After, first run"><Meter part={file.after[0]!} whole={file.planted} /></td>
                        <td data-label="After, second run"><Meter part={file.after[1]!} whole={file.planted} /></td>
                        <td data-label="ML bugs" className="num">{file.mlPlanted ? `${file.mlBefore} → ${file.mlAfter[0]}, ${file.mlAfter[1]} of ${file.mlPlanted}` : "None planted"}</td>
                      </>
                    )}
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        </section>

        <section>
          <div className="cell section-head"><h2>How to read <em>these numbers</em></h2></div>
          <dl className="choices">{RULES.map(([name, text]) => <div key={name} className="cell"><dt>{name}</dt><dd>{text}</dd></div>)}</dl>
        </section>
      </div>
    </Shell>
  );
}
