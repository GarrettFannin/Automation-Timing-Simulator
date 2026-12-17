import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { dirname, join } from "node:path";

/** Repository root (one level above src/). */
export const ROOT = join(dirname(fileURLToPath(import.meta.url)), "..");

/** The app version, "00.00.00", kept in package.json "appVersion". */
export function appVersion(): string {
  const pkg = JSON.parse(readFileSync(join(ROOT, "package.json"), "utf8")) as { appVersion: string };
  return pkg.appVersion;
}
