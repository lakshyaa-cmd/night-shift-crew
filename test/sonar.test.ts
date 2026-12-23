import { afterEach, describe, expect, it, vi } from "vitest";
import { createSonarClient, sonarProjectKey } from "../src/sonar/client.js";

const KEY = "lakshyaa-cmd_chrono";
const COMPONENT = `${KEY}:src/chrono.ts`;
const TOKEN = "squ_test_token_value";

function file(path: string, coverage?: string) {
  const measures = [{ metric: "uncovered_lines", value: "3" }, { metric: "lines_to_cover", value: "12" }];
  if (coverage !== undefined) measures.push({ metric: "coverage", value: coverage });
  return { key: `${KEY}:${path}`, path, qualifier: "FIL", measures };
}
const issue = (key: string, component = COMPONENT) => ({ key, component, rule: "typescript:S7773", line: 4, message: "Prefer Number.parseInt.", status: "OPEN" });
const json = (body: unknown) => Response.json(body);
const status = (code: number, headers?: Record<string, string>) => new Response("", { status: code, headers });

/** A client over a fake fetch: `reply` answers call n (from 1); an Error is a network failure. */
function client(reply: (call: number, url: URL) => Response | Error, token: string | undefined = TOKEN) {
  const urls: URL[] = [];
  const headers: unknown[] = [];
  const waits: number[] = [];
  const signals: (AbortSignal | null | undefined)[] = [];
  const sonar = createSonarClient({
    token,
    sleep: async (ms) => { waits.push(ms); },
    fetch: async (input, init) => {
      const url = new URL(String(input));
      urls.push(url);
      headers.push(init?.headers);
      signals.push(init?.signal);
      // Like the real fetch, an aborted signal rejects with its reason.
      init?.signal?.throwIfAborted();
      const result = reply(urls.length, url);
      if (result instanceof Error) throw result;
      return result;
    },
  });
  return { sonar, urls, headers, waits, signals };
}

describe("SonarQube client", () => {
  afterEach(() => { vi.restoreAllMocks(); });

  it("builds the project key from the repo slug", () => {
    expect(sonarProjectKey("lakshyaa-cmd/chrono")).toBe(KEY);
  });

  it("pages file measures until paging.total and skips files with no coverage", async () => {
    const { sonar, urls, headers } = client((call) => json({
      paging: { pageIndex: call, pageSize: 500, total: 501 },
      components: call === 1 ? [file("src/a.ts", "75.0"), file("src/types.ts")] : [file("src/b.ts", "0.0")],
    }));
    expect(await sonar.getFileMeasures(KEY)).toEqual([
      { path: "src/a.ts", coverage: 75, uncoveredLines: 3, linesToCover: 12 },
      { path: "src/b.ts", coverage: 0, uncoveredLines: 3, linesToCover: 12 },
    ]);
    expect(urls.map((url) => url.searchParams.get("p"))).toEqual(["1", "2"]);
    expect(urls[0].origin + urls[0].pathname).toBe("https://sonarcloud.io/api/measures/component_tree");
    expect(Object.fromEntries(urls[0].searchParams)).toEqual({ component: KEY, qualifiers: "FIL", metricKeys: "coverage,uncovered_lines,lines_to_cover", ps: "500", p: "1" });
    expect(headers[0]).toEqual({ Authorization: `Bearer ${TOKEN}` });
  });

  it("searches one file's open issues and sends no Authorization without a token", async () => {
    const { sonar, urls, headers } = client(() => json({ paging: { total: 1 }, issues: [issue("AY1")] }), "");
    expect(await sonar.searchIssues(KEY, "src/chrono.ts")).toEqual([{ key: "AY1", rule: "typescript:S7773", line: 4, message: "Prefer Number.parseInt." }]);
    expect(urls[0].pathname).toBe("/api/issues/search");
    expect(Object.fromEntries(urls[0].searchParams)).toEqual({ componentKeys: COMPONENT, resolved: "false", ps: "500", p: "1" });
    expect(headers[0]).toEqual({});
  });

  it("stops paging issues at 10 000", async () => {
    const { sonar, urls } = client((call) => json({ paging: { total: 12_000 }, issues: Array.from({ length: 500 }, (_, i) => issue(`${call}-${i}`)) }));
    expect(await sonar.searchIssues(KEY, "src/chrono.ts")).toHaveLength(10_000);
    expect(urls).toHaveLength(20);
  });

  it("refuses issues from another file", async () => {
    const { sonar } = client(() => json({ paging: { total: 1 }, issues: [issue("AY1", `${KEY}:src/other.ts`)] }));
    await expect(sonar.searchIssues(KEY, "src/chrono.ts")).rejects.toThrow(`returned an issue for ${KEY}:src/other.ts`);
  });

  it("retries 429, 5xx and network errors, honouring Retry-After", async () => {
    const replies = [status(429, { "Retry-After": "7" }), status(503), new TypeError("fetch failed"), status(500, { "Retry-After": "Thu, 01 Jan 1970 00:00:00 GMT" })];
    const { sonar, urls, waits } = client((call) => replies[call - 1] ?? json({ paging: { total: 0 }, issues: [] }));
    expect(await sonar.searchIssues(KEY, "src/chrono.ts")).toEqual([]);
    expect(urls).toHaveLength(5);
    expect(waits).toEqual([7000, 2000, 4000, 0]);
  });

  it("gives every try its own 30 s signal and retries an aborted call", async () => {
    const timeout = vi.spyOn(AbortSignal, "timeout").mockReturnValueOnce(AbortSignal.abort(new DOMException("timed out", "TimeoutError")));
    const { sonar, urls, waits, signals } = client(() => json({ paging: { total: 0 }, issues: [] }));
    expect(await sonar.searchIssues(KEY, "src/chrono.ts")).toEqual([]);
    expect(urls).toHaveLength(2);
    expect(waits).toEqual([1000]);
    expect(timeout.mock.calls).toEqual([[30_000], [30_000]]);
    expect(signals.every((signal) => signal instanceof AbortSignal)).toBe(true);
    expect(signals[1]).not.toBe(signals[0]);
  });

  it.each(["3600", "Fri, 01 Jan 2100 00:00:00 GMT"])("caps a Retry-After of %s at 5 minutes", async (retryAfter) => {
    const { sonar, waits } = client((call) => call === 1 ? status(429, { "Retry-After": retryAfter }) : json({ paging: { total: 0 }, issues: [] }));
    await sonar.searchIssues(KEY, "src/chrono.ts");
    expect(waits).toEqual([300_000]);
  });

  it("gives up after 5 tries", async () => {
    const { sonar, urls, waits } = client(() => status(502));
    await expect(sonar.getFileMeasures(KEY)).rejects.toThrow("HTTP 502 for api/measures/component_tree?");
    expect(urls).toHaveLength(5);
    expect(waits).toEqual([1000, 2000, 4000, 8000]);
  });

  it.each([
    ["a 4xx status", () => status(401), "HTTP 401", 1],
    ["a network error quoting the header", () => new TypeError(`Bearer ${TOKEN} is an invalid header value`), "network error", 5],
  ])("keeps the token out of the error for %s", async (_name, reply, failure, tries) => {
    const { sonar, urls } = client(reply);
    const error: Error = await sonar.searchIssues(KEY, "src/chrono.ts").then(() => expect.fail("should reject"), (reason: Error) => reason);
    expect(error.message).toContain(`${failure} for api/issues/search?`);
    expect(error.message).not.toContain(TOKEN);
    expect(error.cause).toBeUndefined();
    expect(urls).toHaveLength(tries);
  });
});
