import { describe, expect, it } from "vitest";

import {
  layoutText,
  PRODUCT_IMAGE_SIZE,
  renderProductImage,
  wrapText,
} from "../app/services/product-image.server";

// Each grapheme is `fontSize` wide, so a line holds floor(832 / fontSize).
const fixedWidth = (fontSize: number) => (text: string) =>
  Array.from(
    new Intl.Segmenter("ja", { granularity: "grapheme" }).segment(text),
  ).length * fontSize;

describe("wrapText", () => {
  it("wraps by measured width and drops spaces at the start of a line", () => {
    expect(wrapText("あいうえ おか", (text) => text.length * 10, 40)).toEqual([
      "あいうえ",
      "おか",
    ]);
  });

  it("keeps a grapheme cluster on one line", () => {
    expect(wrapText("ab👍🏽cd", fixedWidth(10), 30)).toEqual(["ab👍🏽", "cd"]);
  });
});

describe("layoutText", () => {
  it("uses the largest size that fits in five lines", () => {
    expect(layoutText("テスト商品A", fixedWidth)).toEqual({
      fontSize: 120,
      lines: ["テスト商品A"],
    });
    // 6 per line at 120px -> 6 lines; 10 per line at 80px -> 4 lines.
    expect(layoutText("あ".repeat(36), fixedWidth).fontSize).toBe(80);
  });

  it("truncates the fifth line with an ellipsis at the smallest size", () => {
    // 14 per line at 56px -> 100 characters need 8 lines.
    const { fontSize, lines } = layoutText("あ".repeat(100), fixedWidth);
    expect(fontSize).toBe(56);
    expect(lines).toHaveLength(5);
    expect(lines[4]).toBe(`${"あ".repeat(13)}…`);
  });

  it("trims surrounding spaces", () => {
    expect(layoutText("  商品  ", fixedWidth).lines).toEqual(["商品"]);
  });
});

describe("renderProductImage", () => {
  it("renders a square PNG with the bundled font", () => {
    const png = renderProductImage(
      "レディース コットンニットカーディガン レッド Mサイズ",
    );
    expect(png.subarray(0, 8)).toEqual(
      Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]),
    );
    expect(png.readUInt32BE(16)).toBe(PRODUCT_IMAGE_SIZE);
    expect(png.readUInt32BE(20)).toBe(PRODUCT_IMAGE_SIZE);
  });
});
