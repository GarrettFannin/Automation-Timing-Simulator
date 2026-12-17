/**
 * App version numbers are MAJOR.MINOR.REVISION written as two digits each: "01.04.07".
 *
 * Rules (see docs/versioning.md):
 * - A file saved by an older or equal version always opens (older files are migrated).
 * - A file saved by a newer version opens only if MAJOR and MINOR match; only REVISION may be newer.
 * - Revision releases must not change the file format, block definitions or results.
 *   The release check (planned for phase 1, see docs/versioning.md) will enforce that.
 */

export interface AppVersion {
  major: number;
  minor: number;
  revision: number;
}

const VERSION_PATTERN = /^(\d{2})\.(\d{2})\.(\d{2})$/;

export function parseVersion(text: string): AppVersion {
  const match = VERSION_PATTERN.exec(text.trim());
  if (!match) {
    throw new Error(`"${text}" is not a valid version. Use the form 00.00.00, e.g. 01.04.07.`);
  }
  return { major: Number(match[1]), minor: Number(match[2]), revision: Number(match[3]) };
}

export function formatVersion(v: AppVersion): string {
  const two = (n: number) => String(n).padStart(2, "0");
  return `${two(v.major)}.${two(v.minor)}.${two(v.revision)}`;
}

/** Negative if a < b, 0 if equal, positive if a > b. */
export function compareVersions(a: AppVersion, b: AppVersion): number {
  return a.major - b.major || a.minor - b.minor || a.revision - b.revision;
}

export type OpenDecision =
  | { canOpen: true; fileIsOlder: boolean; fileIsNewerRevision: boolean }
  | { canOpen: false; message: string };

/** Decide whether this app version may open a file saved with `savedWith`. */
export function canOpenFile(appVersionText: string, savedWithText: string): OpenDecision {
  const app = parseVersion(appVersionText);
  const saved = parseVersion(savedWithText);

  const sameMinorLine = app.major === saved.major && app.minor === saved.minor;
  if (compareVersions(saved, app) <= 0) {
    return { canOpen: true, fileIsOlder: compareVersions(saved, app) < 0, fileIsNewerRevision: false };
  }
  if (sameMinorLine) {
    return { canOpen: true, fileIsOlder: false, fileIsNewerRevision: true };
  }
  const needed = formatVersion({ major: saved.major, minor: saved.minor, revision: 0 });
  return {
    canOpen: false,
    message:
      `This file was saved with v${formatVersion(saved)}. ` +
      `This app is v${formatVersion(app)}. Install v${needed} or later from the share to open it.`,
  };
}
