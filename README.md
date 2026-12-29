# Automation Timing Simulator

A Windows desktop app for estimating the steady-state cycle time and throughput of custom machines,
finding the bottleneck, and catching logic errors before the machine is built. A machine is a set of
**function blocks** (devices: pneumatic cylinders, servo axes, operators, robots and task resources, processes) and
**steps** (what happens for each part, with conditions on device states, positions and other steps).

**Current state: phases 1-4 (v00.24.12).** A Windows app to build a machine with boxes and lines (step chart
and device diagram), live problem checking, and Run (F5) for cycle time (best / typical / worst), parts per hour,
waiting, interlock holds, deadlocks and collisions, what to speed up, which uncertain values matter, the spread,
and timing bars with a bit chart and a time cursor. Station templates. The same results from the command line.
See [docs/app.md](docs/app.md).

## What is in here

| Folder / file | What it is |
|---|---|
| `app/` | The desktop app: `main.ts` (window, menu, files), `preload.ts` (bridge), `renderer/` (the editor, React + React Flow). |
| `build/` | The app icon (`icon.ico`, the TOASE logo "O") used by the installer build; `make_icon.py` redraws it. |
| `blocks/` | Block library. One YAML file per block type and version. The editor draws each block from its file. |
| `config/defaults.yaml` | Company default times (PLC scan, valve response, debounce, …). **Placeholder values for now.** |
| `samples/` | What *Examples…* in the app offers: the manual `building-machines-manual.html` (also Help → Manual) and its two example machines. |
| `tests/fixtures/` | Machines used by the tests and the command-line examples (not shipped with the app). |
| `templates/` | Station templates that come with the app. |
| `src/` | TypeScript source: file schemas, loading, checking, version rules. |
| `tests/` | Automated tests (`npm test`). |
| `docs/` | File format, block-writing guide, versioning rules, development workflow. |

## Set up a PC (one time)

All free, no Visual Studio needed.

1. Install **Node.js 22 LTS or later** from <https://nodejs.org> (Windows installer, defaults are fine).
2. Install **Git for Windows** from <https://git-scm.com>.
3. Install **VS Code** from <https://code.visualstudio.com> (optional but recommended; also install its "YAML" extension by Red Hat).
4. Get the code and install the packages:

   ```
   git clone https://github.com/GarrettFannin/Automation-Timing-Simulator.git
   cd Automation-Timing-Simulator
   npm install
   ```

## Everyday commands

```
npm run app         # build and open the app
npm run dist        # build the Windows installer into release\  (on a Windows PC)
npm run check       # typecheck + all tests + check the sample projects. Run before every commit.
npm run simulate -- tests/fixtures/tackup-swing-arms.atsproj.yaml   # simulate a machine (logic checks included)
npm run logic -- tests/fixtures/tackup-deadlock.atsproj.yaml        # logic checks only
npm run report -- tests/fixtures/tackup-swing-arms.atsproj.yaml     # HTML report (open the .html file in a browser)
npm test            # tests only
npm run validate -- path/to/machine.atsproj.yaml   # check a project file
npm run find-replace -- machine.atsproj.yaml --param sensor_debounce   # find (and, with --set / --apply, change) values
npm run fill-defaults -- machine.atsproj.yaml      # add company defaults for missing values (preview; --apply saves)
```

On Windows PowerShell, if `npm` gives "running scripts is disabled", type `npm.cmd` instead of `npm`.

`npm run check` must print **OK** at the end. If it prints FAILED, the lines above it say which
file and which line is wrong.

## Read next

- [docs/app.md](docs/app.md): using the app, and building the installer.
- [docs/workflow.md](docs/workflow.md): how changes are made, reviewed and released.
- [docs/file-format.md](docs/file-format.md): the project file: blocks, steps and conditions.
- [docs/engine.md](docs/engine.md): how the simulation works and what the results mean.
- [docs/logic-checks.md](docs/logic-checks.md): what the logic checks find and how.
- [docs/results.md](docs/results.md): the HTML report, bottleneck, sensitivity and spread.
- [docs/block-guide.md](docs/block-guide.md): how to write a new function block.
- [docs/versioning.md](docs/versioning.md): version numbers and which files open where.
- [docs/case-tmh-mast-cell.md](docs/case-tmh-mast-cell.md): the TMH mast weld cell built in the simulator, and what it showed.
- [docs/decisions.md](docs/decisions.md): decisions made so far and open questions.
- [CHANGELOG.md](CHANGELOG.md): what changed in each version.
