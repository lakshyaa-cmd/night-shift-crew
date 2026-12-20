import { existsSync } from "node:fs";
import { FileDurableRunStore, type DurableRunRecord, type DurableRunStatus } from "@future-agi/omega-core";
import { join } from "node:path";
import { STAGES, type Stage } from "./stages.js";

export interface ReceiptRow {
  item: string;
  stage: Stage;
  status: string;
  checkpoint: string;
  savedMs: number;
}

export function buildReceipt(records: readonly DurableRunRecord[]): ReceiptRow[] {
  const items = [...new Set(records.map((record) => record.metadata?.item).filter((item): item is string => typeof item === "string"))];
  return items.flatMap((item) => STAGES.map((stage) => {
    const record = records.find((entry) => entry.metadata?.item === item && entry.metadata?.stage === stage);
    const status = record ? receiptStatus(record.status) : "pending";
    const startedAt = record?.startedAt ?? record?.createdAt;
    const savedMs = status === "done-skipped" && record?.endedAt && startedAt
      ? Date.parse(record.endedAt) - Date.parse(startedAt) : 0;
    return { item, stage, status, checkpoint: record?.checkpoints.at(-1)?.id ?? record?.id ?? "-", savedMs };
  }));
}

function receiptStatus(status: DurableRunStatus): string {
  if (status === "succeeded") return "done-skipped";
  if (status === "queued" || status === "running") return "resumed";
  if (status === "failed") return "gave-up";
  return status;
}

export function formatReceipt(rows: readonly ReceiptRow[]): string {
  if (!rows.length) return "resume receipt: fresh start, nothing to resume";
  const lines = ["item | step | status | checkpoint | time saved"];
  for (const row of rows) lines.push(`${row.item} | ${row.stage} | ${row.status} | ${row.checkpoint} | ${row.savedMs / 1000}s`);
  const count = (status: string) => rows.filter((row) => row.status === status).length;
  lines.push(`resume receipt: done-skipped ${count("done-skipped")}, resumed ${count("resumed")}, pending ${count("pending")}, gave-up ${count("gave-up")}, time saved ${rows.reduce((total, row) => total + row.savedMs, 0) / 1000}s`);
  return lines.join("\n");
}

export async function dryRun({ stateDir }: { stateDir: string }): Promise<string> {
  const store = new FileDurableRunStore(join(stateDir, "runs.json"));
  const rows = existsSync(join(stateDir, "runs.json")) ? buildReceipt(await store.list()) : [];
  const receipt = formatReceipt(rows);
  console.log(receipt);
  return receipt;
}

export function hasResumedStage(rows: readonly ReceiptRow[]): boolean {
  return rows.some((row) => row.status === "resumed");
}

export function resumedStageNames(rows: readonly ReceiptRow[]): string {
  return rows.filter((row) => row.status === "resumed").map((row) => `${row.item}/${row.stage}`).join(", ");
}

