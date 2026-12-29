import type { DurableRunRecord } from "@future-agi/omega-core";

// Omega's cancel() stores no error on the record, and only the budget guard cancels runs here.
export function stoppedForBudget(record: DurableRunRecord): boolean {
  if (record.status === "cancelled" && !record.error) return true;
  return (record.status === "cancelled" || record.status === "failed") && !!record.error?.startsWith("stopped: budget");
}

/** The `status` of a stage result: "not built" or "no more files" mean it did no work. */
export function stageStatus(record: DurableRunRecord): unknown {
  const content: unknown = record.output?.toolResults?.[0]?.content;
  try { return ((typeof content === "string" ? JSON.parse(content) : content) as { status?: unknown } | null | undefined)?.status; }
  catch { return undefined; }
}

/** The stage tool caught its own error and returned `{ status: "failed", error }`. */
export function stageFailed(record: DurableRunRecord): boolean {
  return stageStatus(record) === "failed";
}

export function stageSucceeded(record: DurableRunRecord): boolean {
  const results = record.output?.toolResults;
  return record.status === "succeeded" && results?.length === 1 && results[0]?.ok === true && !stageFailed(record);
}

/** Why a finished stage run did not succeed. */
export function stageError(record: DurableRunRecord): string {
  const results = record.output?.toolResults ?? [];
  if (results.length !== 1) return "tool must run exactly once";
  if (!results[0]?.ok) return results[0]?.error ?? "stage tool failed";
  const content: unknown = results[0].content;
  try {
    const error = ((typeof content === "string" ? JSON.parse(content) : content) as { error?: unknown } | null)?.error;
    return typeof error === "string" ? error : "stage tool failed";
  } catch { return "stage tool failed"; }
}
