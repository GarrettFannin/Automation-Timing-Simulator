# Development workflow

## Source of truth

- The **GitHub repository** `GarrettFannin/Automation-Timing-Simulator` is the only official copy
  of the code, blocks, default config, samples and docs.
- The **main** branch is the current official version. Every release is a **tag** (`v01.04.07`),
  so any installed version can be rebuilt exactly.
- The **share drive** holds installers only. Nobody edits code there, and a released installer is never replaced.
- Laptops, zip files and Claude's workspace are working copies, never the source of truth.

## Making a change (anyone)

1. Get the latest main: `git checkout main` then `git pull`.
2. Make a branch named for the change: `git checkout -b add-vacuum-cup`.
3. Make the change. Run `npm run check` until it ends with **OK**.
4. Commit with a short message saying what and why: `git commit -am "Add vacuum cup block"`.
5. Push the branch and open a pull request on GitHub: `git push -u origin add-vacuum-cup`.
6. Someone other than the author reviews and approves it, then merges it into main.

Rules: nobody commits straight to main; every change goes through a pull request; `npm run check` must pass.
(On a free personal GitHub account these rules can't be enforced by GitHub, so the team keeps them by agreement.
Moving the repository to a paid team account later turns them into enforced settings.)

## Changes made by Claude (zip file workflow, for now)

Claude can't reach the GitHub repository from its workspace yet, so changes arrive as zip files.

1. Ask Claude for the change in a chat.
2. Claude makes it, runs `npm run check`, and sends a zip of the **whole repository** (without
   `node_modules`) plus a note of what changed and which files.
3. You apply it on a branch:

   ```
   git checkout main
   git pull
   git checkout -b claude/<short-name>
   ```

   Delete everything in the folder except `.git` and `node_modules`. Then open the zip, go into its
   `Automation-Timing-Simulator` folder, and copy everything in there into your repository folder.
   (A whole-repository zip means deleted files are also removed, and nothing is left half-updated.)
4. Check it: `npm install` (only needed if `package.json` changed), then `npm run check`.
5. Look at what changed: `git status` and `git diff` (or the Source Control panel in VS Code).
   Anything you don't expect, ask Claude about before committing.
6. Commit, push the branch, and open a pull request as above. Approve and merge.

Before asking Claude for the next change, tell it about any changes your team merged since its last
zip (or attach a zip of the current main), so Claude always starts from the latest version.

When Claude gets GitHub access later, steps 3 to 6 become: Claude pushes a branch and opens the pull
request; you review and merge.

## Releasing

1. On an up-to-date main, run `npm run check`.
2. Set the new `appVersion` in `package.json` (see [versioning.md](versioning.md) for which number goes up)
   and add a `CHANGELOG.md` entry. Commit through a pull request.
3. Tag the merged commit: `git tag v01.04.07` then `git push --tags`.
4. Build the installer from the tag on a Windows PC: `git checkout v01.04.07`, `npm ci`, `npm run dist`.
   Copy `release\Automation-Timing-Simulator-Setup-01.04.07.exe` to the releases folder on the share.
   Keep every earlier installer there for rollback (uninstall, then install the older one).
5. Email the team: version, what changed, link to the share folder.

## Backup

GitHub keeps the full history, and every clone is a complete copy. For extra safety, a scheduled
`git clone --mirror` to the share costs nothing.
