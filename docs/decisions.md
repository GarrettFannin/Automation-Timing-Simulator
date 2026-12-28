# Decisions and open questions

## Decided

| Topic | Decision | Why |
|---|---|---|
| Platform | Windows 11 desktop app | Everyone on the team uses Windows |
| Tech stack | TypeScript + Electron + React Flow (editor) | No license fees, no Visual Studio needed, one language for engine, editor and blocks |
| Files | Plain YAML text (`*.atsproj.yaml`, `*.block.yaml`, `defaults.yaml`) | Readable, editable in a text editor, clean diffs in Git |
| Timing model | Event-based, all times in ms, min/typ/max ranges | Exact, fast, gives best/typical/worst cycle time |
| Purpose | Estimate steady-state cycle time / throughput, find bottlenecks, catch logic errors, for custom machines with uncertain processes | Most machines are new; early estimates drive quoting and design |
| Blocks | One YAML file per device type and version: states, actions of timed phases, axis moves; editor draws blocks from the file | New blocks need no UI code; team or Claude can write them |
| Standard signals | Every action automatically has `started` and `done`; blocks add only special moments (e.g. clear_for_motion) | Consistent naming, short block files (like PLCopen Execute / Done / Busy) |
| Steps | Machine behavior is a list of steps per part: start conditions (device states, positions, other steps, previous part, moments + delay), actions, completion | Matches sequence-of-operations thinking; makes interlocks visible and checkable |
| Multiple parts | Simulate parts back to back until the timing repeats; cycle time = steady-state interval | Machines start new parts while downstream parts finish |
| Physical dependencies | Signals (AND/OR/NOT between devices), interlocks on device actions (hold by default, fault optional), and "never" rules checked continuously | Steps describe the sequence; hardware interlocks and collisions must be modelled and checked independently of it |
| Transfers | Conveyors, shuttles, robots and manual moves are devices with actions (time, started, done, busy) | One model for everything; shared devices queue automatically |
| Debounce | Belongs to each physical signal's block (sensor debounce on the cylinder, etc.); PLC scan and I/O delays are PLC settings | One owner per timing value |
| Versions | 00.00.xx; older app refuses newer files unless only the revision differs | Old files always open; nobody silently loses data |
| PLC brands | Brand-neutral core; export converters per brand, Omron first | Rockwell, Keyence, Mitsubishi, TOYOPUC later |
| Distribution | Installer on the share drive, per-user install, no code signing, no in-app update check | Matches how internal apps are deployed |
| Default values | Projects store every value in full; company defaults are copied only when a block is placed. Bulk changes by find and replace (preview, then apply). No project variables. | Updating defaults must never silently change a project |
| Editor | Two diagrams: a step chart (what happens per part) and a device diagram (interlocks, signals, rules). Lines drawn between boxes write conditions into the file; the panels edit the same conditions as a tree | Sequence and hardware logic are different questions; one picture for each stays readable |
| Lines in the step chart | A line means "waits until done"; a line to a step above means the part ahead | The common case in one drag; the part-ahead rule avoids drawing an instant deadlock |
| App updates | A new installer over the old one; no in-app update check; files and templates are never touched | Matches the share-drive release process |
| Templates | Template = steps + the devices they use + their signals; inserted copies are renamed where names clash | Stations repeat across machines; renaming everywhere keeps copies independent |
| Cycles and parts | A cycle is one pass through the steps; steps marked Part complete finish parts (one or more each, several per cycle). Start and Repeat are shown; the next cycle waits for the cycle-complete step by default. No goto | Machines that make 2+ parts per cycle; one-at-a-time is what most stations do, and the hidden overlap caused confusing results. A goto would make cycle time path-dependent and weaken the checks; structured branches can come later |
| Messages | Steps are named as the person typed them everywhere; the id only when a step has no name | One name per thing |
| Source of truth | GitHub repo on Garrett's personal account; changes by pull request; Claude delivers zip files for now | Company account access for Claude is hard to get |

## Open questions

- **Real Tack Up numbers**: speeds (mm/s or mm/min?), swing arm stroke times, carriage positions. The sample uses placeholders.
- **Conveyor buffers and part tracking** (which part is at which station): planned with the "more devices" phase.
- **Company name** for the installer (the app icon is in `build/icon.ico` since 00.22.01).
- **Collision check:** a simple zone per motion, or real geometry? (Zones assumed.)
- **Real default values** for `config/defaults.yaml`: the current numbers are placeholders.
- **PLC scan model detail:** add scan time to every sensor-to-output reaction (planned), or allow per-task scan rates?
