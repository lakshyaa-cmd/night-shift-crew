"use client";

import { AnimatePresence, motion } from "motion/react";
import Link from "next/link";
import { useMemo, useState } from "react";
import { day, money, percent, plural, shortRepo } from "@/lib/format";
import type { FileResult, Night, Totals } from "@/lib/types";

export type NightCard = Pick<Night, "id" | "date" | "started" | "repo" | "kind" | "files" | "totals">;
type Entry = FileResult & { night: string; repo: string };
type Sort = "caught" | "after" | "cost";

const ALL = "All nights";
const PYTHON = "Python only";
const FIRST_ROWS = 12;
const PLOT = { left: 44, top: 12, width: 640, height: 320 };
const x = (value: number) => PLOT.left + (value / 100) * PLOT.width;
const y = (value: number) => PLOT.top + PLOT.height - (value / 100) * PLOT.height;

function Scatter({ entries }: { entries: Entry[] }) {
  const [over, setOver] = useState<Entry | null>(null);
  const dots = entries.filter((entry) => entry.after !== null && entry.planted > 0);
  const score = (entry: Entry) => percent(entry.caught, entry.planted);
  const fooled = dots.filter((entry) => entry.after! >= 90 && score(entry) < 80).length;
  return (
    <figure className="cell chart">
      <h2>High coverage doesn’t mean the tests catch bugs</h2>
      <p>{fooled > 0 ? `${plural(fooled, "file")} below reached 90% coverage or more, yet the tests missed over a fifth of the planted bugs.` : "Each dot is one file with new tests."}</p>
      <div className="plot">
        <svg viewBox="0 0 700 372" role="group" aria-label={`${dots.length} files by line coverage and share of planted bugs caught. The same numbers are in the table below.`}>
          {[0, 25, 50, 75, 100].map((tick) => (
            <g key={tick}>
              <line className="grid" x1={x(0)} x2={x(100)} y1={y(tick)} y2={y(tick)} />
              <text x={x(0) - 8} y={y(tick) + 4} textAnchor="end">{tick}%</text>
              <text className="tick-x" x={x(tick)} y={y(0) + 20} textAnchor="middle">{tick}%</text>
            </g>
          ))}
          <text x={x(50)} y={y(0) + 38} textAnchor="middle" className="axis-name">Lines covered by the new tests</text>
          <AnimatePresence>
            {dots.map((entry) => (
              <motion.circle
                key={entry.night + entry.file}
                cx={x(entry.after!)}
                cy={y(score(entry))}
                initial={{ r: 0 }}
                animate={{ r: over === entry ? 9 : 6 }}
                exit={{ r: 0 }}
                transition={{ type: "spring", stiffness: 260, damping: 22 }}
              />
            ))}
          </AnimatePresence>
          {dots.map((entry) => (
            <circle
              key={entry.night + entry.file}
              className="hit"
              cx={x(entry.after!)}
              cy={y(score(entry))}
              r={14}
              tabIndex={0}
              role="img"
              aria-label={`${entry.file}: ${entry.after}% covered, ${entry.caught} of ${entry.planted} planted bugs caught`}
              onPointerEnter={() => setOver(entry)}
              onPointerLeave={() => setOver(null)}
              onFocus={() => setOver(entry)}
              onBlur={() => setOver(null)}
            />
          ))}
        </svg>
        {over && (
          <div className={`tip ${over.after! > 60 ? "left" : ""}`} style={{ left: `${(x(over.after!) / 700) * 100}%`, top: `${(y(score(over)) / 372) * 100}%` }} aria-hidden>
            <strong>{over.file.split("/").at(-1)}</strong>
            <span>{over.caught} of {over.planted} planted bugs caught</span>
            <span>{over.after}% of lines covered</span>
          </div>
        )}
      </div>
      <figcaption>Up: share of planted bugs caught. Right: line coverage.{entries.length > dots.length && ` ${plural(entries.length - dots.length, "file")} without a score left out.`}</figcaption>
    </figure>
  );
}

export function Meter({ part, whole }: { part: number; whole: number }) {
  if (!whole) return <span className="none">None</span>;
  return (
    <span className="meter">
      <span className="track"><span className="grow" style={{ width: `${(part / whole) * 100}%` }} /></span>
      <span className="num">{part}/{whole}</span>
    </span>
  );
}

function NightList({ nights }: { nights: NightCard[] }) {
  return (
    <ul className="night-list">
      <AnimatePresence initial={false}>
        {nights.map((night) => (
          <motion.li key={night.id} layout initial={{ opacity: 0 }} animate={{ opacity: 1 }} exit={{ opacity: 0 }}>
            <Link href={`/nights/${night.id}`}>
              <span className="night-name"><strong>{shortRepo(night.repo)}</strong><small>{day(night.date)}, {night.started}. {night.kind}</small></span>
              <span className="night-files">{plural(night.totals.tests, "test")} for {night.totals.tested} of {plural(night.totals.files, "file")}</span>
              <Meter part={night.totals.caught} whole={night.totals.planted} />
              <span className="num">{money(night.totals.cost)}</span>
            </Link>
          </motion.li>
        ))}
      </AnimatePresence>
    </ul>
  );
}

function FileTable({ entries }: { entries: Entry[] }) {
  const [sort, setSort] = useState<Sort>("caught");
  const [all, setAll] = useState(false);
  const value: Record<Sort, (entry: Entry) => number> = {
    caught: (entry) => (entry.planted ? entry.caught / entry.planted : -1),
    after: (entry) => entry.after ?? -1,
    cost: (entry) => entry.cost,
  };
  const sorted = [...entries].sort((a, b) => value[sort](b) - value[sort](a));
  const head = (key: Sort, name: string) => (
    <th scope="col" aria-sort={sort === key ? "descending" : "none"}><button type="button" onClick={() => setSort(key)}>{name}<i aria-hidden>{sort === key ? "↓" : ""}</i></button></th>
  );
  return (
    <section className="cell">
      <h2>Every file</h2>
      <div className="scroll" tabIndex={0} role="region" aria-label="Every file">
        <table className="files">
          <thead><tr><th scope="col">File</th>{head("after", "Coverage from new tests")}{head("caught", "Planted bugs caught")}{head("cost", "Cost")}</tr></thead>
          <tbody>
            {(all ? sorted : sorted.slice(0, FIRST_ROWS)).map((entry) => (
              <tr key={entry.night + entry.file}>
                <th scope="row"><Link href={`/nights/${entry.night}`}>{entry.file}</Link><small>{entry.repo}</small></th>
                <td data-label="Coverage" className="num">{entry.after === null ? "No tests kept" : `${entry.after}%`}</td>
                <td data-label="Bugs caught"><Meter part={entry.caught} whole={entry.planted} /></td>
                <td data-label="Cost" className="num">{money(entry.cost)}</td>
              </tr>
            ))}
          </tbody>
        </table>
      </div>
      {sorted.length > FIRST_ROWS && <button type="button" className="button quiet" onClick={() => setAll(!all)}>{all ? "Show fewer" : `Show all ${sorted.length} files`}</button>}
    </section>
  );
}

function add(nights: NightCard[], key: keyof Totals): number {
  return nights.reduce((total, night) => total + night.totals[key], 0);
}

export function NightsDashboard({ nights }: { nights: NightCard[] }) {
  const filters = useMemo(() => [ALL, PYTHON, ...new Set(nights.map((night) => night.repo))], [nights]);
  const [filter, setFilter] = useState(ALL);
  const shown = nights.filter((night) => filter === ALL || night.repo === filter || (filter === PYTHON && night.kind === "Python and ML"));
  const entries = shown.flatMap((night) => night.files.map((file) => ({ ...file, night: night.id, repo: night.repo })));
  const [caught, planted, mlPlanted] = [add(shown, "caught"), add(shown, "planted"), add(shown, "mlPlanted")];
  const facts = [
    ["Files with new tests", `${add(shown, "tested")} of ${add(shown, "files")}`, ""],
    ["Tests kept", String(add(shown, "tests")), "Each passed three runs in a row"],
    ["Planted bugs caught", `${percent(caught, planted)}%`, `${caught} of ${planted}${mlPlanted ? `, with ${add(shown, "mlCaught")} of ${plural(mlPlanted, "ML bug")}` : ""}`],
    ["Real past bugs caught", `${add(shown, "pastCaught")} of ${add(shown, "pastChecked")}`, add(shown, "pastNotRun") ? `${add(shown, "pastNotRun")} more could not run` : ""],
    ["Model spend", money(add(shown, "cost")), ""],
  ] as const;
  return (
    <>
      <div className="cell"><div className="filters" role="group" aria-label="Show nights from">
        {filters.map((one) => (
          <button key={one} type="button" aria-pressed={filter === one} onClick={() => setFilter(one)}>
            {filter === one && <motion.span layoutId="filter" className="pill" transition={{ type: "spring", stiffness: 400, damping: 34 }} />}
            <span>{shortRepo(one)}</span>
          </button>
        ))}
      </div></div>
      <dl className="facts">
        {facts.map(([name, value, note]) => (
          <div key={name}><dt>{name}</dt><dd><motion.b key={value} initial={{ opacity: 0, y: 8 }} animate={{ opacity: 1, y: 0 }}>{value}</motion.b>{note && <small>{note}</small>}</dd></div>
        ))}
      </dl>
      <NightList nights={shown} />
      <Scatter entries={entries} />
      <FileTable entries={entries} />
    </>
  );
}
