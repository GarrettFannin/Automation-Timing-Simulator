# Case study: TMH mast tilt-knuckle weld cell

The first real machine built in the simulator, to test how usable the app is on a cell the company has built.
The example file is `samples/tmh-mast-cell.atsproj.yaml` (Examples… in the app).

## Source

The cycle time study handoff of 2026-12-20 (`Mast_cell_cycle_study_handoff_2026-12-20.zip`): the README, the gate
notes (waterfall_gates.md) and the study's own model (waterfall_page.html), built from the PLC logs of 12-14 and
12-16, the videos and the people on site. The file models the cell as it is today: 6-rail kit, single knuckle
U2270 (the part in the video, arcs 38 s LH / 39 s RH, 3 tacks, angle picture on, no dress, no options).

## How it is built

| Cell | In the file |
|---|---|
| Melton pin cell, one kit every 108 s | Subsystem **PinCell**, one 108 s step, puts the kit into buffer **PinCellKits** (10 places, 3 at the start) |
| ST1 infeed (pin cell to Pitch 1, Pitch 1 to Pitch 2), crowder | Devices **Infeed**, **Crowder** |
| RB1 GP600 rail handler | Device **RB1** |
| ST3 fixtures LH / RH | **Fixture_LH**, **Fixture_RH** |
| RB2B / RB3B weld robots | **Weld_LH**, **Weld_RH** |
| RB2A / RB3A knuckle robots, JOSY inspection | **TK_LH**, **TK_RH** |
| Knuckle camera | **Camera**, with an interlock: no picture while either weld robot is working |
| ST2 knuckle pallet loop | **Pallet** |

All devices are the new **Robot / task resource** block. Each of the 71 steps of the Weld cell is one activity of
the study's model, with its measured time and a short "does" text. One cycle is one kit; the knuckle picks for a
kit run while the kit before is welded, so cycles overlap. Waits on the kit before use "previous cycle".

## Result

| | Study's model | Simulator |
|---|---|---|
| Steady cycle per kit | 118.2 s | **118.21 s** |
| Start of every activity in a steady kit | | same to 0.05 s, except two zero-time "RB1 clear" markers (about 1.2 s later, no effect on anything after them) |
| Bottleneck | weld cell (pin cell 108 s) | weld cell; What to speed up puts the LH arc first (-3.8 s for 10 %) |

The study's README quotes 107.8 s for the current program (kit 3: 122.3 s). Its own page, run with every option
off, gives 118.2 s (and 122.3 s for one early kit), and that is what this file reproduces. Worth asking which
settings the 107.8 s used: the constants may have been retimed after the README table was written.

## What the simulator was missing, and what was added (00.19.00)

| Gap found | Done |
|---|---|
| No block for a robot or a measured station: every robot path takes its own time | **Robot / task resource** block; **per-step action time** (min / typ / max) |
| Step boxes said only `RB1.move` 15 times | **"does" text** per action, shown on boxes, timing bars and Live view |
| 71 steps laid out by hand is not practical | **Arrange**: one column per device, rows follow the flow |
| Run froze the app for about a minute (speed-up analysis, 80 runs) | Results show at once; analysis runs after with a progress figure; simulation about 2x faster |
| Step times were not in What to speed up | They are now, named by step |
| "Use the names as titles" box nagged on a new file | Only for files from before 00.18.00 |

## Still missing (for discussion)

1. **Variants**: the study compares options (program changes, arc shield, dress, buffer stands, conveyor,
   outfeed inspection) and kit types (8-rail QFV, two-knuckle). Today each needs its own copy of the file. A
   "scenarios" feature (one file, named sets of changed values and steps) would make this a few clicks.
2. **Part types / recipes**: step times depend on the kit (rails, knuckles, arc times). No way yet to run a mix.
3. **Look-ahead rule**: the study does not start a picture unless it can finish before the next arc. The
   simulator can only wait, not look ahead. No effect on today's cell; it matters with an arc shield off.
4. **Waits on the next cycle** (Pitch 2 waits for the next kit to arrive): left out; no effect in steady state.
5. **Seconds**: long times are typed in ms (38000). A seconds option per field would read better for cells.
6. **Pin cell "100 % busy"** in the busy chart is its share of its own 108 s cycle, not the machine's. Needs a
   clearer label.
7. **Spread**: the logs give ranges, but the file uses single values, so the spread analysis has nothing to do.
   Entering min / typ / max from the logs would show how much the cycle varies.
8. Downtime, operator breaks and shift patterns are not modelled.
