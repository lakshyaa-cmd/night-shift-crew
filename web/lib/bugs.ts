/** Six ML bugs, worked out for real in the browser with the same math as the Python shown. */

export type Test = { name: string; code: string; passes: (output: unknown) => boolean };
export type Shown = { rows: [label: string, value: string][]; curve?: number[]; output: unknown };
export type Bug = {
  id: string;
  title: string;
  where: string;
  code: string[];
  line: number;
  broken: string;
  run: (broken: boolean) => Shown;
  tests: Test[];
  lesson: string;
};

const mean = (values: number[]) => values.reduce((total, value) => total + value, 0) / values.length;
const near = (a: number, b: number, tolerance = 1e-3) => Math.abs(a - b) <= tolerance;
const list = (values: number[], digits = 2) => `[${values.map((value) => +value.toFixed(digits)).join(", ")}]`;
const same = (a: number[], b: number[]) => a.length === b.length && a.every((value, i) => near(value, b[i]!));

const BATCH = [
  [1, 2, 3],
  [4, 5, 6],
  [7, 8, 9],
];
const featureMeans = (broken: boolean) =>
  broken ? BATCH.map(mean) : BATCH[0]!.map((_, column) => mean(BATCH.map((row) => row[column]!)));

const PREDICTED = [2.5, 0, 2];
const WANTED = [3, -0.5, 2];
function mse(predicted: number[], wanted: number[], broken: boolean): number {
  const errors = predicted.map((value, i) => (value - wanted[i]!) ** 2);
  return broken ? errors.reduce((total, value) => total + value, 0) : mean(errors);
}

const STEPS = 30;
/** Fits y = w * x to data made with w = 3, by gradient descent. */
function train(broken: boolean): { weights: number[]; losses: number[] } {
  const xs = [1, 2, 3];
  const weights = [0];
  const losses: number[] = [];
  let kept = 0;
  for (let step = 0; step < STEPS; step++) {
    const w = weights.at(-1)!;
    losses.push(mean(xs.map((x) => (w * x - 3 * x) ** 2)));
    const gradient = mean(xs.map((x) => 2 * x * (w * x - 3 * x)));
    kept = broken ? kept + gradient : gradient;
    weights.push(w - 0.05 * kept);
  }
  return { weights, losses };
}

const TRAINING = [1, 2, 3, 4];
const HELD_OUT = [30];

/** A seeded random number generator, so the page shows the same dropout every time. */
function random(seed: number): () => number {
  let state = seed;
  return () => {
    state = (state * 1103515245 + 12345) % 2147483648;
    return state / 2147483648;
  };
}
function predictTwice(broken: boolean): number[] {
  const next = random(7);
  const once = () => mean([4, 8, 6, 2].map((value) => (broken ? (next() < 0.5 ? 0 : value * 2) : value)));
  return [once(), once()];
}

const LOGITS = [
  [0.1, 2.3, 0.4],
  [1.9, 0.2, 0.3],
];

export const BUGS: Bug[] = [
  {
    id: "axis",
    title: "Wrong axis",
    where: "Feature normalization",
    code: ["def feature_means(batch):", "    # one row per sample", "    return batch.mean(axis=0)"],
    line: 2,
    broken: "    return batch.mean(axis=1)",
    run: (broken) => {
      const output = featureMeans(broken);
      return { rows: [["batch", BATCH.map((row) => list(row)).join(" ")], ["feature_means(batch)", list(output)]], output };
    },
    tests: [
      { name: "It returns one mean per feature", code: "assert means.shape == (3,)", passes: (out) => (out as number[]).length === 3 },
      { name: "The means are 4, 5 and 6", code: "assert means == approx([4, 5, 6])", passes: (out) => same(out as number[], [4, 5, 6]) },
      { name: "Every mean is a real number", code: "assert np.isfinite(means).all()", passes: (out) => (out as number[]).every(Number.isFinite) },
    ],
    lesson: "The batch is square, so the wrong axis gives the right shape. The crew asks for test arrays whose sides differ, and checks values too.",
  },
  {
    id: "reduction",
    title: "Sum instead of mean",
    where: "Loss function",
    code: ["def mse(predicted, target):", "    errors = (predicted - target) ** 2", "    return errors.mean()"],
    line: 2,
    broken: "    return errors.sum()",
    run: (broken) => {
      const output = { loss: mse(PREDICTED, WANTED, broken), perfect: mse(WANTED, WANTED, broken) };
      return {
        rows: [
          ["predicted, target", `${list(PREDICTED)} ${list(WANTED)}`],
          ["mse(predicted, target)", output.loss.toFixed(4)],
        ],
        output,
      };
    },
    tests: [
      { name: "A perfect prediction has no loss", code: "assert mse(target, target) == 0", passes: (out) => (out as { perfect: number }).perfect === 0 },
      { name: "The loss is above zero", code: "assert mse(predicted, target) > 0", passes: (out) => (out as { loss: number }).loss > 0 },
      { name: "This batch's loss is 0.1667", code: "assert mse(predicted, target) == approx(0.1667, abs=1e-3)", passes: (out) => near((out as { loss: number }).loss, 0.1667) },
    ],
    lesson: "Zero stays zero either way. In training, the summed loss quietly makes your learning rate grow with the batch size.",
  },
  {
    id: "zero-grad",
    title: "Gradients never cleared",
    where: "Training loop",
    code: ["for x, y in batches:", "    optimizer.zero_grad()", "    loss = mse(model(x), y)", "    loss.backward()", "    optimizer.step()"],
    line: 1,
    broken: "    # optimizer.zero_grad() removed",
    run: (broken) => {
      const output = train(broken);
      return {
        rows: [
          ["loss after 1 step", output.losses[1]!.toFixed(2)],
          ["weight after 30 steps (should be 3)", output.weights.at(-1)!.toFixed(2)],
        ],
        curve: output.losses,
        output,
      };
    },
    tests: [
      { name: "Training finds the right weight", code: "assert model.weight == approx(3, abs=0.01)", passes: (out) => near((out as { weights: number[] }).weights.at(-1)!, 3, 0.01) },
      { name: "The loss drops after one step", code: "assert losses[1] < losses[0]", passes: (out) => (out as { losses: number[] }).losses[1]! < (out as { losses: number[] }).losses[0]! },
      { name: "The weight changes", code: "assert model.weight != start", passes: (out) => (out as { weights: number[] }).weights.at(-1) !== 0 },
    ],
    lesson: "The first step is identical, so a one-step test passes. After that the old gradients pile up and the loss swings instead of settling.",
  },
  {
    id: "leak",
    title: "Test data leaks in",
    where: "Preprocessing",
    code: ["scaler = StandardScaler()", "scaler.fit(X_train)", "X_train = scaler.transform(X_train)"],
    line: 1,
    broken: "scaler.fit(np.vstack([X_train, X_test]))",
    run: (broken) => {
      const output = { mean: mean(broken ? [...TRAINING, ...HELD_OUT] : TRAINING), rows: TRAINING.length };
      return { rows: [["X_train, X_test", `${list(TRAINING)} ${list(HELD_OUT)}`], ["scaler.mean_", output.mean.toFixed(2)]], output };
    },
    tests: [
      { name: "No rows are lost", code: "assert len(X_train) == 4", passes: (out) => (out as { rows: number }).rows === 4 },
      { name: "The scaler only saw training data", code: "assert scaler.mean_ == approx(2.5)", passes: (out) => near((out as { mean: number }).mean, 2.5) },
      { name: "The scaler was fitted", code: "assert scaler.mean_ is not None", passes: (out) => Number.isFinite((out as { mean: number }).mean) },
    ],
    lesson: "Nothing crashes, and your test score often looks better, because the model has already had a hint about the test set.",
  },
  {
    id: "eval",
    title: "Still in training mode",
    where: "Inference",
    code: ["def predict(model, x):", "    model.eval()", "    with torch.no_grad():", "        return model(x)"],
    line: 1,
    broken: "    model.train()",
    run: (broken) => {
      const output = predictTwice(broken);
      return { rows: [["predict(model, x)", output[0]!.toFixed(2)], ["predict(model, x) again", output[1]!.toFixed(2)]], output };
    },
    tests: [
      { name: "It returns a number", code: "assert torch.isfinite(predict(model, x))", passes: (out) => (out as number[]).every(Number.isFinite) },
      { name: "The prediction isn't negative", code: "assert predict(model, x) >= 0", passes: (out) => (out as number[]).every((value) => value >= 0) },
      { name: "The same input gives the same answer", code: "assert predict(model, x) == predict(model, x)", passes: (out) => (out as number[])[0] === (out as number[])[1] },
    ],
    lesson: "Dropout is still switched on, so half the network is missing at random. Each answer looks fine on its own.",
  },
  {
    id: "argmax",
    title: "Picks the worst class",
    where: "Classification",
    code: ["def predict_labels(logits):", "    return logits.argmax(axis=1)"],
    line: 1,
    broken: "    return logits.argmin(axis=1)",
    run: (broken) => {
      const output = LOGITS.map((row) => row.indexOf(broken ? Math.min(...row) : Math.max(...row)));
      return { rows: [["logits", LOGITS.map((row) => list(row)).join(" ")], ["predict_labels(logits)", list(output)]], output };
    },
    tests: [
      { name: "Every label is a valid class", code: "assert set(labels) <= {0, 1, 2}", passes: (out) => (out as number[]).every((label) => [0, 1, 2].includes(label)) },
      { name: "The most likely class wins", code: "assert labels == [1, 0]", passes: (out) => same(out as number[], [1, 0]) },
      { name: "There is one label per sample", code: "assert len(labels) == len(logits)", passes: (out) => (out as number[]).length === 2 },
    ],
    lesson: "The least likely class is still a class. Only a test that knows the right answer can tell.",
  },
];

/** A test catches a bug when it passes on the right code and fails on the broken code. */
export function catches(bug: Bug, test: Test): boolean {
  return test.passes(bug.run(false).output) && !test.passes(bug.run(true).output);
}
