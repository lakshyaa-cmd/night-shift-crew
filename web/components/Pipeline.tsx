"use client";

import { motion } from "motion/react";
import { useState } from "react";
import { Icon, type IconName } from "./Icon";

/** The sheets show micrograd/engine.py as the crew tested it on December 31, 2026. Learn came later, so its sheet is from the benchmark. */
const STAGES: { icon: IconName; name: string; text: string; sheet: [string, string][] }[] = [
  { icon: "scout", name: "Scout", text: "Runs the repo’s own tests and picks the file with the most untested lines.", sheet: [["File", "engine.py"], ["Covered", "96.92%"], ["Never run", "2 lines"]] },
  { icon: "test", name: "Tester", text: "Asks the model for tests, runs them three times, and sends failures back for repair.", sheet: [["Tests kept", "9"], ["Runs", "3 of 3 green"], ["Repairs", "0"]] },
  { icon: "learn", name: "Learn", text: "Shows the model some of the bugs its tests missed, and adds new tests only if they catch more.", sheet: [["File", "james_stein.py"], ["Before", "3 of 20"], ["After", "9 of 20"]] },
  { icon: "sabotage", name: "Saboteur", text: "Plants one bug at a time in the code and checks if a test fails.", sheet: [["Planted", "20"], ["Caught", "18"], ["Missed", "2"]] },
  { icon: "time", name: "Time machine", text: "Replays real past bugs from the repo’s git history.", sheet: [["Commit", "9fd9cc0"], ["Before the fix", "Tests fail"], ["After it", "Tests pass"]] },
  { icon: "report", name: "Reporter", text: "Leaves a morning report with what passed, what slipped through, and the cost.", sheet: [["Tests", "9"], ["Score", "18/20"], ["Cost", "Half a cent"]] },
];
const COLUMNS = [50, 150, 250, 350, 450, 550];

export function Pipeline() {
  const [active, setActive] = useState(3);
  return (
    <>
      <div className="crew">
        <div className="crew-tiles">
          {STAGES.map((stage, i) => (
            <button key={stage.name} type="button" aria-label={stage.name} aria-pressed={i === active} onClick={() => setActive(i)}><Icon name={stage.icon} /></button>
          ))}
        </div>
        <svg viewBox="0 0 600 130" aria-hidden>
          {COLUMNS.map((x, i) => {
            const into = 300 + (i - 2.5) * 5;
            const turn = Math.sign(into - x) * 14;
            return <path key={x} className={i === active ? "wire live" : "wire"} d={turn ? `M${x} 0v46q0 14 ${turn} 14H${into - turn}q${turn} 0 ${turn} 14V130` : `M${x} 0V130`} />;
          })}
        </svg>
      </div>
      <div className="grid-3 frame">
        <div className="cell pipeline-words">
          <h3>One night, <em>six jobs</em></h3>
          <p>These sheets are from a real run on micrograd, Andrej Karpathy’s autograd engine. Learn is newer, so its sheet is from the benchmark.</p>
        </div>
        <div className="cell dots sheets" aria-hidden>
          {STAGES.map((stage, i) => {
            const depth = i - active;
            return (
              <motion.div
                key={stage.name}
                className={depth === 0 ? "sheet" : "sheet back"}
                style={{ skewY: 28, zIndex: STAGES.length - Math.abs(depth) - (depth < 0 ? 0.5 : 0) }}
                animate={{ x: depth * 26, y: 20 - depth * 62 }}
                transition={{ type: "spring", stiffness: 170, damping: 22 }}
              >
                <i><Icon name={stage.icon} /></i>
                <strong>{stage.name}</strong>
                {stage.sheet.map(([name, value]) => <span key={name}>{name}<b>{value}</b></span>)}
              </motion.div>
            );
          })}
        </div>
        <ol className="cell stage-list">
          {STAGES.map((stage, i) => (
            <li key={stage.name} className={i === active ? "active" : ""}>
              <button type="button" aria-expanded={i === active} onClick={() => setActive(i)}>{stage.name}</button>
              {i === active && (
                <motion.div initial={{ height: 0, opacity: 0 }} animate={{ height: "auto", opacity: 1 }}>
                  <p>{stage.text}</p>
                  <p className="sr">{stage.sheet.map((row) => row.join(": ")).join(". ")}</p>
                </motion.div>
              )}
            </li>
          ))}
        </ol>
      </div>
    </>
  );
}
