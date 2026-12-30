"use client";

import { useEffect, useState } from "react";

const FILES = ["nn.py", "engine.py"];
const STAGES = ["Scout", "Test", "Sabotage", "Time machine"];
const CELLS = FILES.length * STAGES.length;
const STAGE_MS = 1100;

export function CrashDemo() {
  const [done, setDone] = useState(0);
  const [state, setState] = useState<"ready" | "running" | "killed">("ready");
  const [kills, setKills] = useState(0);
  const finished = done === CELLS;

  useEffect(() => {
    if (state !== "running" || finished) return;
    const timer = setTimeout(() => setDone(done + 1), STAGE_MS);
    return () => clearTimeout(timer);
  }, [state, done, finished]);

  const start = () => {
    if (finished) {
      setDone(0);
      setKills(0);
    }
    setState("running");
  };
  const kill = () => {
    setState("killed");
    setKills(kills + 1);
  };
  const say = finished
    ? `Night finished after ${kills} ${kills === 1 ? "crash" : "crashes"}. No finished stage ran twice.`
    : state === "killed"
      ? `Killed during ${STAGES[done % STAGES.length]!.toLowerCase()}. ${done} finished ${done === 1 ? "stage is" : "stages are"} safe on disk.`
      : state === "running"
        ? "Working. Kill it whenever you like."
        : "This is a simulation of the real thing, which a test does with an actual kill -9.";
  return (
    <div className="crash">
      <table>
        <thead><tr><th scope="col">File</th>{STAGES.map((stage) => <th key={stage} scope="col">{stage}</th>)}</tr></thead>
        <tbody>
          {FILES.map((file, row) => (
            <tr key={file}>
              <th scope="row">{file}</th>
              {STAGES.map((stage, column) => {
                const cell = row * STAGES.length + column;
                const look = cell < done ? "saved" : cell === done && state !== "ready" ? state : "waiting";
                return <td key={stage}><span className={`step ${look}`}><i className="sr">{look}</i></span></td>;
              })}
            </tr>
          ))}
        </tbody>
      </table>
      <p aria-live="polite">{say}</p>
      {state === "running" && !finished
        ? <button type="button" className="button danger" onClick={kill}>kill -9</button>
        : <button type="button" className="button" onClick={start}>{finished ? "Run it again" : state === "killed" ? "Start it again" : "Start a night"}</button>}
    </div>
  );
}
