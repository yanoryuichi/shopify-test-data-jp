import path from "node:path";
import { createCanvas, GlobalFonts } from "@napi-rs/canvas";

export const PRODUCT_IMAGE_SIZE = 1024;
const PADDING = 96;
const MAX_WIDTH = PRODUCT_IMAGE_SIZE - PADDING * 2;
const MAX_LINES = 5;
const FONT_SIZES = [120, 80, 56] as const;
const LINE_HEIGHT = 1.3;
const ELLIPSIS = "…";
const BACKGROUND = "#f1f2f4";
const FOREGROUND = "#202223";
const FONT_FAMILY = "TestDataJP Noto Sans JP";
const FONT_PATH = path.resolve(
  process.cwd(),
  "assets/fonts/NotoSansJP-Bold.otf",
);

let fontRegistered = false;

function ensureFont() {
  if (fontRegistered) return;
  if (!GlobalFonts.registerFromPath(FONT_PATH, FONT_FAMILY)) {
    throw new Error("Failed to load the product image font");
  }
  fontRegistered = true;
}

type Measure = (text: string) => number;

const segmenter = new Intl.Segmenter("ja", { granularity: "grapheme" });

function graphemes(text: string) {
  return Array.from(segmenter.segment(text), ({ segment }) => segment);
}

/**
 * Wraps text by measured width, one grapheme at a time (no line-breaking
 * rules). Spaces at the start of a wrapped line are dropped.
 */
export function wrapText(text: string, measure: Measure, maxWidth: number) {
  const lines: string[] = [];
  let line = "";
  for (const char of graphemes(text)) {
    if (line === "" && lines.length > 0 && /^\s$/.test(char)) continue;
    const next = line + char;
    if (line !== "" && measure(next) > maxWidth) {
      lines.push(line);
      line = /^\s$/.test(char) ? "" : char;
    } else {
      line = next;
    }
  }
  if (line !== "") lines.push(line);
  return lines;
}

function truncateLine(line: string, measure: Measure, maxWidth: number) {
  const chars = graphemes(line);
  while (chars.length > 0 && measure(chars.join("") + ELLIPSIS) > maxWidth) {
    chars.pop();
  }
  return chars.join("").trimEnd() + ELLIPSIS;
}

export type TextLayout = { fontSize: number; lines: string[] };

/**
 * Picks the largest font size whose wrapped text fits in MAX_LINES; otherwise
 * uses the smallest size and ends the last line with an ellipsis.
 */
export function layoutText(
  text: string,
  measureAt: (fontSize: number) => Measure,
): TextLayout {
  const title = text.trim();
  for (const fontSize of FONT_SIZES) {
    const lines = wrapText(title, measureAt(fontSize), MAX_WIDTH);
    if (lines.length <= MAX_LINES) return { fontSize, lines };
  }
  const fontSize = FONT_SIZES[FONT_SIZES.length - 1];
  const measure = measureAt(fontSize);
  const lines = wrapText(title, measure, MAX_WIDTH).slice(0, MAX_LINES);
  lines[MAX_LINES - 1] = truncateLine(lines[MAX_LINES - 1], measure, MAX_WIDTH);
  return { fontSize, lines };
}

/** Renders the product title as a square PNG. */
export function renderProductImage(title: string): Buffer {
  ensureFont();
  const canvas = createCanvas(PRODUCT_IMAGE_SIZE, PRODUCT_IMAGE_SIZE);
  const ctx = canvas.getContext("2d");
  const measureAt = (fontSize: number): Measure => {
    ctx.font = `${fontSize}px "${FONT_FAMILY}"`;
    return (text) => ctx.measureText(text).width;
  };
  const { fontSize, lines } = layoutText(title, measureAt);

  ctx.fillStyle = BACKGROUND;
  ctx.fillRect(0, 0, PRODUCT_IMAGE_SIZE, PRODUCT_IMAGE_SIZE);
  ctx.font = `${fontSize}px "${FONT_FAMILY}"`;
  ctx.fillStyle = FOREGROUND;
  ctx.textAlign = "center";
  ctx.textBaseline = "middle";
  const lineHeight = fontSize * LINE_HEIGHT;
  const top = (PRODUCT_IMAGE_SIZE - lineHeight * lines.length) / 2;
  lines.forEach((line, index) => {
    ctx.fillText(
      line,
      PRODUCT_IMAGE_SIZE / 2,
      top + lineHeight * (index + 0.5),
    );
  });
  return canvas.toBuffer("image/png");
}
