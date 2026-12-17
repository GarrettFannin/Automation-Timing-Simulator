# Automation Timing Simulator

A Windows desktop app for working out machine cycle time. You build a machine from generic,
time-based **function blocks** (pneumatic cylinder, two-hand start, logic, timers, …), link them
by their trigger and status connection points, and the simulator shows the cycle as timing bars and
a digital (bit high/low) timing chart, finds the critical path, and flags waste.

**Current state: phase 0, the contract.** The file formats, the block definition format, the
company defaults file and the version rules are defined, checked by code and covered by tests.
There is no simulation engine or user interface yet; that is phase 1 onward.

## What is in here

| Folder / file | What it is |
|---|---|
| `blocks/` | Block library. One YAML file per block type and version. The editor will draw each block from its file. |
| `config/defaults.yaml` | Company default times (PLC scan, valve response, debounce, …). **Placeholder values for now.** |
| `samples/` | Sample project files (`*.atsproj.yaml`). |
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
npm run check       # typecheck + all tests + check the sample project. Run before every commit.
npm test            # tests only
npm run validate -- path/to/machine.atsproj.yaml   # check a project file
```

`npm run check` must print **OK** at the end. If it prints FAILED, the lines above it say which
file and which line is wrong.

## Read next

- [docs/workflow.md](docs/workflow.md): how changes are made, reviewed and released.
- [docs/file-format.md](docs/file-format.md): the project file, explained line by line.
- [docs/block-guide.md](docs/block-guide.md): how to write a new function block.
- [docs/versioning.md](docs/versioning.md): version numbers and which files open where.
- [docs/decisions.md](docs/decisions.md): decisions made so far and open questions.
- [CHANGELOG.md](CHANGELOG.md): what changed in each version.
