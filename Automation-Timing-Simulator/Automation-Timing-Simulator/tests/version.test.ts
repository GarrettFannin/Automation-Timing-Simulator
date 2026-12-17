import { describe, expect, it } from "vitest";
import { canOpenFile, compareVersions, formatVersion, parseVersion } from "../src/version.js";

describe("version numbers", () => {
  it("parses and formats 00.00.00", () => {
    expect(parseVersion("01.04.07")).toEqual({ major: 1, minor: 4, revision: 7 });
    expect(formatVersion({ major: 1, minor: 4, revision: 7 })).toBe("01.04.07");
  });

  it("rejects other formats", () => {
    expect(() => parseVersion("1.4.7")).toThrow();
    expect(() => parseVersion("01.04")).toThrow();
  });

  it("compares", () => {
    expect(compareVersions(parseVersion("01.04.07"), parseVersion("01.05.00"))).toBeLessThan(0);
    expect(compareVersions(parseVersion("02.00.00"), parseVersion("01.99.99"))).toBeGreaterThan(0);
  });
});

describe("which files an app may open", () => {
  it("opens files from the same or older versions", () => {
    expect(canOpenFile("01.04.02", "01.04.02")).toMatchObject({ canOpen: true, fileIsOlder: false });
    expect(canOpenFile("01.04.02", "01.03.09")).toMatchObject({ canOpen: true, fileIsOlder: true });
    expect(canOpenFile("02.00.00", "01.09.00")).toMatchObject({ canOpen: true, fileIsOlder: true });
  });

  it("opens a file from a newer revision of the same minor version", () => {
    expect(canOpenFile("01.04.02", "01.04.07")).toMatchObject({ canOpen: true, fileIsNewerRevision: true });
  });

  it("refuses files from a newer minor or major version and names the version needed", () => {
    const minor = canOpenFile("01.03.09", "01.04.07");
    expect(minor.canOpen).toBe(false);
    if (!minor.canOpen) expect(minor.message).toContain("Install v01.04.00 or later");
    expect(canOpenFile("01.04.07", "02.00.00").canOpen).toBe(false);
  });
});
