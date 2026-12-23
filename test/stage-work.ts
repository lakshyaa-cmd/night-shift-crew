import type { CrewOptions } from "../src/crew/stages.js";

/** Stand-ins for built stages, for tests that need stages which do work. */
export const stubStageWork: NonNullable<CrewOptions["stageWork"]> = {
  scout: async () => ({ file: "placeholder.ts", note: "placeholder scout selected file" }),
  test: async ({ file }) => ({ tests: `placeholder tests for ${file}`, note: "placeholder tests" }),
  sabotage: async () => ({ caught: 0, total: 0, note: "placeholder sabotage" }),
  fix: async () => ({ fixed: [], note: "placeholder fix" }),
  gate: async () => ({ accepted: false, note: "placeholder gate" }),
  timeMachine: async () => ({ bugsCaught: 0, note: "placeholder time machine" }),
  report: async () => ({ report: "placeholder report", note: "placeholder report" }),
};
