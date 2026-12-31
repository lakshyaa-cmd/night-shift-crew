"use client";

import { motion, useInView, useScroll, useSpring } from "motion/react";
import { Fragment, useRef, type CSSProperties, type ReactNode } from "react";

/** Real totals: micrograd, tested on December 31, 2026. Which squares are red is only illustrative. */
const FILES = [
  { name: "engine.py", lines: 65, missed: [23, 47], note: "2 lines never run" },
  { name: "nn.py", lines: 42, missed: null, note: "42 lines never run" },
];
const MISSED_BUGS = [7, 14];
const count = (length: number) => Array.from({ length }, (_, i) => i);
/** Seconds before a part of the scene starts to move. The keyframes are in pages.css. */
const after = (seconds: number) => ({ "--after": `${seconds.toFixed(2)}s` }) as CSSProperties;

const STEPS: { name: string; text: string; scene: ReactNode }[] = [
  {
    name: "Scout finds a weak file",
    text: "It runs the repo’s own tests once with coverage, then picks the file with the most untested lines. Files that can’t be imported here are skipped before any money is spent.",
    scene: (
      <div className="scene-scan">
        {FILES.map((file, f) => (
          <div key={file.name}>
            <p>{file.name}<small>{file.note}</small></p>
            <div className="lines" aria-hidden>
              {count(file.lines).map((i) => <i key={i} className={!file.missed || file.missed.includes(i) ? "bad" : ""} style={after(f * 0.9 + (i / file.lines) * 0.8)} />)}
              <b className="beam" style={after(f * 0.9)} />
            </div>
          </div>
        ))}
      </div>
    ),
  },
  {
    name: "Tester writes the tests",
    text: "The model gets the file, an example of the repo’s own style, and rules for ML code: fixed seeds, tolerances, arrays whose sides differ. The tests must pass three runs in a row. Failures go back for repair, twice at most.",
    scene: (
      <ol className="scene-runs">
        {["First run", "Second run", "Third run"].map((run, r) => (
          <li key={run}>
            {run}
            <span aria-hidden>{count(9).map((i) => <svg key={i} className="pop" style={after(r * 0.75 + i * 0.07)} viewBox="0 0 16 16"><path d="m3 8.500 3.500 3.500L13 4.500" /></svg>)}</span>
            <small className="pop" style={after(r * 0.75 + 0.65)}>9 passed</small>
          </li>
        ))}
      </ol>
    ),
  },
  {
    name: "Learn goes over the misses",
    text: "This step is newer than the run on this page, so the squares are from the benchmark. The model sees some bugs its tests missed, one function or class at a time, and writes more tests. They stay only if they catch more. The score uses bugs it was never shown.",
    scene: (
      <div className="scene-bugs">
        {([["Before", 3, 0], ["After", 9, 1.4]] as const).map(([when, caught, start]) => (
          <Fragment key={when}>
            <div aria-hidden>{count(20).map((i) => <i key={i} className={i < caught ? "" : "missed"} style={after(start + i * 0.05)} />)}</div>
            <p className="pop" style={after(start + 1)}>{when} lessons: {caught} of 20 hidden bugs caught in james_stein.py</p>
          </Fragment>
        ))}
      </div>
    ),
  },
  {
    name: "Saboteur plants bugs",
    text: "It edits the code’s syntax tree, one bug at a time, and runs the new tests. If a test fails, the bug was caught. In ML code it plants the silent kind: a wrong axis, a missing eval(), test data in the scaler.",
    scene: (
      <div className="scene-bugs">
        <div aria-hidden>{count(20).map((i) => <i key={i} className={MISSED_BUGS.includes(i) ? "missed" : ""} style={after(i * 0.11)} />)}</div>
        <p className="pop" style={after(2.5)}>18 of 20 caught. The repo’s own tests caught 17.</p>
      </div>
    ),
  },
  {
    name: "Time machine replays real bugs",
    text: "It checks out the code just before and just after each past bug fix, and runs the new tests on both. Only a test that fails before the fix and passes after it counts.",
    scene: (
      <div className="scene-time">
        <div className="history" aria-hidden><i /><i /><i /><b /></div>
        <div className="pop" style={after(1)}><small>Before commit 9fd9cc0</small><strong className="trouble">Tests fail</strong><span>Gradients flowed back in the wrong order</span></div>
        <div className="pop" style={after(2)}><small>At commit 9fd9cc0</small><strong>Tests pass</strong><span>“fix a bug, end up in a much better spot”</span></div>
      </div>
    ),
  },
  {
    name: "Reporter writes the morning report",
    text: "What was tested, what got through, what the model thinks is broken, and what it cost. Each file’s tests wait on their own branch. Nothing is pushed.",
    scene: (
      <div className="scene-report morning">
        <strong>micrograd/engine.py</strong>
        <dl>
          {[["Tests kept", "9"], ["Planted bugs caught", "18/20"], ["Past bugs caught", "1/1"], ["Cost", "Half a cent"]].map(([name, value], i) => (
            <div key={name} className="pop" style={after(0.6 + i * 0.25)}><dt>{name}</dt><dd>{value}</dd></div>
          ))}
        </dl>
      </div>
    ),
  },
];

function Step({ name, text, scene }: (typeof STEPS)[number]) {
  const row = useRef<HTMLLIElement>(null);
  const playing = useInView(row, { once: true, amount: 0.5 });
  return (
    <li ref={row} className={playing ? "grid-2 play" : "grid-2"}>
      <div className="cell"><h2>{name}</h2><p>{text}</p></div>
      <div className="cell dots"><div className="scene">{scene}</div></div>
    </li>
  );
}

export function Walkthrough() {
  const list = useRef<HTMLOListElement>(null);
  const { scrollYProgress } = useScroll({ target: list, offset: ["start 60%", "end 60%"] });
  const scaleY = useSpring(scrollYProgress, { stiffness: 140, damping: 28 });
  return (
    <div className="walk">
      <motion.span className="thread" style={{ scaleY }} aria-hidden />
      <ol ref={list}>{STEPS.map((step) => <Step key={step.name} {...step} />)}</ol>
    </div>
  );
}
