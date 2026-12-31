import Link from "next/link";
import { BugChip, CrewChip, DotNumber, TestChip } from "@/components/Art";
import { Lab } from "@/components/Lab";
import { Pipeline } from "@/components/Pipeline";
import { REPO, Shell } from "@/components/Shell";
import { TickField } from "@/components/TickField";
import { readBenchmark, score } from "@/lib/benchmark";
import { day, percent, plural, shortRepo } from "@/lib/format";
import { readNights, sum } from "@/lib/nights";

export default function Home() {
  const nights = readNights();
  const totals = sum(nights.filter((night) => night.kind === "Python and ML").flatMap((night) => night.files));
  const benchmark = readBenchmark();
  const learned = score(benchmark.files);
  return (
    <Shell theme="night">
      <section className="hero">
        <TickField />
        <div className="wrap">
          <Link className="pill" href="/nights">{totals.caught} of {totals.planted} planted bugs caught</Link>
          <h1 className="glow">AI that writes your ML tests, <em>then tries to break them</em></h1>
          <p>It works on your Python code overnight, plants bugs to see if its own tests notice, and leaves you a report by morning.</p>
          <div className="actions"><Link className="button light" href="/lab">Try the bug lab</Link><Link className="button dark" href="/nights">See real nights</Link></div>
        </div>
      </section>

      <section className="night seam">
        <div className="wrap frame">
          <div className="grid-2">
            <div className="cell lead">
              <span className="tag">What it does</span>
              <h2 className="two-tone">Passing tests prove little. <span>So the crew breaks the code on purpose and checks which tests notice.</span></h2>
              <div className="actions"><Link className="button light" href="/how-it-works">How it works</Link><a className="button dark" href={REPO}>Read the code</a></div>
            </div>
            <div className="cell dots"><CrewChip /></div>
          </div>
          <div className="grid-3 cards">
            <div className="cell"><TestChip /><h3>Writes the tests</h3><p>A test file is kept only if it passes three runs in a row.</p></div>
            <div className="cell"><BugChip /><h3>Plants silent ML bugs</h3><p>A wrong axis, a sum for a mean, a model left in training mode.</p></div>
            <div className="cell"><DotNumber value={totals.caught} /><h3>Keeps an honest score</h3><p>{totals.caught} of {totals.planted} planted bugs caught on Python code, but only {totals.mlCaught} of the {plural(totals.mlPlanted, "ML bug")}.</p></div>
          </div>
        </div>
      </section>

      <section className="morning">
        <div className="wrap center-head">
          <h2>Six small jobs, one after another. <em>Then you wake up.</em></h2>
          <p>Pick a stage to see what it did on a real file.</p>
        </div>
        <div className="wrap"><Pipeline /></div>
      </section>

      <section className="night">
        <div className="wrap frame">
          <div className="cell section-head"><span className="tag">Try it</span><h2 className="two-tone">ML bugs don’t crash. <span>One character changed here, and the shape is still right. Pick the test that notices.</span></h2></div>
          <div className="cell"><Lab only="axis" /><p className="more"><Link href="/lab">Try the other five bugs</Link></p></div>
        </div>
      </section>

      <section className="night">
        <div className="wrap frame grid-2">
          <div className="cell story"><h2>It learns from <em>the bugs it missed</em></h2></div>
          <div className="cell story">
            <p>The crew shows the model some of the bugs its tests missed, then scores the new tests on bugs it was never shown.</p>
            <p>On {benchmark.files.length} files from repos it wasn’t tuned on, tests went from catching {percent(learned.before, learned.planted)}% of those hidden bugs to {percent(Math.min(...learned.after), learned.planted)}% in one run and {percent(Math.max(...learned.after), learned.planted)}% in another.</p>
            <p><Link href="/benchmark">See the benchmark</Link></p>
          </div>
        </div>
      </section>

      <section className="morning">
        <div className="wrap frame">
          <div className="grid-2">
            <div className="cell story"><h2>The report said 0 of 39. <em>The number was wrong.</em></h2></div>
            <div className="cell story">
              <p>After an early night, the crew’s tests had caught 0 of 39 real past bugs. That looked like a weak agent. In fact none of the 39 replays had run: the old code had no test setup, and a crash was counted as a miss.</p>
              <p>Now “could not run” is always reported apart from “missed”. Tests that fail or never import the file get no score at all, and the crew only plants bugs that change the code.</p>
            </div>
          </div>
          <ul className="night-cards">
            {nights.slice(0, 4).map((night) => (
              <li key={night.id}><Link href={`/nights/${night.id}`}><small>{day(night.date)}, {night.started}</small><strong>{shortRepo(night.repo)}</strong><span>{night.totals.caught} of {night.totals.planted} caught</span><small>{night.kind}</small></Link></li>
            ))}
          </ul>
        </div>
      </section>

      <section className="closing">
        <TickField />
        <div className="wrap">
          <h2 className="glow">Run it on <em>your repo</em> tonight</h2>
          <pre className="code" tabIndex={0} aria-label="Command">{"nightcrew run https://github.com/karpathy/micrograd \\\n  --with torch --max-files 2 --budget 0.30"}</pre>
          <p>You need Python 3.11 or newer, a Gemini API key, and a repo with some passing pytest tests.</p>
          <a className="button dark" href={`${REPO}#setup`}>Set it up from GitHub</a>
        </div>
      </section>
    </Shell>
  );
}
