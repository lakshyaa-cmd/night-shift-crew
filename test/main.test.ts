import { describe, expect, it } from "vitest";
import { isDryRun } from "../src/main.js";

describe("isDryRun", () => {
  it("detects the dry-run flag", () => {
    expect(isDryRun(["--dry-run"])).toBe(true);
  });

  it("is false when the dry-run flag is absent", () => {
    expect(isDryRun([])).toBe(false);
  });
});
