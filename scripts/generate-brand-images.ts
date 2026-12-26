import { readFileSync, writeFileSync } from "node:fs";
import { createCanvas, loadImage } from "@napi-rs/canvas";

// Writes every copy and PNG of the logo from the approved original.
// Edit only assets/brand/logo.svg, then run `npm run generate:brand`.
const original = readFileSync("assets/brand/logo.svg", "utf8");

async function writePng(svg: string, size: number, path: string) {
  // Draws at the final size, so that the vectors are not resampled.
  const image = await loadImage(
    Buffer.from(
      svg.replace('width="120" height="120">', `width="${size}" height="${size}">`),
    ),
  );
  const canvas = createCanvas(size, size);
  canvas.getContext("2d").drawImage(image, 0, 0, size, size);
  writeFileSync(path, await canvas.encode("png"));
}

/**
 * Shopify limits the symbol to 12/16 (900px) of a 1200px icon, which the
 * original exceeds in height. The whole symbol is scaled uniformly, and the
 * center of its visible bounds, (60, 57.5), is moved to the center of the icon.
 */
function forAppStore(svg: string) {
  const [, start, symbol] =
    /^(<svg[^>]*>\s*<rect[^>]*\/>)([\s\S]*)<\/svg>\s*$/.exec(svg) ?? [];
  if (!symbol) throw new Error("Unexpected structure in assets/brand/logo.svg");
  return `${start}<g transform="translate(60 60) scale(0.92) translate(-60 -57.5)">${symbol}</g></svg>`;
}

writeFileSync("public/favicon.svg", original);
writeFileSync("website/logo.svg", original);
await writePng(original, 32, "public/favicon.png");
await writePng(original, 32, "website/favicon.png");
await writePng(forAppStore(original), 1200, "assets/brand/app-store-icon.png");
