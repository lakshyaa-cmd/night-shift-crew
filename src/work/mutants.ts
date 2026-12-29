import ts from "typescript";

/** One small, planted bug: replace source[start, end) with `replacement`. */
export interface Mutant { start: number; end: number; replacement: string; line: number; description: string }

const SWAPS: Partial<Record<ts.SyntaxKind, string>> = {
  [ts.SyntaxKind.LessThanToken]: "<=",
  [ts.SyntaxKind.LessThanEqualsToken]: "<",
  [ts.SyntaxKind.GreaterThanToken]: ">=",
  [ts.SyntaxKind.GreaterThanEqualsToken]: ">",
  [ts.SyntaxKind.EqualsEqualsEqualsToken]: "!==",
  [ts.SyntaxKind.ExclamationEqualsEqualsToken]: "===",
  [ts.SyntaxKind.EqualsEqualsToken]: "!=",
  [ts.SyntaxKind.ExclamationEqualsToken]: "==",
  [ts.SyntaxKind.AmpersandAmpersandToken]: "||",
  [ts.SyntaxKind.BarBarToken]: "&&",
  [ts.SyntaxKind.PlusToken]: "-",
  [ts.SyntaxKind.MinusToken]: "+",
};

/** Every mutation site in the file, in source order: operator swaps, number +1, boolean flips, negated if conditions. */
export function findMutants(source: string, fileName = "file.ts"): Mutant[] {
  const file = ts.createSourceFile(fileName, source, ts.ScriptTarget.Latest, true);
  const mutants: Mutant[] = [];
  const line = (pos: number) => file.getLineAndCharacterOfPosition(pos).line + 1;
  const add = (node: ts.Node, replacement: string, description: string) => {
    const start = node.getStart(file);
    mutants.push({ start, end: node.getEnd(), replacement, line: line(start), description });
  };
  const visit = (node: ts.Node): void => {
    // Types, imports and enum values are not behaviour the tests can see.
    if (ts.isTypeNode(node) || ts.isImportDeclaration(node) || ts.isExportDeclaration(node) || ts.isEnumDeclaration(node)) return;
    if (ts.isBinaryExpression(node)) {
      const swap = SWAPS[node.operatorToken.kind];
      // A + between strings is concatenation; "-" there would not compile.
      const stringy = node.operatorToken.kind === ts.SyntaxKind.PlusToken && [node.left, node.right].some((side) => ts.isStringLiteralLike(side) || ts.isTemplateExpression(side));
      if (swap && !stringy) add(node.operatorToken, swap, `${node.operatorToken.getText(file)} → ${swap}`);
    } else if (ts.isNumericLiteral(node) && !(ts.isPropertyAssignment(node.parent) && node.parent.name === node)) {
      const value = Number(node.text);
      if (Number.isFinite(value)) add(node, String(value + 1), `${node.text} → ${value + 1}`);
    } else if (node.kind === ts.SyntaxKind.TrueKeyword || node.kind === ts.SyntaxKind.FalseKeyword) {
      const flipped = node.kind === ts.SyntaxKind.TrueKeyword ? "false" : "true";
      add(node, flipped, `${node.getText(file)} → ${flipped}`);
    } else if (ts.isIfStatement(node)) {
      add(node.expression, `!(${node.expression.getText(file)})`, "negated if condition");
    }
    ts.forEachChild(node, visit);
  };
  visit(file);
  return mutants;
}

/** `count` mutants spread evenly over the file, so one dense block doesn't take them all. */
export function pickMutants(mutants: readonly Mutant[], count: number): Mutant[] {
  if (mutants.length <= count) return [...mutants];
  return Array.from({ length: count }, (_, index) => mutants[Math.floor((index * mutants.length) / count)]!);
}

export function applyMutant(source: string, mutant: Mutant): string {
  return source.slice(0, mutant.start) + mutant.replacement + source.slice(mutant.end);
}
