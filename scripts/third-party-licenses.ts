import { readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
import type { Plugin } from "vite";

const fileName = "third-party-licenses.txt";

/** The package directory of a module, or undefined for this app's own. */
function packageDirectory(moduleId: string) {
  return /^(\0?)(.*\/node_modules\/(?:@[^/]+\/)?[^/]+)\//.exec(moduleId)?.[2];
}

function licenseOf(directory: string) {
  const { name, version, license } = JSON.parse(
    readFileSync(join(directory, "package.json"), "utf8"),
  ) as { name: string; version: string; license?: string };
  const file = readdirSync(directory).find((entry) =>
    /^licen[cs]e(\.|$)/i.test(entry),
  );
  // Fails the build: the notice has to be added by hand.
  if (!file) throw new Error(`No license file in ${name}`);
  const text = readFileSync(join(directory, file), "utf8").trim();
  return `${name} ${version} (${license})\n\n${text}\n`;
}

/**
 * Publishes the licenses of the packages that end up in the browser's bundle.
 * Minification drops most notices, which the licenses ask to keep.
 */
export function thirdPartyLicenses(): Plugin {
  let isServerBuild = false;
  const isBundled = (chunk: { modules: Record<string, unknown> }) =>
    Object.keys(chunk.modules).some(packageDirectory);
  return {
    name: "third-party-licenses",
    apply: "build",
    configResolved(config) {
      isServerBuild = !!config.build.ssr;
    },
    generateBundle(_, bundle) {
      if (isServerBuild) return;
      const directories = new Set<string>();
      for (const output of Object.values(bundle)) {
        if (output.type !== "chunk" || !isBundled(output)) continue;
        output.code = `/*! Third-party licenses: /${fileName} */\n${output.code}`;
        for (const [id, { renderedLength }] of Object.entries(output.modules)) {
          const directory = packageDirectory(id);
          if (directory && renderedLength) directories.add(directory);
        }
      }
      this.emitFile({
        type: "asset",
        fileName,
        source: [...directories]
          .sort()
          .map(licenseOf)
          .join(`\n${"-".repeat(72)}\n\n`),
      });
    },
  };
}
