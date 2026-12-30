import Link from "next/link";
import { PageHead, Shell } from "@/components/Shell";

export default function NotFound() {
  return (
    <Shell theme="night">
      <PageHead title={<>Nothing <em>on this page</em></>}><p>This page doesn’t exist. <Link href="/nights">See every night so far</Link>.</p></PageHead>
    </Shell>
  );
}
