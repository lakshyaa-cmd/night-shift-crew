import { existsSync } from "node:fs";
import { FileDurableRunStore, type DurableRunRecord, type DurableRunStatus } from "@future-agi/omega-core";
import { join } from "node:path";
import { STAGES, type Stage } from "./stage-names.js";
import { stageSucceeded, stoppedForBudget } from "./stage-success.js";

export interface ReceiptRow {
  item: string;
  stage: Stage;
  attempt: number;
  status: string;
  checkpoint: string;
  savedMs: number;
}

export function buildReceipt(records: readonly DurableRunRecord[]): ReceiptRow[] {
  const items = [...new Set(records.map((record) => record.metadata?.item).filter((item): item is string => typeof item === "string"))];
  return items.flatMap((item) => STAGES.map((stage) => {
    const stageRecords = records.filter((entry) => entry.metadata?.item === item && entry.metadata?.stage === stage);
    const record = stageRecords.at(-1);
    const storedAttempt = typeof record?.metadata?.attempt === "number" ? record.metadata.attempt : 1;
    const retryPending = !!record && !record.metadata?.gaveUp && (record.status === "failed" || record.status === "succeeded" && !stageSucceeded(record)) && storedAttempt < 3;
    const attempt = retryPending ? storedAttempt + 1 : storedAttempt;
    const paused = record?.metadata?.pausedRetry === true && record.metadata?.pauseConsumed !== true;
    const status = record && stoppedForBudget(record) ? "stopped: budget" : paused ? "retry pending (paused)" : record?.metadata?.gaveUp ? "gave up" : retryPending ? "retry pending" : record && stageSucceeded(record) ? "done-skipped" : record ? receiptStatus(record.status) : "pending";
    const startedAt = record?.startedAt ?? record?.createdAt;
    const savedMs = status === "done-skipped" && record?.endedAt && startedAt
      && stageSucceeded(record) ? Date.parse(record.endedAt) - Date.parse(startedAt) : 0;
    return { item, stage, attempt, status, checkpoint: record?.checkpoints.at(-1)?.id ?? record?.id ?? "-", savedMs };
  }));
}

function receiptStatus(status: DurableRunStatus): string {
  if (status === "succeeded") return "gave up";
  if (status === "queued" || status === "running") return "resumed";
  if (status === "failed") return "gave up";
  return status;
}

export function formatReceipt(rows: readonly ReceiptRow[]): string {
  if (!rows.length) return "resume receipt: fresh start, nothing to resume";
  const lines = ["item | step | status | checkpoint | time saved"];
  for (const row of rows) lines.push(`${row.item} | ${row.stage} attempt ${row.attempt} | ${row.status} | ${row.checkpoint} | ${row.savedMs / 1000}s`);
  const count = (status: string) => rows.filter((row) => row.status === status).length;
  lines.push(`resume receipt: done-skipped ${count("done-skipped")}, resumed ${count("resumed")}, pending ${count("pending")}, retry pending ${count("retry pending") + count("retry pending (paused)")}, gave up ${count("gave up")}, stopped: budget ${count("stopped: budget")}, time saved ${rows.reduce((total, row) => total + row.savedMs, 0) / 1000}s`);
  return lines.join("\n");
}

export async function dryRun({ stateDir }: { stateDir: string }): Promise<string> {
  const store = new FileDurableRunStore(join(stateDir, "runs.json"));
  const rows = existsSync(join(stateDir, "runs.json")) ? buildReceipt(await store.list()) : [];
  const receipt = formatReceipt(rows);
  console.log(receipt);
  return receipt;
}

export function resumedStageNames(rows: readonly ReceiptRow[]): string[] {
  return rows.filter((row) => row.status === "resumed").map((row) => `${row.item}/${row.stage}`);
}

