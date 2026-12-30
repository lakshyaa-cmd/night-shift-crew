export type FileResult = {
  file: string;
  before: number;
  after: number | null;
  tests: number | null;
  planted: number;
  caught: number;
  mlPlanted: number;
  mlCaught: number;
  pastChecked: number;
  pastCaught: number;
  pastNotRun: number;
  cost: number;
  suspected: string[];
  problem: string | null;
};

export type NightEvent = { at: number; clock: string; stage: string; file: string | null; note: string };

export type Totals = {
  files: number;
  tested: number;
  tests: number;
  planted: number;
  caught: number;
  mlPlanted: number;
  mlCaught: number;
  pastChecked: number;
  pastCaught: number;
  pastNotRun: number;
  cost: number;
};

export type Night = {
  id: string;
  date: string;
  /** Local time of the first event, such as 00:50. */
  started: string;
  repo: string;
  url: string;
  kind: "Python and ML" | "First version, on JavaScript";
  files: FileResult[];
  events: NightEvent[];
  /** Why the report differs from the timeline, if a score was corrected later. */
  correction: string | null;
  totals: Totals;
};
