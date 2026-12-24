import fs from "node:fs";
import path from "node:path";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it } from "vitest";

import { LoadingScreen } from "./StatusScreens";

/** The text and the classes, without the differences a formatter makes. */
function look(html: string) {
  return {
    text: html
      .replace(/<[^>]*>/g, " ")
      .replace(/\s+/g, " ")
      .trim(),
    classes: [...html.matchAll(/class="([^"]*)"/g)].map((m) => m[1]?.trim().split(/\s+/)),
  };
}

describe("loading message in index.html", () => {
  it("matches LoadingScreen, so nothing moves when the app takes over", () => {
    const page = fs.readFileSync(path.resolve(import.meta.dirname, "../../index.html"), "utf-8");
    const shell = /<main[\s\S]*<\/main>/.exec(page)?.[0] ?? "";
    expect(look(shell)).toEqual(look(renderToStaticMarkup(<LoadingScreen />)));
  });
});
