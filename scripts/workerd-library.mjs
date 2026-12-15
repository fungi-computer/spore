import { createRequire } from "node:module";
import { copyFile, mkdir, readFile, writeFile } from "node:fs/promises";
import { dirname, resolve } from "node:path";
import { z } from "zod";

const manifestSchema = z.looseObject({
  name: z.literal("workerd"),
  version: z.literal("1.20260828.1"),
  main: z.literal("lib/main.js"),
  scripts: z.looseObject({ postinstall: z.literal("node install.js") }),
  optionalDependencies: z.record(z.string(), z.string()),
});

/** Keep the maintained loader; Spore already installs its native platform packages. */
export async function bundleWorkerdLibrary({ repository, output }) {
  const local = createRequire(
    resolve(repository, "runtimes/local/package.json"),
  );
  const miniflare = createRequire(local.resolve("miniflare"));
  const source = dirname(miniflare.resolve("workerd/package.json"));
  const manifest = manifestSchema.parse(
    JSON.parse(await readFile(resolve(source, "package.json"), "utf8")),
  );
  if (
    Object.values(manifest.optionalDependencies).some(
      (version) => version !== manifest.version,
    )
  )
    throw new Error("workerd native package versions do not match its loader");
  const directory = resolve(output, "node_modules/workerd");
  await mkdir(resolve(directory, "lib"), { recursive: true });
  // bin/workerd can be replaced with a host binary by upstream postinstall.
  // Only the platform-independent library distribution belongs in this package.
  const files = ["README.md", "lib/main.js", "worker.mjs", "workerd.capnp"];
  for (const file of files)
    await copyFile(resolve(source, file), resolve(directory, file));
  const libraryManifest = { ...manifest };
  delete libraryManifest.scripts;
  delete libraryManifest.bin;
  // Spore owns native optionals; declaring them here makes npm treat them as bundled.
  delete libraryManifest.optionalDependencies;
  libraryManifest.files = [...files, "LICENSE"];
  await writeFile(
    resolve(directory, "package.json"),
    JSON.stringify(libraryManifest, null, 2) + "\n",
  );
  await copyFile(
    resolve(repository, "apps/tui/npm/licenses/LICENSE.workerd"),
    resolve(directory, "LICENSE"),
  );
  return {
    version: manifest.version,
    sourceEntry: resolve(source, manifest.main),
  };
}
