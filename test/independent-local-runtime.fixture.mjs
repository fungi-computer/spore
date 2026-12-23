// A copying install of the built Local runtime. The sandbox refuses host
// JavaScript with a second hard link, and `pnpm deploy` (test:native-frame, the
// packed proof) links the workspace's own dist while it runs beside a proof
// that shares that dist. A proof that enters the sandbox loads this copy.
import { cp, mkdtemp, rm, symlink } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath, pathToFileURL, URL } from "node:url";

export async function installLocalRuntime() {
  const source = fileURLToPath(
    new URL("../../../runtimes/local/", import.meta.url),
  );
  const install = await mkdtemp(join(tmpdir(), "fungi-local-runtime-"));
  for (const name of [
    "package.json",
    "computerd-loopback.cjs",
    "dist",
    "native",
  ])
    await cp(join(source, name), join(install, name), { recursive: true });
  // Dependencies are not host code the sandbox admits by link count.
  await symlink(join(source, "node_modules"), join(install, "node_modules"));
  return {
    load: (module) => import(pathToFileURL(join(install, "dist", module)).href),
    close: () => rm(install, { recursive: true, force: true }),
  };
}
