/** Runs simulations on several threads and keeps finished ones, so a stopped measurement continues. */

import { appendFileSync, existsSync, readFileSync } from "node:fs";
import { Worker } from "node:worker_threads";

export function runPool<T, R extends { readonly task: T }>(
  script: string,
  networkPath: string,
  allTasks: readonly T[],
  threads: number,
  runsPath: string,
): Promise<R[]> {
  const kept = new Map(
    (existsSync(runsPath) ? readFileSync(runsPath, "utf8").split("\n") : [])
      .filter((line) => line.length > 0)
      .map((line) => JSON.parse(line) as R)
      .map((r) => [JSON.stringify(r.task), r]),
  );
  return new Promise((resolve, reject) => {
    const results = allTasks.flatMap((t) => kept.get(JSON.stringify(t)) ?? []);
    const tasks = allTasks.filter((t) => !kept.has(JSON.stringify(t)));
    const already = results.length;
    if (tasks.length === 0) resolve(results);
    let next = 0;
    for (let i = 0; i < Math.min(threads, tasks.length); i++) {
      const worker = new Worker(new URL(script), { workerData: networkPath });
      const feed = () => {
        const task = tasks[next];
        next += 1;
        if (task) worker.postMessage(task);
        else void worker.terminate();
      };
      worker.on("message", (r: R) => {
        results.push(r);
        appendFileSync(runsPath, `${JSON.stringify(r)}\n`);
        if (results.length % 20 === 0) console.log(`${results.length} of ${allTasks.length}`);
        if (results.length === already + tasks.length) resolve(results);
        feed();
      });
      worker.on("error", reject);
      feed();
    }
  });
}

export const mean = (xs: readonly number[]) =>
  xs.reduce((a, b) => a + b, 0) / Math.max(1, xs.length);

/** Two-sided 95% values of Student's t for 1 to 30 degrees of freedom. */
const T_95 = [
  12.706, 4.303, 3.182, 2.776, 2.571, 2.447, 2.365, 2.306, 2.262, 2.228, 2.201, 2.179, 2.16, 2.145,
  2.131, 2.12, 2.11, 2.101, 2.093, 2.086, 2.08, 2.074, 2.069, 2.064, 2.06, 2.056, 2.052, 2.048,
  2.045, 2.042,
];

/** How many standard errors a 95% interval spans on each side; more for fewer runs. */
export const tFactor = (degreesOfFreedom: number): number =>
  T_95[Math.max(1, degreesOfFreedom) - 1] ?? 1.96 + 2.45 / degreesOfFreedom;

/** Mean and half-width of the 95% interval. */
export function interval(xs: readonly number[]): readonly [number, number] {
  const m = mean(xs);
  const variance = xs.reduce((a, x) => a + (x - m) * (x - m), 0) / Math.max(1, xs.length - 1);
  return [m, (tFactor(xs.length - 1) * Math.sqrt(variance)) / Math.sqrt(Math.max(1, xs.length))];
}

/**
 * 95% interval for runs that share a baseline. Luck in one baseline moves every run compared with it,
 * so each baseline counts as one sample, however many runs it has.
 */
export function intervalByBaseline(
  rows: readonly { readonly baseline: string; readonly value: number }[],
): readonly [number, number] {
  const groups = new Map<string, number[]>();
  for (const { baseline, value } of rows) {
    groups.set(baseline, [...(groups.get(baseline) ?? []), value]);
  }
  return interval([...groups.values()].map(mean));
}

export const round = (x: number) => Math.round(x * 10) / 10;
