"use client";

import { AnimatePresence, motion } from "motion/react";
import { useState } from "react";
import { BUGS, catches, type Bug } from "@/lib/bugs";

function Curve({ good, bad }: { good: number[]; bad: number[] }) {
  const top = Math.max(...good, ...bad);
  const line = (values: number[]) => values.map((value, i) => `${(i / (values.length - 1)) * 300},${76 - (value / top) * 70}`).join(" ");
  return (
    <figure className="curve">
      <svg viewBox="0 0 300 80" role="img" aria-label="Loss over 30 steps. With zero_grad it settles at zero. Without it, it keeps swinging.">
        <line x1="0" x2="300" y1="77" y2="77" className="axis" />
        <polyline points={line(bad)} className="bad" />
        <polyline points={line(good)} className="good" />
      </svg>
      <figcaption><span className="key good" />Right code<span className="key bad" />Broken code, loss over 30 steps</figcaption>
    </figure>
  );
}

function Code({ bug }: { bug: Bug }) {
  return (
    <pre className="code" tabIndex={0} aria-label="The code, with the planted bug">
      {bug.code.map((line, i) =>
        i === bug.line ? (
          <span key={i}>
            <del>{line}</del>
            <motion.ins key={bug.id} initial={{ opacity: 0, x: -12 }} animate={{ opacity: 1, x: 0 }} transition={{ delay: 0.25 }}>{bug.broken}</motion.ins>
          </span>
        ) : (
          <span key={i}>{line}</span>
        ),
      )}
    </pre>
  );
}

function Outputs({ bug }: { bug: Bug }) {
  const good = bug.run(false);
  const bad = bug.run(true);
  return (
    <div className="scroll" tabIndex={0} role="region" aria-label="What the code returns">
      <table className="outputs">
        <thead><tr><th scope="col">Call</th><th scope="col">Right code</th><th scope="col">With the bug</th></tr></thead>
        <tbody>
          {good.rows.map(([label, value], i) => {
            const broken = bad.rows[i]![1];
            return (
              <tr key={label}>
                <th scope="row">{label}</th>
                {value === broken ? <td colSpan={2}>{value}</td> : <><td>{value}</td><td className="changed">{broken}</td></>}
              </tr>
            );
          })}
        </tbody>
      </table>
      {good.curve && bad.curve && <Curve good={good.curve} bad={bad.curve} />}
    </div>
  );
}

function Challenge({ bug, picked, onPick }: { bug: Bug; picked: number[]; onPick: (test: number) => void }) {
  const last = picked.at(-1);
  const caught = picked.some((i) => catches(bug, bug.tests[i]!));
  return (
    <div className="challenge">
      <div className="bench">
        <p className="where">{bug.where}</p>
        <h2>{bug.title}</h2>
        <Code bug={bug} />
        <Outputs bug={bug} />
      </div>
      <div className="picks">
        <h3>Which test catches it?</h3>
        {bug.tests.map((test, i) => {
          const tried = picked.includes(i);
          const works = tried && catches(bug, test);
          return (
            <button key={test.name} type="button" className={`pick ${tried ? (works ? "works" : "fooled") : ""}`} disabled={tried || caught} onClick={() => onPick(i)}>
              <span>{test.name}</span>
              <code>{test.code}</code>
              {tried && <b>{works ? "Fails on the bug. Caught!" : "Still passes. The bug gets through."}</b>}
            </button>
          );
        })}
        <div aria-live="polite">
          <AnimatePresence mode="wait">
            {last !== undefined && (
              <motion.p key={`${bug.id}-${caught}`} className="verdict" initial={{ opacity: 0, y: 10 }} animate={{ opacity: 1, y: 0 }} exit={{ opacity: 0 }}>
                {caught ? bug.lesson : "That test is green on both versions, so it can’t see this bug. Try another."}
              </motion.p>
            )}
          </AnimatePresence>
        </div>
      </div>
    </div>
  );
}

export function Lab({ only }: { only?: string }) {
  const bugs = only ? BUGS.filter((bug) => bug.id === only) : BUGS;
  const [at, setAt] = useState(0);
  const [picks, setPicks] = useState<Record<string, number[]>>({});
  const bug = bugs[at]!;
  const solved = (one: Bug) => (picks[one.id] ?? []).some((i) => catches(one, one.tests[i]!));
  const firstTry = bugs.filter((one) => solved(one) && picks[one.id]!.length === 1).length;
  const done = bugs.filter(solved).length;
  const pick = (test: number) => setPicks((now) => ({ ...now, [bug.id]: [...(now[bug.id] ?? []), test] }));

  if (only) return <Challenge bug={bug} picked={picks[bug.id] ?? []} onPick={pick} />;
  return (
    <div className="lab">
      <div className="lab-side">
        <ol className="bug-list">
          {bugs.map((one, i) => (
            <li key={one.id}>
              <button type="button" aria-current={i === at ? "step" : undefined} onClick={() => setAt(i)}>
                <i className={`lamp ${solved(one) ? "" : "missed"}`} />
                {one.title}
                {solved(one) && <span className="sr">, caught</span>}
              </button>
            </li>
          ))}
        </ol>
        <p className="score" aria-live="polite">{done === 0 ? "Pick a test to start." : `${done} of ${bugs.length} caught, ${firstTry} on the first try`}</p>
      </div>
      <AnimatePresence mode="wait" initial={false}>
        <motion.div key={bug.id} initial={{ opacity: 0, y: 16 }} animate={{ opacity: 1, y: 0 }} exit={{ opacity: 0, y: -10 }} transition={{ duration: 0.22 }}>
          <Challenge bug={bug} picked={picks[bug.id] ?? []} onPick={pick} />
          {solved(bug) && at < bugs.length - 1 && <button type="button" className="button next" onClick={() => setAt(at + 1)}>Next bug: {bugs[at + 1]!.title}</button>}
        </motion.div>
      </AnimatePresence>
    </div>
  );
}
