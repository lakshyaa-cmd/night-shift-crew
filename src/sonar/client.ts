const BASE_URL = "https://sonarcloud.io";
const PAGE_SIZE = 500;
const ISSUE_LIMIT = 10_000; // Sonar refuses to page past this.
const MAX_TRIES = 5;
const REQUEST_TIMEOUT_MS = 30_000; // One hung connection must not stall the night.
const MAX_RETRY_AFTER_MS = 5 * 60_000;

export interface FileMeasures { path: string; coverage: number; uncoveredLines: number; linesToCover: number }
export interface SonarIssue { key: string; rule: string; line?: number; message: string }

export interface SonarDependencies {
  fetch?: typeof fetch;
  sleep?: (ms: number) => Promise<void>;
  token?: string;
}

interface Paging { total: number }
interface MeasuresPage { paging: Paging; components: { path: string; measures: { metric: string; value?: string }[] }[] }
interface IssuesPage { paging: Paging; issues: (SonarIssue & { component: string })[] }

export function sonarProjectKey(targetRepoSlug: string): string {
  return targetRepoSlug.replace("/", "_");
}

/** Retry-After is either seconds or an HTTP date. */
function retryAfterMs(header: string | null): number | undefined {
  if (header === null) return undefined;
  const ms = /^\d+$/.test(header) ? Number(header) * 1000 : Date.parse(header) - Date.now();
  return Number.isNaN(ms) ? undefined : Math.min(MAX_RETRY_AFTER_MS, Math.max(0, ms));
}

export function createSonarClient({
  fetch: fetchFn = fetch,
  sleep = (ms) => new Promise<void>((resolve) => setTimeout(resolve, ms)),
  token = process.env.SONAR_TOKEN,
}: SonarDependencies = {}) {
  const headers: Record<string, string> = token ? { Authorization: `Bearer ${token}` } : {};

  async function get<T>(path: string, params: Record<string, string>): Promise<T> {
    const request = `${path}?${new URLSearchParams(params)}`;
    for (let attempt = 1; ; attempt += 1) {
      let failure = "network error";
      let waitMs: number | undefined;
      let retryable = true;
      try {
        const response = await fetchFn(`${BASE_URL}/${request}`, { headers, signal: AbortSignal.timeout(REQUEST_TIMEOUT_MS) });
        if (response.ok) return (await response.json()) as T;
        failure = `HTTP ${response.status}`;
        if (response.status !== 429 && response.status < 500) retryable = false;
        else waitMs = retryAfterMs(response.headers.get("retry-after"));
      } catch {
        // The cause is dropped on purpose: an invalid-header error quotes the token.
      }
      if (!retryable || attempt >= MAX_TRIES) throw new Error(`SonarQube request failed: ${failure} for ${request}`);
      await sleep(waitMs ?? 1000 * 2 ** (attempt - 1));
    }
  }

  return {
    /** Files without a coverage measure (nothing to cover) are left out. */
    async getFileMeasures(projectKey: string): Promise<FileMeasures[]> {
      const files: FileMeasures[] = [];
      for (let page = 1; ; page += 1) {
        const body = await get<MeasuresPage>("api/measures/component_tree", {
          component: projectKey,
          qualifiers: "FIL",
          metricKeys: "coverage,uncovered_lines,lines_to_cover",
          ps: String(PAGE_SIZE),
          p: String(page),
        });
        for (const { path, measures } of body.components) {
          const values = Object.fromEntries(measures.map(({ metric, value }) => [metric, value]));
          if (values.coverage === undefined) continue;
          files.push({ path, coverage: Number(values.coverage), uncoveredLines: Number(values.uncovered_lines), linesToCover: Number(values.lines_to_cover) });
        }
        if (page * PAGE_SIZE >= body.paging.total) return files;
      }
    },

    async searchIssues(projectKey: string, path: string): Promise<SonarIssue[]> {
      const component = `${projectKey}:${path}`;
      const issues: SonarIssue[] = [];
      for (let page = 1; ; page += 1) {
        const body = await get<IssuesPage>("api/issues/search", { componentKeys: component, resolved: "false", ps: String(PAGE_SIZE), p: String(page) });
        for (const issue of body.issues) {
          // If Sonar ignored the filter, another file's issues must not reach the Fixer.
          if (issue.component !== component) throw new Error(`SonarQube returned an issue for ${issue.component}, not ${component}`);
          issues.push({ key: issue.key, rule: issue.rule, line: issue.line, message: issue.message });
        }
        if (page * PAGE_SIZE >= Math.min(body.paging.total, ISSUE_LIMIT)) return issues;
      }
    },
  };
}
