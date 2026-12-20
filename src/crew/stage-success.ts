import type { DurableRunRecord } from "@future-agi/omega-core";

export function stageSucceeded(record: DurableRunRecord): boolean {
  const results = record.output?.toolResults;
  return record.status === "succeeded" && results?.length === 1 && results[0]?.ok === true;
}
