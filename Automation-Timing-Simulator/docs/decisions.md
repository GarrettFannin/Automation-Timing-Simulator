# Decisions and open questions

## Decided

| Topic | Decision | Why |
|---|---|---|
| Platform | Windows 11 desktop app | Everyone on the team uses Windows |
| Tech stack | TypeScript + Electron + React Flow (editor) | No license fees, no Visual Studio needed, one language for engine, editor and blocks |
| Files | Plain YAML text (`*.atsproj.yaml`, `*.block.yaml`, `defaults.yaml`) | Readable, editable in a text editor, clean diffs in Git |
| Timing model | Event-based, all times in ms, min/typ/max ranges | Exact, fast, gives best/typical/worst cycle time |
| Blocks | One YAML file per block type and version; behavior as timed steps; editor draws blocks from the file | New blocks need no UI code; team or Claude can write them |
| Connection kinds | Inputs: trigger / status. Outputs: event / status | Matches PLC thinking (edges vs levels) and lets the editor prevent bad links |
| Debounce | Belongs to each physical signal's block (sensor debounce on the cylinder, etc.); PLC scan and I/O delays are PLC settings | One owner per timing value |
| Versions | 00.00.xx; older app refuses newer files unless only the revision differs | Old files always open; nobody silently loses data |
| PLC brands | Brand-neutral core; export converters per brand, Omron first | Rockwell, Keyence, Mitsubishi, TOYOPUC later |
| Distribution | Installer on the share drive, per-user install, no code signing, no in-app update check | Matches how internal apps are deployed |
| Source of truth | GitHub repo on Garrett's personal account; changes by pull request; Claude delivers zip files for now | Company account access for Claude is hard to get |

## Open questions

- **Which Tack Up actions should the first test model include?** Needed for phase 1.
- **When company defaults change, should old projects keep their times or recalculate?**
  Current behavior: project files store only overrides, so they recalculate with the new defaults.
  Option: save a copy of the defaults used into each project, and flag differences on open.
- **Collision check:** a simple zone per motion, or real geometry? (Zones assumed.)
- **Real default values** for `config/defaults.yaml`: the current numbers are placeholders.
- **PLC scan model detail:** add scan time to every sensor-to-output reaction (planned), or allow per-task scan rates?
