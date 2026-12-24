import assert from "node:assert/strict";
import { test } from "node:test";

import { interval, intervalByBaseline, tFactor } from "./pool.ts";

const near = (a: number, b: number, tol = 0.005) =>
  assert.ok(Math.abs(a - b) < tol, `${a} vs ${b}`);

void test("uses the wider 95% factor that small samples need", () => {
  // Published two-sided 95% values of Student's t
  near(tFactor(7), 2.365);
  near(tFactor(15), 2.131);
  near(tFactor(23), 2.069);
  near(tFactor(40), 2.021);
  near(tFactor(120), 1.98);
});

void test("gives the textbook interval for a small sample", () => {
  // Mean 5, standard deviation 2.138, 8 values: 2.365 * 2.138 / sqrt(8)
  const [mean, plusMinus] = interval([2, 4, 4, 4, 5, 5, 7, 9]);
  assert.equal(mean, 5);
  near(plusMinus, 1.788);
});

void test("counts runs that share a baseline as one sample", () => {
  const rows = [2, 4, 6].flatMap((value) =>
    [-1, 0, 1].map((d) => ({ baseline: `seed ${value}`, value: value + d })),
  );
  // Three seeds averaging 2, 4 and 6: 4.303 * 2 / sqrt(3), not the 1.37 that nine runs would give
  const [mean, plusMinus] = intervalByBaseline(rows);
  assert.equal(mean, 4);
  near(plusMinus, 4.969);
});
