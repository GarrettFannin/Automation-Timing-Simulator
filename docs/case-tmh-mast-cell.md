# Case study: TMH mast tilt-knuckle weld cell

The first real machine built in the simulator, to test how usable the app is on a cell the company has built.
The example file is `tests/fixtures/tmh-mast-cell.atsproj.yaml` (a test fixture; not shipped with the app).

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

A second file, `tests/fixtures/tmh-mast-cell-program-changes.atsproj.yaml`, has the study's **Program changes** (RB1
poised above Pitch 2, one camera job per pallet, RH pick when the LH TK is out of the pick area, pre-pick
pictures during the tool change):

| Steady kit time, U2270 6-rail, cell alone | Study page (12-20) | Simulator | Study README table |
|---|---|---|---|
| Current program | 118.2 s (first kit 122.3) | 118.21 s | 107.8 (kit 3: 122.3) |
| Program changes | 105.4 s, alternating 104.9 / 105.9 (first kit 109.0) | 105.41 s, alternating 104.9 / 105.9 | 101.8 (kit 3: 109.0) |

Both files match the study's page activity by activity. The README's steady values are lower than its own page
gives today (its first-kit values match); the constants may have been retimed after the table was written.
With the pin cell at 108 s, the program-changes cell (105.4 s) would in the long run wait for kits; the 3 kits in
the buffer at the start last the whole 30-kit run, so the file shows the cell alone, as the study does.

## What the simulator was missing, and what was added (00.19.00)

| Gap found | Done |
|---|---|
| No block for a robot or a measured station: every robot path takes its own time | **Robot / task resource** block; **per-step action time** (min / typ / max) |
| Step boxes said only `RB1.move` 15 times | **"does" text** per action, shown on boxes, timing bars and Live view |
| 71 steps laid out by hand is not practical | **Arrange**: one column per device, rows follow the flow |
| Run froze the app for about a minute (speed-up analysis, 80 runs) | Results show at once; analysis runs after with a progress figure; simulation about 2x faster |
| Step times were not in What to speed up | They are now, named by step |
| "Use the names as titles" box nagged on a new file | Only for files from before 00.18.00 |

## The same cell by subsystem (00.22)

`tests/fixtures/tmh-mast-cell-subsystems.atsproj.yaml` (and `-program-changes`) holds the same activities and times split
into six subsystems, each small enough to read on one screen:

| Subsystem | Steps | Devices |
|---|---|---|
| Melton pin cell (supply) | one kit every 108 s | PinCell |
| Infeed: pin cell to Pitch 2 | load, index, crowd | Infeed, Crowder |
| RB1 rail handler | every RB1 move, plus the "LH / RH clear of RB1" gates | RB1 |
| Knuckle supply | pallet, camera, the knuckle picks for both sides | Pallet, Camera |
| LH weld station | clamp, place, tack, weld, inspect, release | Fixture_LH, Weld_LH, TK_LH (shared) |
| RH weld station | the mirror of LH | Fixture_RH, Weld_RH, TK_RH (shared) |

- Rails move through one-place buffers: Pitch 2 outers, rail in each fixture, welded rail ready in each fixture.
- The other gates (camera interlock, TK picks before placing, RB1 clear) are conditions on the other subsystem's
  steps with **the same part** links, so each refers to the same kit.
- The knuckle robots are **shared**: they pick for the knuckle supply and place and inspect for their station.
- The weld stations run one rail at a time, complete at release.
- Result: 118.2 s per kit (105.4 s with the program changes), the same as the one-sequence file. With
  "newest cycle" links the split file gets stuck, which is why "the same part" was added.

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
