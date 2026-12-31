import type { Metadata } from "next";
import { CrashDemo } from "@/components/CrashDemo";
import { PageHead, REPO, Shell } from "@/components/Shell";
import { Walkthrough } from "@/components/Walkthrough";

export const metadata: Metadata = { title: "How it works", description: "Follow one file through a night: scout, test, learn, sabotage, time machine, report." };

const CHOICES = [
  ["Bugs are planted in the syntax tree", "Python’s own ast module changes one node at a time, so every planted bug is valid code that runs."],
  ["Old commits get their own worktree", "The time machine never touches the working copy, and compares each fix with the commit just before it."],
  ["A catch must be a real catch", "A test that fails only because the old code lacks a function is reported as “could not run”."],
  ["Money is checked before it’s spent", "Before each model call, the most it could cost is checked against the budget. If it could go over, the night stops."],
  ["Your keys stay hidden", "Environment variables that look like secrets are removed before the repo’s code runs, and masked in the logs."],
  ["One runtime dependency", "SQLite, HTTP and process control come from the standard library. Tests run in the target repo’s own environment."],
] as const;

export default function HowItWorks() {
  return (
    <Shell theme="night" page="/how-it-works">
      <PageHead title={<>One file, <em>one night</em></>}><p>This is what really happened to <code>micrograd/engine.py</code>, Andrej Karpathy’s tiny autograd engine, in 9 seconds on December 31.</p></PageHead>
      <div className="wrap frame"><Walkthrough /></div>
      <section className="morning">
        <div className="wrap frame grid-2">
          <div className="cell story"><h2>Kill it. <em>It picks up where it stopped.</em></h2><p>Every finished stage is saved to SQLite at once. After a crash, the same command carries on from the interrupted stage, so finished work is never paid for twice.</p></div>
          <div className="cell dots"><CrashDemo /></div>
        </div>
      </section>
      <section className="night">
        <div className="wrap frame">
          <div className="cell section-head"><h2>Choices <em>behind it</em></h2></div>
          <dl className="choices">{CHOICES.map(([name, text]) => <div key={name} className="cell"><dt>{name}</dt><dd>{text}</dd></div>)}</dl>
          <p className="cell more"><a href={REPO}>Read the code on GitHub</a></p>
        </div>
      </section>
    </Shell>
  );
}
