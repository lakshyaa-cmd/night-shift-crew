import type { Metadata } from "next";
import Link from "next/link";
import { notFound } from "next/navigation";
import { Meter } from "@/components/NightsDashboard";
import { ReadAloud } from "@/components/ReadAloud";
import { Replay } from "@/components/Replay";
import { PageHead, Shell } from "@/components/Shell";
import { day, money, percent, plural, shortRepo, spoken } from "@/lib/format";
import { readNights } from "@/lib/nights";
import type { FileResult } from "@/lib/types";

type Props = { params: Promise<{ id: string }> };
export const dynamicParams = false;
export const generateStaticParams = () => readNights().map(({ id }) => ({ id }));

const find = async (params: Props["params"]) => {
  const { id } = await params;
  return readNights().find((night) => night.id === id) ?? notFound();
};

export async function generateMetadata({ params }: Props): Promise<Metadata> {
  const night = await find(params);
  return { title: `${shortRepo(night.repo)}, ${day(night.date)}`, description: spoken(night) };
}

function PastBugs({ file }: { file: FileResult }) {
  if (!file.pastChecked && !file.pastNotRun) return <span className="none">None</span>;
  return <>{file.pastCaught}/{file.pastChecked}{file.pastNotRun > 0 && <small>{file.pastNotRun} could not run</small>}</>;
}

export default async function Report({ params }: Props) {
  const night = await find(params);
  const { totals, files } = night;
  const suspected = files.flatMap((file) => file.suspected.map((note) => ({ file: file.file, note })));
  const troubled = files.filter((file) => file.problem);
  return (
    <Shell theme="morning" page="/nights">
      <article>
        <PageHead title={<>{shortRepo(night.repo)}: <em>{percent(totals.caught, totals.planted)}% of planted bugs caught</em></>}>
          <p>{day(night.date)}, {night.started}. <a href={night.url}>{night.repo}</a>. {night.kind}.</p>
          <div className="actions"><ReadAloud text={spoken(night)} /><Link className="button dark" href="/nights">All nights</Link></div>
        </PageHead>
        <div className="wrap frame">
        <dl className="facts">
          <div><dt>Files with new tests</dt><dd><b>{totals.tested} of {totals.files}</b></dd></div>
          <div><dt>Tests kept</dt><dd><b>{totals.tests}</b><small>Each passed three runs in a row</small></dd></div>
          <div><dt>Planted bugs caught</dt><dd><b>{totals.caught} of {totals.planted}</b>{totals.mlPlanted > 0 && <small>{totals.mlCaught} of {plural(totals.mlPlanted, "ML bug")}</small>}</dd></div>
          <div><dt>Real past bugs caught</dt><dd><b>{totals.pastCaught} of {totals.pastChecked}</b>{totals.pastNotRun > 0 && <small>{totals.pastNotRun} more could not run</small>}</dd></div>
          <div><dt>Model spend</dt><dd><b>{money(totals.cost)}</b></dd></div>
        </dl>
        <div className="cell dots"><Replay events={night.events} />{night.correction && <p className="correction"><strong>Corrected later:</strong> {night.correction}</p>}</div>
        {suspected.length > 0 && (
          <section className="cell notes">
            <h2>Needs your attention</h2>
            <p>The model suspects {suspected.length === 1 ? "this" : "these"}. {suspected.length === 1 ? "It isn’t" : "They aren’t"} confirmed, so check by hand.</p>
            <ul>{suspected.map(({ file, note }) => <li key={file + note}><code>{file}</code><span>{note}</span></li>)}</ul>
          </section>
        )}
        <section className="cell">
          <h2>File by file</h2>
          <div className="scroll" tabIndex={0} role="region" aria-label="File by file">
            <table className="files">
              <thead><tr><th scope="col">File</th><th scope="col">Coverage before</th><th scope="col">From new tests</th><th scope="col">Tests</th><th scope="col">Planted bugs caught</th><th scope="col">Past bugs caught</th><th scope="col">Cost</th></tr></thead>
              <tbody>
                {files.map((file) => (
                  <tr key={file.file}>
                    <th scope="row">{file.file}</th>
                    <td data-label="Coverage before" className="num">{file.before}%</td>
                    <td data-label="From new tests" className="num">{file.after === null ? "No tests kept" : `${file.after}%`}</td>
                    <td data-label="Tests" className="num">{file.tests ?? 0}</td>
                    <td data-label="Planted bugs caught"><Meter part={file.caught} whole={file.planted} />{file.mlPlanted > 0 && <small>{file.mlCaught} of {plural(file.mlPlanted, "ML bug")}</small>}</td>
                    <td data-label="Past bugs caught" className="num"><PastBugs file={file} /></td>
                    <td data-label="Cost" className="num">{money(file.cost)}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        </section>
        {troubled.length > 0 && (
          <section className="cell notes">
            <h2>What went wrong</h2>
            <ul>{troubled.map((file) => <li key={file.file}><code>{file.file}</code><span>{file.problem}</span></li>)}</ul>
          </section>
        )}
        </div>
      </article>
    </Shell>
  );
}
