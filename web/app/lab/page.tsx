import type { Metadata } from "next";
import { Lab } from "@/components/Lab";
import { PageHead, Shell } from "@/components/Shell";

export const metadata: Metadata = { title: "Bug lab", description: "Six silent ML bugs. Pick the test that catches each one." };

export default function LabPage() {
  return (
    <Shell theme="night" page="/lab">
      <PageHead title={<>Six bugs. <em>Would your tests notice?</em></>}><p>All six are silent, and all are a kind the crew plants. For each one, pick the test that notices. The numbers are worked out in your browser, with the same math as the Python.</p></PageHead>
      <div className="wrap frame"><div className="cell"><Lab /></div></div>
    </Shell>
  );
}
