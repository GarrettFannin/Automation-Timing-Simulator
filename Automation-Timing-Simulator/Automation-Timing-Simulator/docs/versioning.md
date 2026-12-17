# Versions and compatibility

## Version numbers

`MAJOR.MINOR.REVISION`, two digits each: `01.04.07`. The current version is in `package.json`
(`appVersion`) and every project file records the version that saved it (`savedWith`).

| Part | When it goes up | Examples |
|---|---|---|
| MAJOR | Big changes that may need people to re-check their machines | New engine, file format v2 |
| MINOR | Anything that changes files, blocks or results | New block or block version, new file field, a timing fix that changes cycle times |
| REVISION | Fixes that change nothing in files or results | Crash fix, UI fix, faster drawing, wording |

## Before version 01.00.00

Versions `00.xx.xx` are pre-release development versions. Until `01.00.00`, the file formats may still
change between minor versions without automatic upgrade (e.g. 00.03.00 replaced the block format).
From `01.00.00` on, every rule below applies in full.

## Which files open where

| File saved with | App | Opens? |
|---|---|---|
| older or same version | any | Yes. Older files are upgraded in memory (block migrations arrive with phase 1); the file on disk changes only when saved. |
| newer **revision** (01.04.07) | 01.04.02 | Yes, with a note. Only the last number differs. |
| newer **minor or major** (01.05.00) | 01.04.07 | **No.** The app names the version needed: "Install v01.05.00 or later from the share." |

This rule lives in `src/version.ts` and is covered by tests.

## Policing revision releases

A revision must not change the file format, any block's ports or parameters, or any result. The
release check (to be built in phase 1) runs before every release and refuses to publish a revision if:

1. the project file schema or config schema differs from the last release, or
2. any block definition file differs from the last release, or
3. any saved sample machine gives a different cycle time (min, typ or max) than in the last release.

If any of these changed, the release must be a minor version. A bug fix that corrects a wrong timing
therefore goes out as a minor release, so people know their numbers moved.

## Releasing (summary; details in workflow.md)

1. `npm run check` passes.
2. Update `appVersion` in `package.json` and add a `CHANGELOG.md` entry.
3. Commit, tag the commit `v01.04.07`, push.
4. Build the installer from that tag and copy it to the releases folder on the share.
   Never replace an installer that is already there.
