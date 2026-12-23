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

/** Mean and half-width of the 95% interval (normal approximation). */
export function interval(xs: readonly number[]): readonly [number, number] {
  const m = mean(xs);
  const variance = xs.reduce((a, x) => a + (x - m) * (x - m), 0) / Math.max(1, xs.length - 1);
  return [m, (1.96 * Math.sqrt(variance)) / Math.sqrt(Math.max(1, xs.length))];
}

export const round = (x: number) => Math.round(x * 10) / 10;
