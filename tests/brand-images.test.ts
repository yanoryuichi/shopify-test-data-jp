import { readFileSync } from "node:fs";
import { createCanvas, loadImage } from "@napi-rs/canvas";
import { expect, test } from "vitest";

test.each(["public/favicon.svg", "website/logo.svg"])(
  "keeps %s identical to the original logo",
  (path) => {
    expect(readFileSync(path, "utf8")).toBe(
      readFileSync("assets/brand/logo.svg", "utf8"),
    );
  },
);

test("meets Shopify's specifications for the app icon", async () => {
  const image = await loadImage("assets/brand/app-store-icon.png");
  expect([image.width, image.height]).toEqual([1200, 1200]);

  const context = createCanvas(1200, 1200).getContext("2d");
  context.drawImage(image, 0, 0);
  const { data } = context.getImageData(0, 0, 1200, 1200);
  const background = [0x23, 0x4c, 0x73];
  let transparent = 0;
  let [left, top, right, bottom] = [1200, 1200, -1, -1];
  for (let i = 0; i < data.length; i += 4) {
    if (data[i + 3] !== 255) transparent++;
    // Antialiasing shifts the background by one level around the sparkles.
    if (background.every((value, j) => Math.abs(data[i + j] - value) <= 2)) {
      continue;
    }
    const x = (i / 4) % 1200;
    const y = Math.floor(i / 4 / 1200);
    left = Math.min(left, x);
    right = Math.max(right, x);
    top = Math.min(top, y);
    bottom = Math.max(bottom, y);
  }
  // Square corners on an opaque background.
  expect(transparent).toBe(0);
  expect([...data.slice(0, 3)]).toEqual(background);

  // The symbol fills 750 to 900px on its longer side and is centered.
  const [width, height] = [right - left + 1, bottom - top + 1];
  expect(Math.max(width, height)).toBeGreaterThanOrEqual(750);
  expect(Math.max(width, height)).toBeLessThanOrEqual(900);
  expect(Math.abs(left + right - 1199)).toBeLessThanOrEqual(4);
  expect(Math.abs(top + bottom - 1199)).toBeLessThanOrEqual(4);
});
