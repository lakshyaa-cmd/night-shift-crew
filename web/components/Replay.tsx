"use client";

import { useEffect, useState } from "react";
import type { NightEvent } from "@/lib/types";

const REPLAY_SECONDS = 24;
const LINES = 7;

export function Replay({ events }: { events: NightEvent[] }) {
  const [at, setAt] = useState(events.length - 1);
  const [playing, setPlaying] = useState(false);
  const last = events.length - 1;

  useEffect(() => {
    if (!playing) return;
    const pace = Math.min((REPLAY_SECONDS * 1000) / events.length, 900);
    const timer = setInterval(() => setAt((now) => Math.min(now + 1, last)), pace);
    return () => clearInterval(timer);
  }, [playing, events.length, last]);
  useEffect(() => {
    if (at === last) setPlaying(false);
  }, [at, last]);

  const toggle = () => {
    if (!playing && at === last) setAt(0);
    setPlaying(!playing);
  };
  const shown = events.slice(Math.max(0, at - LINES + 1), at + 1);
  return (
    <section className="replay night" aria-labelledby="replay-title">
      <div className="replay-top">
        <h2 id="replay-title">Replay the night</h2>
        <time>{events[at]!.clock}</time>
      </div>
      <ol>
        {shown.map((event, i) => (
          <li key={at - shown.length + i} className={event.note.includes("failed") || event.note.includes("gave up") ? "trouble" : ""}>
            <time>{event.clock}</time><b>{event.stage}</b>
            <span>{event.file && <em>{event.file.split("/").at(-1)}</em>}{event.note}</span>
          </li>
        ))}
      </ol>
      <div className="replay-controls">
        <button type="button" className="button" onClick={toggle}>{playing ? "Pause" : at === last ? "Play from the start" : "Play"}</button>
        <input type="range" min={0} max={last} value={at} aria-label="Point in the night" aria-valuetext={`${events[at]!.clock}, ${events[at]!.stage}`} onChange={(event) => { setPlaying(false); setAt(Number(event.target.value)); }} />
      </div>
    </section>
  );
}
