import type { Metadata } from "next";
import { NightsDashboard } from "@/components/NightsDashboard";
import { PageHead, Shell } from "@/components/Shell";
import { readNights } from "@/lib/nights";

export const metadata: Metadata = { title: "Nights", description: "Results from every night the crew has worked." };

export default function Nights() {
  const nights = readNights().map(({ id, date, started, repo, kind, files, totals }) => ({ id, date, started, repo, kind, files, totals }));
  return (
    <Shell theme="morning" page="/nights">
      <PageHead title={<>Every night <em>so far</em></>}><p>Real runs on open source repos, good and bad. The two on JavaScript are from the first version of the crew.</p></PageHead>
      <div className="wrap frame"><NightsDashboard nights={nights} /></div>
    </Shell>
  );
}
