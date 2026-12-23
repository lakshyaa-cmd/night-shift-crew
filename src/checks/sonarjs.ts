import { relative, resolve } from "node:path";
import { ESLint, type Linter } from "eslint";
import sonarjs from "eslint-plugin-sonarjs";
import { parser } from "typescript-eslint";

export interface Issue { rule: string; file: string; line: number; message: string }

const CONFIG: Linter.Config[] = [
  // No parserOptions.project, so no type information. The recommended rules that want it report nothing
  // rather than crash (tried over every chrono source and test file), so none are turned off.
  { files: ["**/*.{js,jsx,mjs,cjs,ts,tsx,mts,cts}"], languageOptions: { parser: parser as Linter.Parser } },
  sonarjs.configs!.recommended as Linter.Config,
];

/** ESLint with the sonarjs recommended rules only: no config or plugin from the target repo. */
export async function sonarjsCheck(chronoDir: string, files: string[]): Promise<Issue[]> {
  // ESLint lints the whole directory when given no patterns.
  if (!files.length) return [];
  const cwd = resolve(chronoDir);
  // allowInlineConfig: an edit must not be able to silence the check with an eslint-disable comment.
  const eslint = new ESLint({ cwd, overrideConfigFile: true, overrideConfig: CONFIG, allowInlineConfig: false });
  for (const file of files) {
    if (await eslint.isPathIgnored(file)) throw new Error(`ESLint ignores ${file}, so it cannot be checked`);
  }
  return (await eslint.lintFiles(files)).flatMap((result) => result.messages
    // A message with no rule that is not fatal is ESLint's own note about an ignored inline comment.
    .filter((message) => message.fatal || message.ruleId)
    .map((message) => ({
      rule: message.fatal ? "parse-error" : message.ruleId!,
      file: relative(cwd, result.filePath),
      line: message.line,
      message: message.message,
    })));
}

// Some messages name another line ("identical to the one on line 12"), which moves with the code.
const key = ({ rule, file, message }: Issue) => JSON.stringify([rule, file, message.replace(/\bline \d+/g, "line")]);

/** The issues in `after` beyond how many of the same rule, file and message `before` had. */
export function newIssues(before: Issue[], after: Issue[]): Issue[] {
  const seen = new Map<string, number>();
  for (const issue of before) seen.set(key(issue), (seen.get(key(issue)) ?? 0) + 1);
  return after.filter((issue) => {
    const left = seen.get(key(issue)) ?? 0;
    seen.set(key(issue), left - 1);
    return left <= 0;
  });
}
