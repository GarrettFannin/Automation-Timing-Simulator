# Changelog

Versions are `MAJOR.MINOR.REVISION`, two digits each. See [docs/versioning.md](docs/versioning.md).

## 00.24.12

No change to files or results.

- The manual is now built into the app, so it opens whatever is in the installed resources folder (00.24.11 said
  "The manual was not found" when `samples/building-machines-manual.html` was missing there). Examples… and
  Help → Manual write it to the temp folder and open it in the web browser.
- The build's start-up self-test also opens the manual.

## 00.24.11

No change to files or results.

- **Examples…** now offers the manual *Building machines in the Automation Timing Simulator* (opens in your web
  browser; also Help → Manual) and its two example machines: a small weld fixture, and a load station, robot weld
  cell and unload station joined by two conveyors and two permissions.
- The earlier examples (Tack Up, clamp-slide, weld line, TMH mast cell…) are no longer shipped with the app. They
  moved to `tests/fixtures/`, where the tests and the command-line examples use them.
- `samples/examples.json` lists what Examples… shows; other files left in `samples/` (say from copying a new
  version over an old folder) are ignored.

## 00.24.10

No change to files or results.

- Lines join the boxes again (00.24.09 stopped them short of a selected box). Instead, the selected box's thick
  outline is drawn inside the box, so it never covers a line.
- Line routing: a line running along a box stays at least 10 px from it in every lane (lines in a shared gap could
  come within 4 px). Arrange may pick slightly different layouts.

## 00.24.09

No change to files or results.

- Step chart, device diagram and machine overview: lines stop short of a selected box (17 px, plus the arrowhead),
  so its thick outline no longer covers their ends; the gap still shows at half zoom. Other boxes are unchanged.

## 00.24.08

No change to files or results.

- Step table and device table: a row scrolled into view (picked on the chart, arrow keys) is no longer hidden under
  the header row, so the first row (e.g. Carriage_3) shows; a cell scrolled into view sideways is no longer hidden
  under the frozen columns.

## 00.24.07

No change to files or results.

- A step or device picked on the chart puts the table's cursor on its Step / Device cell, whatever column the cursor
  was in (it stayed in that column, e.g. on an empty Description cell). An interlock line picked on the device
  diagram puts it on that interlock's Until cell.

## 00.24.06

No change to files or results.

- Step table and device table: **Ctrl+click** adds a step / device to the picked ones, or takes it out;
  **Shift+click** picks the rows from the cursor to the click. Picked rows are tinted, and exactly those boxes are
  selected on the chart (which zooms to them). Delete deletes the picked steps / devices (each with all its rows).
- Boxes picked on the chart with Shift or Ctrl are picked in the table too (tinted rows), without zooming.

## 00.24.05

No change to files or results.

- Step chart and device diagram: the selected box's outline is twice as thick (6 px).
- Picking rows in the step table or the device table selects exactly those steps / devices on the chart above
  (the boxes picked before are let go) and zooms to and centers them (at most 100 %). Several rows (Shift+click,
  Shift+arrows) select all their steps / devices. Picking a box on the chart does not zoom.

## 00.24.04

No change to files or results.

- Interlocks are entered and changed only in the side panel. The device table's Interlock: holds, Until and If
  blocked columns are shown (dark grey), not typed, so the table, side panel and diagram always agree.
- Device table: the cursor on an interlock row scrolls the side panel to that interlock and outlines it. Picking an
  interlock line on the diagram puts the table's cursor on its row.
- **+ Interlock** (table and side panel) starts a new interlock in the side panel with nothing filled in (yellow);
  the table shows it as a yellow row. It is added once its action, a device and a state are chosen. Before, the
  table's new row was not seen by the side panel, and the side panel filled in a device and state by itself.
- Drawing a line from one device to another on the diagram starts the same new interlock, with that device chosen.

## 00.24.03

Display only.

- Charts: the hand cursor for dragging boxes and the chart background is now dark with a white rim. The white Windows
  hand was hard to see over the white boxes.

## 00.24.02

Display only.

- Device table: an interlock condition that uses positions, distances or mixed and / or was shown as a grey, empty
  cell. It is now shown as text (dark grey, italic; hover: edit it in the side panel), like an interlock that only
  applies to moves into a range.

## 00.24.01

Display only.

- The selection is a bold solid blue box, the same size and place as the dashed match marks: the selected box on
  the step chart and device diagram, and the cursor cell in the step and device tables (it no longer fades when
  the table does not have the focus).

## 00.24.00

Files from this version with changed device table widths need 00.24 or later (view.deviceTable); results unchanged.

- **Device table** under the device diagram (▤ Table on Devices & interlocks), in the step table's design: one
  row per device (Device, Type, Subsystem, Shared, Description, Positions, Settings), then a row for each further
  interlock (Interlock: holds, Until, If blocked). Selecting a row shows the device in the side panel, where its
  own settings (they differ by type) are edited; the Settings column is a read-only summary.
- "Until" is typed like Starts when: device states and signals, "not", one kind of and / or ("ClampL is extended
  and ClampR is extended", "Door is not open", "signal Guard_ok"). Conditions with positions or distances, and
  interlocks only for moves into a range, show read-only (edit them in the side panel).
- **+ Device** (choose the type first) adds a device with the company defaults and no name yet (yellow until you
  type one; untitled_dev_N in the file). **+ Interlock** adds an empty row, added once its action and condition are
  given; it waits by default. **Delete**: a device's first row takes the device with its interlocks, other rows one
  interlock.
- Same colours, black grid, yellow problems, frozen first three columns, Show matches (F3), column widths saved
  with the file. Positions are grey for devices that are not axes; Subsystem and Shared show on machines with
  subsystems.

## 00.23.12

Display only.

- Step table: the help line "Type to edit · Enter / Tab to move · …" is gone from the toolbar (it is in docs/app.md).

## 00.23.11

Display only.

- **Show matches**: the step or device under the step table's cursor is marked wherever else it appears, with a
  dashed blue outline (names inside Starts when / Waited for are underlined). The toolbar says how many more
  places there are; **F3 / Shift+F3** jump to the next / previous one. Works on a Device cell, a Step cell, or a
  Starts when / Waited for cell (the steps, else the devices, it names).
- The step chart marks the same way the step boxes that use the device or wait for the step (from the table's
  cursor while the table is open, else from what is selected on the chart). The device diagram marks the device,
  or the devices of the selected step.
- A **Show matches** checkbox on the table's toolbar turns it off (kept between sessions).

## 00.23.10

Display only.

- Step table: the Delete button sits level with the other toolbar buttons (it was 4 px low).

## 00.23.09

- Step table: one **Delete** button instead of Delete row and Delete step. It deletes what is on the selected
  rows: a step's first row is the step, which goes with all its actions; any other row is that one action.
  Ctrl+- / Shift+Delete do the same; Ctrl+Z undoes.

## 00.23.08

- Run (F5) no longer switches to the Results tab: you stay where you are, and the step boxes, the step table and
  Results update. A short message gives the typical cycle time when the run is done.

## 00.23.07

Display only.

- Step table: all text in cells you can edit is black. The device's own time in Set time and the "after …
  (step above)" in an empty Starts when stay in italics, so they still read as "not typed here".

## 00.23.06

Display only.

- Step table: the first three columns (No., Step, Description; or No., Subsystem, Step on the whole machine) stay
  in place when the table scrolls left and right, with a heavier line after them.

## 00.23.05

Files and results are unchanged.

- **Step table colours**: steps alternate between two light blues; cells that cannot be filled are grey and blank
  (no more "—"); every grid line is black. **Text colour tells where a value comes from**: typed by you black,
  worked out by the app dark grey (No., Start, Waited for, Sim time, Start delay, the device's own time, the
  "after … (step above)" hint), from a run that is out of date light grey.
- **Yellow: to fill in, or not acceptable** (hover for why): a new step's title, Device and Action; a Starts when
  naming a step that is gone; a device or action that does not exist; a missing or unknown position (To); a
  time range out of order.
- **Nothing is filled in for you**: + Step adds an empty step (its title is held as untitled_N, shown blank and
  yellow, and "untitled" on the step chart, until you type one); + Action adds an empty row that becomes an action
  once Device and Action are both chosen. The chart's new steps are untitled too.
- **New device from the table**: typing a name that is not a device asks "Create it as [type]" (you choose the
  type; company defaults), or leave it yellow. Excel import no longer makes up Robot devices for unknown names:
  add them on the Devices sheet with a Type; otherwise their rows come in yellow and are listed.
- **Out of date**: the Run button turns amber, "Run ● out of date", when something that can change the results
  changed since the last run (hover: what). Moving boxes, column widths, names, descriptions, notes and "does"
  texts do not count; undoing back clears it. The grey run values and "(out of date)" follow the same rule.

## 00.23.04

Display only; files and results are unchanged.

- Step table and Excel: **Time (s)** is now **Set time (s)**, **Ran (s)** is **Sim time (s)**, **Late (s)** is
  **Start delay (s)**. Sheets with the old "Time (s)" title still import.

## 00.23.03

Excel only; files and results are unchanged.

- Export to Excel includes **Start (s)** from the last run (grey, before Time (s)), on each step's first row. It is
  for reading and is not read back on import. Left out, with a note, when there has been no run or the machine
  has changed since it.

## 00.23.02

Display only.

- Step table: **Start (s)** moved to the right, as the first of the time columns: … To | Start (s) | Time (s) |
  Ran (s) | Late (s) | Min | Max. Shown after a run, on the step's first row.

## 00.23.01

Display only.

- Step table: the extra action rows of a step are no longer indented (no ↳ in the Device column). The step's
  shaded first row and the line above each step still mark where a step begins.

## 00.23.00

Files from this version with changed column widths need 00.23 or later (new `view` section); results unchanged.

- **Delete row** in the step table (button, Ctrl+- or Shift+Delete): deletes the selected rows. A row is one
  action; a step whose rows all go (or a gate step, which has one row) is deleted. Ctrl+Z undoes. Delete alone
  still clears cells.
- **Column widths**: drag the right edge of a column header to make it wider or narrower; double-click the edge
  for the standard width. Widths you change are saved with the file (`view: stepTable: widths`), so the table
  opens the same way next time and on other PCs.

## 00.22.07

Display only; files and results are unchanged.

- **Step table like the step boxes**: the step's row is shaded as its header; a step's other actions are
  indented under it (↳), and every Device cell has the device type's colour stripe.
- Two columns from the last run, next to Time (s): **Ran (s)**, how long the action ran, and **Late (s)**, how
  long after its step it started (hover for why). Shown only after a run, grey after an edit, not exported.
  Hover on Start (s) shows how long the step took.
- New example **Weld fixture, several actions per step**: locate and clamp (three cylinders, the clamps after
  the locating pin is clear), a check gate, weld with gas purge and fume extraction, cool while the robot goes
  home, unclamp then pull the pin.

## 00.22.06

Display only; files and results are unchanged.

- **Step boxes as a header and its actions.** The header is the step: number, title, its time in the last run,
  and the conditions on other subsystems or signals. Under it, indented, one line per action: a stripe in the
  device type's colour (Motion, Process, Operator, ...), Device.action, what it does, and its time: the time it is
  set to before a run (≈ where it depends on travel), the time it ran after a run, with "+1.8" when it started
  late (hover for why: device busy with which step, or held by its interlock). Times turn grey when the machine
  has changed since the run.
- A step with no actions says "Gate: no time". A step with its own completion condition says "Ends when: ...".
- Long texts stay on one line ("…"; the whole text on hover), so most boxes are shorter than before.
- **⊟ Collapse all** on the step chart: each step on one line (title, devices, time). Box positions stay.

## 00.22.05

Excel only; project files and results are unchanged.

- **Renaming in Excel**: a hidden *Key (do not edit)* column on the Steps and Devices sheets keeps each title as
  exported. A title changed in Excel is imported as a rename, everywhere (lines, interlocks, other subsystems,
  Starts when cells still using the old name), not as a new step plus a missing one. Swaps work; a rename onto an
  existing name is refused and that step is not offered for deletion; a copied row is a new step.
- **The Devices sheet is read back**: Description, Subsystem, Shared, Positions (`home=0; work=2500`) and Settings
  (`extend_time=900/1000/1200`), and new devices of any type. Bad values are listed and not imported.
- The Devices sheet exports positions with their values, the Shared flag and all settings.

## 00.22.04

Arrange only; files and results are unchanged.

- Arrange uses the room it has. "At least 5 boxes per column" is now a preference, not a rule: Arrange tries the
  layout with short columns joined and with them kept, and keeps the better one. TMH knuckle supply goes from one
  column of 16 steps to three (TK_LH, Camera / Pallet, TK_RH), with lines no longer on top of each other.
- Lines running side by side in one gap for a long stretch (bundles) now count against a layout, as well as
  lines lying exactly on top of each other. Also on the device diagram.
- Width costs more only once a chart is wider than about 0.8 × its height, so tall charts may spread out. The
  one-sequence TMH mast cell: 8 columns instead of 5, 700 px shorter, about half the bundled lines.
- Faster line-overlap counting (Arrange on the 71-step mast cell: about 2 s).

## 00.22.03

Display only; files and results are unchanged.

- Every line is now drawn square in the gaps between boxes, like the step chart's:
  - step chart: also the line into Repeat and the "next cycle" loop back to Start (round the left of every box);
  - Devices & interlocks: interlock, signal and rule lines run from the right side of a box to the left side of
    the next; a line going back round to a box on its left passes under the boxes;
  - Machine overview: part lines (puts / takes parts) left to right, "reads" lines top to bottom.
- Lines leaving or entering one box use their own points along its edge; lines sharing a gap are spread apart.
- Arrange on the device diagram scores layouts by these routed lines.

## 00.22.02

Installer only; files and results are unchanged.

- New app icon: the TOASE logo "O" (red ball, gray swooshes) on a white rounded tile, so it shows the same on a
  light or dark taskbar. Each Windows size (16 to 256 px) is drawn at that size. `build/make_icon.py` redraws it.

## 00.22.01

Installer only; files and results are unchanged.

- The app has its own icon (program file, window, taskbar, installer, uninstaller).
- The installer makes a Start menu entry and a desktop shortcut, both named *Automation Timing Simulator*, with
  the app id set so that a pin to Start or the taskbar is the same app as the running window. Updates keep the
  shortcuts and pins (same folder, same names, same id). Windows 11 does not allow an installer to pin an app;
  each person pins it once (see docs/app.md).
- Build: the program file now gets its icon and version details; only code signing is skipped
  (`signExecutable: false` instead of `signAndEditExecutable: false`).

## 00.22.00

A big machine can be split into stations that each stay small. Files from this version with these settings need
00.22 or later.

- **"The same part" between subsystems** (Machine settings → *Steps of other subsystems mean*; in the file
  `simulation.crossSubsystem: samePart`): a condition on another subsystem's step means that step for the same
  part, followed through the buffers, so subsystems may work ahead or behind each other. The default, *its newest
  cycle*, is unchanged, so existing files give the same results. The step table's "Waited for" follows it.
- **Shared devices** (device panel → *Shared by several subsystems*; `shared: true`): steps of several subsystems
  may command the device (a robot that picks for one subsystem and places for another). It does one task at a
  time and is drawn in every subsystem that commands it. "after" moments of a shared device are kept per part.
- **Mirror a subsystem** (subsystem panel → Mirror…): copies its steps, its own devices and its buffers with one
  text replaced everywhere (LH → RH).
- Logic checks: a loop of buffers between two subsystems is no longer called a deadlock when one of them can hand
  its part on before it takes one (a rail handler that drops a new rail, then picks up the welded one).
- New samples `tmh-mast-cell-subsystems` and `tmh-mast-cell-subsystems-program-changes`: the mast cell as pin
  cell, infeed, RB1 rail handler, knuckle supply, LH and RH weld stations. 118.2 s and 105.4 s per kit, the same
  as the one-sequence samples.

## 00.21.04

- Step chart: the blue lines from **Start** (to the first step, the other entry steps, and "previous cycle
  complete") are drawn square in the gaps, like the other lines. The line into Repeat and the loop back to Start
  keep their shape.
- No change to files or results.

## 00.21.03

- **Step chart lines are drawn square, in the gaps between boxes**: out of the bottom of a box, along the gap
  under its row, down the gap beside a column, along the gap above the target's row, into the top of the target.
  They go round boxes they do not join. Lines leaving or entering one box use different points along its edge,
  and lines sharing a gap are spread across it. Previous-cycle lines go round the right-hand side. They follow
  the boxes while you drag.
- **Arrange** scores layouts with the lines as drawn: lines through boxes they do not join first, then lines
  lying on top of each other, then width. Columns are 44 px apart to leave room for the lines. Your mast cell
  file: 5 columns, about 1300 px wide, no line through a box.
- No change to files or results.

## 00.21.02

- **Arrange** (step chart): every box of a column is in one straight line. A box is no longer placed beside its
  column to keep a line clear (those half-columns read as extra, nearly empty columns). Your mast cell file: 6
  straight columns and about 1600 px wide (was 12 positions, about 3400 px). More lines now pass behind boxes
  (about 45); the message gives the count.
- No change to files or results.

## 00.21.01

- **Arrange** (step chart): new rule, **a column holds at least 5 boxes**. A smaller column joins the neighbour it
  clashes with least; where both have a box in the same row, one sits above the other (taller, not wider).
  Narrowness now counts for more against lines behind boxes. Your mast cell file: 18 half-columns and
  about 5100 px wide before, 6 columns and about 2900 px now, with the same 12 lines behind a box.
- Joined column names list the devices in device-list order.
- No change to files or results.

## 00.21.00

- **Removed the Transfer (A to B) block** (`shuttle_transfer@1`), not in use. The Robot / task resource block does
  the same job (a timed move per step). A file that still has a Transfer device reports it as an unknown device
  type; change the device to Robot / task resource and its steps' `to_b` / `to_a` to `move` with a time.
- The Tack Up examples' unload shuttle is now a Robot / task resource with the same times (part to B
  1.0 / 1.2 / 1.5 s, back to A 0.8 / 1.0 / 1.2 s). Results unchanged.

## 00.20.08

- **Arrange** (step chart): fewer, narrower columns.
  - Neighbouring device columns are joined when their steps are in different rows ("Infeed / Crowder"), if that
    does not put lines behind boxes. A machine whose steps run one after the other becomes one column.
  - Columns are 28 px apart (was 50), with a wider space only where it keeps lines out of boxes. Boxes still
    never overlap or touch.
  - Steps with no device (timed gates) go into the column of the step they wait for, where that row is free.
  - Arrange starts its search a few ways and keeps the best (same result every time). Mast cell: 10 columns
    instead of 12 and about 300 px narrower, with 3 to 4 lines behind boxes as before.
- **Arrange** (devices): columns 70 px apart (was 110), loose devices 30 px apart (was 60).
- The mast cell examples are laid out again with it. No change to results.

## 00.20.07

- **Arrange** (step chart), new rules:
  - Boxes never overlap: columns and rows take the real size of each box on the chart. (Two steps of one device
    in one row used to be drawn 16 px apart, on top of each other.)
  - Lines are kept out of boxes where possible: a box can sit beside the other one in its column, move one row
    down (still below what it waits for), or two neighbouring device columns swap, each only if it takes lines out
    of boxes. On the mast cell: 42 lines behind a box before, 3 after. The message says how many are left.
- **Arrange on Devices & interlocks** (new): devices, signals and rules joined by lines in columns left to right,
  ordered to keep lines short and out of boxes; devices with no lines in a grid under them. No overlaps.
- The mast cell examples are laid out with the new Arrange.
- No change to results.

## 00.20.06

- **Delete key**: deletes the selected steps (step chart) or devices (Devices & interlocks), one or several.
  Ctrl+Z puts them back. In the step table, Delete still clears cells.
- Step table, after a Run:
  - **Start (s)**: when each step started in a steady cycle, from the end of the previous cycle (its Part
    complete step), as on a waterfall.
  - **Waited for**: the gate that was met last, so the one that held the step back (the waterfall's arrow), then
    any busy device or interlock hold, e.g. "Camera.work held 8.6 s by its interlock: Weld_RH is working".
  - **Sort by start time**: rows in the order they start; the list order and the Excel export do not change.
  - The columns go grey when the machine has changed since the run.
- No change to files or results.

## 00.20.05

- New example: **TMH mast cell with the study's Program changes** (`tmh-mast-cell-program-changes`): RB1 poised
  above Pitch 2, one camera job per pallet, RH pick when the LH TK clears the pallet, pre-pick pictures during the
  tool change. 105.41 s per kit, alternating 104.9 / 105.9 s, as the study's model (105.4 s).
- No change to the app, file format or results.

## 00.20.04

- Mast cell example: the camera job changes are now Camera **move**, the pictures Camera **work**, so the "no
  picture while a tack or arc is on" interlock holds only pictures, as in the study (it held job changes too).
  The cycle is unchanged (118.2 s): in today's cell no job change falls during an arc.
- No change to the app, file format or results.

## 00.20.03

- Logic check, two new warnings about the part markers:
  - **A step that is both Part loaded and Part complete and does nothing** (typically the empty first step of a
    new machine left ticked): every part would enter and leave at the same moment, so time to produce is 0 s.
  - **The cycle can be complete before its part**: with "next cycle starts when this cycle is complete", the
    cycle-complete step (where Repeat is drawn from; the last step in the list unless set) does not wait for
    the Part complete step, so a new cycle could start while the part is still in the machine. The warning
    names the step to choose in "Cycle complete after".
- No change to files or results.

## 00.20.02

- Report, **Time to make all parts**: the two bar sets are now two charts, each on its own scale. Before, the
  time to produce each part (loaded to complete, a few seconds) shared the scale of "part out at" (up to the whole
  run, thousands of seconds), so its bars were too short to see. Very short bars are drawn at least 2 px high.
  If no step is marked Part loaded, the report says so instead of leaving the chart empty.
- No change to files or results.

## 00.20.01

- **Step table**: a new tab next to Step chart, and **▤ Table** on the step chart to show it under the chart
  (drag the bar between them to resize). The same steps as the chart, one row per action, typed into like a
  spreadsheet: Step, Description, Starts when, Device, Action, To, Time / Min / Max in **seconds**, Does, Notes.
  - Click a cell and type; Enter or Tab moves on, F2 or a double click edits, Delete clears, Shift+arrows select
    a block of cells.
  - Ctrl+C / Ctrl+V copy and paste cells with Excel. Paste into the last row (＋ new step) to add steps.
  - Starts when is written as text: `RB1_toL done`, `RB1_inn started + 8 s`, `unload done (previous cycle)`,
    `previous cycle complete`, `A done and B done`. Conditions with NOT, positions or mixed and / or show as a
    sentence and are edited in the side panel. Empty: after the step above (shown in grey).
  - The row's step is selected everywhere: side panel, and the chart scrolls to it. A step picked on the chart
    moves the table to it. One undo history for both.
  - + Step adds a step under the current one that starts when it is done, on the same device.
- **Export to Excel / Import from Excel** (step table): an .xlsx workbook with a Steps sheet (one row per action,
  device drop-downs), a Devices sheet and a Help sheet. Import matches steps by Step: changed ones are updated,
  new ones added under the step above them; only the columns in the sheet are changed, so a sheet with just Step
  and Time (s) updates the times. Devices not in the machine become Robot / task resources. Steps missing from
  the sheet are listed, and kept unless you choose to delete them. Exporting and importing back changes nothing.
- No change to files or results.

## 00.20.00

- **Robot / task resource**: PLC handshake bits, the same for every task. `start` (PLC to robot) turns on when a
  step commands a task and off when the robot reports complete; `busy` (robot to PLC) is on while the task runs;
  `complete` turns on at the end of the task and stays on until the next start. They show in the bit chart (the
  mast cell example now has 36 robot bit rows). The job / mission number is not simulated.
- No change to step times or cycle times. Machines saved with 00.19 open unchanged; the robot block gains the
  bits, so files saved with 00.20 do not open in 00.19.

## 00.19.01

- Timing chart: bars say **Cycle 1, Cycle 2…** instead of C1, C2 (bars too short for the words show the cycle
  when you point at them). "C3 never starts" is now "Cycle 3 never starts".
- No change to files or results.

## 00.19.00

First real-cell test: the TMH mast tilt-knuckle weld cell (2026-12 cycle study) is now an example machine,
`samples/tmh-mast-cell.atsproj.yaml`. It reproduces the study's own model at 118.2 s per kit.

- **Robot / task resource** block (`robot@1`, under Motion): one task at a time, actions `move` and `work`. For
  robots, weld power sources, cameras, fixtures: anything measured as a time.
- **Per-step action time and words**: in a step, an action with one set time (robot move / work, timed process)
  can have its own min / typ / max time and a short "does" text (to fixture LH, weld, 3 tacks). The text shows on
  the step box, the timing chart bars and the Live view. These times are in What to speed up and the
  uncertainty analysis, named by step.
- **Arrange** (step chart): puts the step boxes in one column per device (in device-list order), rows following
  the starts-when flow. Only positions change; Undo puts them back.
- **Results come at once**: the speed-up and spread analysis now runs after the results are shown, with a
  progress figure, and the app stays usable meanwhile. A new Run or opening a file cancels it.
- Faster simulation of long runs: finished cycles are no longer re-checked at every event (about 2x on the
  mast cell). Results are the same.
- The **Use the names as titles** box is only offered for files saved before 00.18.00. In newer files the name
  is the description and is meant to stay.
- A step with no actions that waits for its own start condition (a timed gate such as "8 s after RB1 starts") is
  no longer warned about.
- File format: `robot@1` and the action `time` / `label`. Files using them do not open in 00.18.

## 00.18.01

- Fix (logic checks): to know where each device is when a step's turn comes, the checks applied the earlier steps
  in **list** order instead of the order they run in. A move listed lower down (but run earlier) could be taken as
  the last one, giving false "held forever" errors (e.g. Carriage_3 "at 3000 mm" when it is home). The simulation
  was not affected.
- **Copy problems**: a 📋 button on each problem copies its full text (with the explanation lines), and
  📋 Copy all copies the whole list. Selecting text with the mouse and pressing Ctrl+C now copies that text (before,
  Ctrl+C copied the selected step or device instead).
- No change to files or results.

## 00.18.00

- **One title per step and device: its id.** The id is what the program uses (conditions, links, the file), so it
  is now the title on every box, panel, chart row, Live view and message. It is always filled in (step_7,
  Timer_2) and anything typed is cleaned up so it is always valid. The old name / label is an optional
  **Description**, shown small under the title and nowhere else.
- **Step ids may use capitals**, like devices: `Load_Part_1`, `WELD`.
- **Use the names as titles** (machine panel, shown when a machine still has names): each step's name and each
  device's label becomes its id, renamed everywhere, and the name is cleared. Two with the same name become
  Name and Name_2.
- File format: step ids with capitals. Files using them do not open in 00.17.

## 00.17.03

- New steps (and the first step of a new machine) have **no name** until you type one. The box, the panel and
  every message show the step id until then (step_7); nothing needs the name.
- Editor only: no change to files or results.

## 00.17.02

- Placing a device, adding a step, signal, rule, subsystem or buffer, inserting a template and pasting now select
  **only** what was added (all of it, when several were pasted or inserted), so a drag moves just that. Before, an
  earlier multi-selection stayed selected and moved along.
- Editor only: no change to files or results.

## 00.17.01

- **Step numbers follow the "starts when" flow.** A step's number is how far down the flow it is: 1 for the
  steps that start a cycle, otherwise one more than the highest-numbered step it waits for. Steps with the same
  number can run side by side and are told apart left to right: 3_1, 3_2. Shown on the step boxes, the step
  panel and the Live view; each subsystem is numbered on its own. Display only: nothing in the file changes.
- **⇅ Renumber steps** puts the list in the same flow order by default (or by columns / rows, as before).
- Editor only: no change to files or results.

## 00.17.00

- **Steps start only by their "starts when".** The built-in rule "a step never starts before the step listed above
  it has started" is gone: it made machines whose steps were rearranged deadlock ("cannot start before … (steps
  start in list order)"), and it delayed side-by-side steps by a scan. The list order now only gives the defaults
  (a step without "starts when" follows the step above; the last step is the default cycle-complete step).
- **Entry steps**: every step that waits for no other step of the same cycle starts each cycle, from Start. With
  "one cycle at a time", each of them waits for the previous cycle to be complete (before, only the first step
  did). The step chart draws a line from Start to each.
- **⇅ Renumber steps** asks for the order: **down each column, then the next column to the right** (new, the
  default), or across each row, then down. It now follows the chart exactly.
- Drawing a line **up** the chart (from a lower box to a higher one) means "the previous cycle"; before, it went by
  the list order.
- Clearer messages when a timer, timed process or manual operation is tested for "idle" but is "done" (it stays
  done until reset): the run and the checks suggest NOT (… is working) instead.
- Results: unchanged for the samples and the machines checked (Tack Up 22.54 s). A machine that relied on the old
  rule to keep a step waiting can run differently; the checks and the timing chart show it.

## 00.16.06

- **+ Step** also places the new step in the **top-left corner of the step chart, as it is panned and zoomed**
  (several in a row step down and right). With subsystems, it uses the view of the subsystem the step goes into.
- The step chart keeps its pan and zoom when you switch tabs or subsystems and come back.
- Editor only: no change to files or results.

## 00.16.05

- A device placed from the palette goes in the **top-left corner of the device pane, as it is panned and zoomed**
  (several in a row step down and right so they do not cover each other). Placed from another tab, it uses the
  view the device pane had when you left it.
- The device pane keeps its pan and zoom when you switch tabs and come back (per subsystem), instead of fitting
  everything again.
- Editor only: no change to files or results.

## 00.16.04

- **⇅ Renumber steps** above the step chart: puts the steps in chart order, top to bottom, then left to right
  within a row (boxes whose tops are within 40 px count as one row). On a subsystem it renumbers that subsystem;
  on the machine overview, every subsystem. Names and ids are never changed.
- A step is never put before a step it waits for in the same cycle (that would deadlock); it stays after it, and
  the dialog says so.
- Whatever relied on the old order is written out so the machine runs as before: "starts when <the step that
  was above> is done", the first step's "previous cycle is complete", the cycle-complete step, and default Part
  loaded / Part complete marks. The app then runs the typical case before and after and warns if the cycle time
  changed (the one remaining difference: a step never starts before the step listed above it has started).
- Editor only: the file format is unchanged.

## 00.16.03

- **Escape** deselects everything: steps, devices, signals, rules, subsystems, buffers and lines, including several
  selected with Shift / Ctrl. The panel goes back to the machine. While typing in a box, Escape still only undoes
  the typing in that box.
- Editor only: no change to files or results.

## 00.16.02

- **"Previous cycle is complete"** in the condition drop-down of a step ("Starts when", "Complete when"): the
  step waits until the cycle-complete step (of its own subsystem) is done for the previous cycle, the same test
  Start uses for the first step. Use it to let several steps start together at the beginning of a cycle. On the
  step chart it is drawn as a line from Start, labelled "previous cycle complete".
- It is saved as `{ step: <cycle-complete step>, is: done, part: previous }`; if you later pick a different
  cycle-complete step, the condition keeps the step it named.
- Editor only: no change to files or results.

## 00.16.01

- **+ Subsystem** no longer adds a subsystem straight away. The first click opens the machine overview; clicking
  it again there adds one. On a machine without subsystems, the overview explains what splitting does, and a
  ⊞ Machine / Steps switch sits above the chart.
- Editor only: no change to files or results.

## 00.16.00

- **Distance between two axes** as a condition, for interlocks, rules, signals and steps:
  "Axis2 is more than 300 mm from Axis1" or "is within 300 mm of". Optional offset (for axes whose zero points
  differ) and a choice of actual or commanded positions.
  - Interlock example: *Hold Axis2 move until Axis2 is more than 300 mm from Axis1* holds the move while the two
    are within ±300 mm, and releases it the moment they are not.
  - On commanded positions, an interlock on a move compares **that move's target** with the other axis's
    commanded position, so a move toward the other axis is held before it starts.
  - A rule `never: Axis1 is within 50 mm of Axis2` is caught in the middle of a move, at the exact time.
- The logic check counts such an interlock as protecting a rule about the two axes.
- File format: condition `{ block: A, distance: { to: B, below | above, offset?, commanded? } }`. Files using it
  do not open in 00.15.

## 00.15.00

- **Copy, cut and paste** of steps and devices: Ctrl+C / Ctrl+X / Ctrl+V (or the Edit menu) when not typing in a
  box, or the Copy / Cut buttons in the step and device panels. Select several with Shift or Ctrl. A
  📋 Paste button shows what is on the clipboard and where it will go.
  - Paste goes into the subsystem shown (or the one selected on the machine overview).
  - **Cut and paste moves**: the steps or devices keep their ids, so everything that refers to them still works.
    Devices that only the moved steps command move with them.
  - Copy pastes new copies (Clamp -> Clamp_2); references between the copied items follow the new ids.
- **Delete subsystem** now always works: with steps, choose to move them to another subsystem or delete them
  too; the last subsystem can be turned back into one sequence (its steps are kept). Before, a subsystem with
  steps refused with only a status-bar message.
- Fix: a subsystem that puts parts into a buffer and takes them out itself was reported as a deadlock.
- No change to files or results.

## 00.14.00

- **▶ Live tab**: the last run replayed (play, pause, speed, slider), generated from the machine.
  - **Machine level** (with subsystems): subsystem tiles (running / starved / blocked / waiting, current step and
    cycle), buffers filling, parts in / out, bottleneck, a states strip of the whole run (click to jump).
  - **Subsystem level**: active steps with their cycle, and a card per device chosen by block type: axis track with
    actual and commanded position, cylinder stroke, timer EN / TT / DN with elapsed time, generic state card. I/O
    bits, interlock holds and broken rules shown as they happen.
  - **Test bench**: one subsystem on its own, with parts supplied and taken away as chosen and its tests on other
    subsystems forced ON / OFF. Shows its cycle, starved / blocked share, or why it got stuck.
- The Live view and the report's timing charts share one time cursor.
- The engine records each axis move's motion profile, so positions animate exactly.
- No change to files or results.

## 00.13.00

- **Subsystems** that run at the same time, each with its own steps, Start / Repeat and cycles (in one file).
  Step chart: a bar to switch between the **Machine** overview and each subsystem's steps; **+ Subsystem** turns
  the steps so far into the first subsystem.
- **Buffers** and **part handoff**: a step can take a part from a buffer (waits while it is empty: starved) or
  put one into a buffer (waits while it is full: blocked). Buffers have a capacity and starting parts.
- **Machine overview**: subsystems, buffers, the parts flowing between them, and which subsystem reads which
  (handshakes). Double-click a subsystem to open its steps.
- Devices belong to one subsystem (the one whose steps command it); the device diagram shows a subsystem's own
  devices and, faded, the devices of others that its interlocks read.
- Results: per subsystem its own cycle time without waiting (★ bottleneck) and its working / starved / blocked
  share; per buffer its average and highest level. Timing chart: steps grouped by subsystem, starved and blocked
  bars, buffer level lines.
- Checks: each subsystem checked as its own sequence; a device commanded by two subsystems; buffers nobody fills
  or empties; a loop of buffers that start empty (deadlock between subsystems).
- New sample: weld-line (load station, weld cell, unload, two buffers).
- File format: `subsystems`, `buffers`, step `subsystem` / `takesFrom` / `putsInto`, device `subsystem`.
  Files using them do not open in 00.12.

## 00.12.00

- **Timer block** (Process): PLC timer with preset (min / typ / max), TON or RTO, states idle / timing / done and
  bits EN / TT / DN in the bit chart. Actions start, stop and reset.
- **Stop and reset** on the timed process and manual operation (new block versions `timed_process@2` and
  `manual_operation@2`; machines using version 1 are unchanged). A stop ends the action part-way: its step
  finishes, its done does not come on. RTO keeps the elapsed time until a reset.
- **Drive like a rung**: "IN when" and "reset when" conditions on a timer, timed process or manual operation.
- Timing chart: stopped actions end with a "stop" / "reset" mark.
- New run warning: a step whose "Complete when" is already true when it starts. Hint under "Complete when".
- STUCK report: notes a timer (or process) that was stopped before its done came on.
- Logic check fix: a rule with "any of" is checked branch by branch for missing interlocks.
- The palette offers only the newest version of each block.
- File format: devices may have `inWhen` and `resetWhen`. Files using them do not open in 00.11.

## 00.11.02

- Report colours: cycles alternate blue and green only; orange is kept for interlock holds and red for problems.
  The production-time bars in "Time to make all parts" are purple.
- The steady-state cycles are marked with a bracket under the time axis instead of a shaded background.
- Report appearance only: no change to files or results.

## 00.11.01

- Fix: changing an id in the editor. Ids the file format does not allow (capitals or spaces in a step id, spaces or
  dashes in a device id) used to be refused with only a short message in the status bar, while the box kept showing
  what was typed. The id box now turns what you type into a valid id ("Move home" becomes `move_home`), shows
  "will be saved as …" while you type, and shows a clash with an existing name right under the box.
- Editor only: no change to files or results.

## 00.11.00

- **Part loaded** step attribute (tick it, with a count): where a workpiece first enters the machine, when the
  step starts. Blue ⬇ PART LOADED banner on the step box. A warning when a cycle loads a different number of parts
  than it completes.
- **Production time per part**, from its load step starting to its part-complete step finishing (parts paired first
  in, first out). *Time in machine* is now this, averaged over a steady-state cycle.
- **Time to make all parts** chart: a second, orange bar per part for its production time; the best / worst lines
  are gone (totals are in the text).
- **Manual operation** block (Operator): a person's task with a min / typ / max time, like the timed process.
- **Timing charts** cover the whole run and scroll left / right, with the row names fixed on the left and the
  steady-state cycles shaded; the two charts scroll together. Parts loaded (▲) are marked next to parts complete.
- **Play from start** always starts at 0 s and the charts follow the cursor; **Pause / Resume** button; speeds
  up to 50×.
- Fix: the panel shows the machine when the selected item no longer exists (after delete or undo).
- 105 tests.

## 00.10.00

- **Start and Repeat** on the step chart: every cycle runs the list from ▶ START; ↻ REPEAT follows the
  cycle-complete step, with a "next cycle" line back to Start. Click them to choose when the next cycle starts
  (*when this cycle is complete*, the default for new machines, or *as soon as step 1 may*, cycles overlap) and
  which step completes the cycle.
- **Part complete** is a step attribute (tick it in the step panel, with a count for steps that finish several
  parts at once). A cycle can have several. The step box gets a green ✔ PART COMPLETE banner.
- **Run length**: enter cycles or parts on the Machine panel; the other is filled in from parts per cycle.
- **Results**: time per part, parts per hour counting every part, time in machine, first part out, and **time to
  make all the parts**. New vertical bar chart of when each part came out (typical, with best / worst).
- **Charts**: a ✔ Parts complete row with the running count at the top of the timing bars and the bit chart;
  part-complete steps labelled and outlined in green. Bars are coloured and labelled by cycle (C10).
- **New check**: the next cycle can start while this cycle still uses the same device ("Cycles overlap on …").
- **Messages use step names** everywhere (simulation warnings, stuck reports, faults, logic checks, the editor),
  and say *cycle* where they meant one pass through the steps. Conditions on `part: previous` read "previous
  cycle".
- Command line: `--parts N` or `--cycles N`.
- File format: `partComplete` on steps; `simulation.cycles`, `nextCycleStarts`, `cycleCompleteStep`;
  `partDoneStep` is read as `partComplete` on that step. Old files open with the same results (cycles overlap
  as before).
- 102 tests.

## 00.09.00

- Interlocks read as a sentence in the app: **Hold** *device action* · *for every target* / *when its target is
  above / below N mm* · **until** *condition* · **If not met:** *wait until it is* / *fault*, with the whole
  interlock written out in plain words underneath. Diagram boxes show "move (target > 2500) needs …".
- File format: the axis-move limit is now `whenTarget: { above: 2500 }`, and it holds every move whose target is
  on that side (before, `entering` only held moves crossing the line from the other side). Files with `entering`
  still open and are saved with `whenTarget`; results of the example machines are unchanged.
- An axis interlock that tests the axis's own commanded position gets a warning, and its deadlock is explained
  ("this move waits for itself") with the fix.
- 93 tests.

## 00.08.00

- **Commanded position** for axis blocks: `{ block: Carriage3, commanded: { below: 2500 } }` tests the target of the
  move last started (the start position before any move), as the PLC sees it. Usable in step conditions,
  interlocks, signals and rules; in the app it is a choice next to *position* in the condition editor. Stuck
  reports say "it is commanded to … mm". See [docs/engine.md](docs/engine.md).
- File format: new condition test, so files that use it need 00.08.00.
- 90 tests.

## 00.07.00 (phase 4: the app)

- **Windows app** (Electron + React Flow): build a machine with boxes and lines.
  - **Step chart**: steps as boxes; draw a line to make a step wait for another (a line upwards = the part ahead);
    click a line to change or delete it; default "next in list" lines shown.
  - **Devices & interlocks**: place devices from the library (company defaults written in full); draw a line to a
    device to add an interlock, to a signal or rule to add to its logic.
  - Panels for every step, device, signal, rule and line, with an AND / OR / NOT condition editor, min / typ / max
    values, values that differ from today's company defaults marked with a *use it* link.
  - Live Problems list (file checks and logic findings), Run (F5) with the full report inside the app, save report.
  - Station templates: save selected steps with their devices and signals; insert with automatic renaming.
  - Undo / redo, unsaved-changes prompts, version check when opening (newer minor versions refused).
- **Installer**: `npm run dist` builds a per-user NSIS installer (unsigned) with blocks, defaults, examples and
  templates included.
- File format: optional `layout` on steps, optional `diagram` (signal and rule box positions). Files that use them
  need 00.07.00; nothing else changed. Renaming moves the diagram positions too.
- Editing functions for the app and future tools: place block, rename everywhere, tidy YAML writer (reads back
  identically), template extract / insert.
- Example machines have tidy diagram layouts. Starter template: *Swing arm pair*.
- 85 tests.

## 00.06.00 (phase 3: results)

- **What to speed up**: cycle time saved if each value (or group of equal values) is 10% faster; the top items are
  the bottleneck. Groups are listed only when they gain more than their best member.
- **Which uncertain values matter**: cycle time with each ranged value at its best and worst, everything else typical.
- **Spread**: repeatable random runs (200 by default, triangular min/typ/max), 5% / median / 95%, and how many runs
  got stuck or faulted.
- `npm run report`: self-contained HTML report with results, problems, timing bars per step and per device
  (coloured by part; waiting, interlock holds and never-started steps marked), a bit chart of every I/O signal,
  a time cursor with play and speed, waiting / holds / busy share, and the bottleneck and uncertainty charts.
  For a stuck machine the charts show the run up to the moment it stopped.
- `npm run simulate` prints the speed-up, sensitivity and spread (`--quick` skips them, `--samples N`).
- Fix: `timed_process` now drops its `complete` signal when the next run starts (block edited in place, allowed
  before 01.00.00).
- 74 tests.

## 00.05.00 (phase 2: logic checks)

Finds logic errors from the project file alone, before simulating. No file format changes.

- `npm run logic`: deadlock loops between steps; deadlocks where a step (or an interlock on its actions) needs a
  device state that only steps waiting for it can produce, explained as a chain of waits; steps that can never
  start; actions held forever by an interlock; completion conditions and signals that can never be true; rules
  with actions no interlock protects (naming the devices the interlock should check); actions that may be
  commanded from a wrong state (first part and steady running); blocks no step uses.
- `npm run simulate` shows the logic checks at the top of the report and in `--json`.
- Samples: the Tack Up and clamp machines pass clean; the deadlock sample's loop is found before running;
  the missing-interlock sample gets the three unprotected actions. 64 tests.

## 00.04.00

Physical dependencies between devices, separate from the step sequence.

- `signals:` named AND / OR / NOT logic over device states and positions, usable in any condition as `{ signal: Name }`.
- `interlocks:` on blocks, per action: the action is held until the condition is on, whatever step commands it
  (default `wait`; `onBlocked: fault` stops with a fault). Axis interlocks can apply only to moves `entering` a zone.
- `rules:` with `never:` conditions, checked at every moment including part way through moves. Broken rules are
  reported with the time, the devices' states and positions, and the part and step that moved them.
- Report: "Held by interlocks" section, RULE BROKEN status; `simulate` exits with an error code when a rule is broken.
- The "did nothing because another part left it there" warning now also covers axis moves.
- Checks: unknown signals, signals that refer to each other in a loop, and signals / interlocks / rules that test
  steps or moments (they may only test the machine itself).
- Samples: Tack Up now uses signals, device interlocks and a collision rule; new `tackup-missing-interlock` sample
  shows the rule catching the crash. 54 tests.

## 00.03.00 (phase 1: the simulation engine)

Machines are now modelled as devices with states plus steps with start conditions, and they can be simulated.

- Block format `ats-block/2`: states, actions made of timed phases, axis moves (distance / speed / acceleration),
  automatic `started` / `done` moments on every action, extra moments such as `clear_for_motion`, `skipWhen`.
- Project format: `steps` with `startWhen` (device states, axis positions, other steps, the previous part,
  moments plus delays, all / any / not), action calls with targets and their own start conditions, `completesWhen`.
  Device-level `connect` links and `timedOutputs` were replaced by step conditions. `simulation:` section.
- Blocks: `pneumatic_cylinder@1`, `servo_axis@1`, `two_hand_start@1`, `timed_process@1`, `shuttle_transfer@1`.
  The AND and timer blocks were removed: step conditions do that job.
- `npm run simulate`: multi-part simulation to steady state in best / typical / worst case. Reports cycle time,
  parts per hour, part time, first part out, steps for one part, waiting with reasons, and busy share per device.
  `--json` writes everything including the full event trace.
- Logic errors while running: stuck / deadlock report with what each step waits for, wrong-state faults,
  and warnings when an action does nothing because another part left the device that way.
- find-replace and fill-defaults now change only the edited values in the file text (spacing and comments kept);
  fill-defaults also fills missing PLC values.
- Samples: Tack Up swing arms and carriage 3, a deliberate deadlock version of it, and clamp-and-slide. 45 tests.

## 00.02.00

Project files now store every value in full; company defaults never change an existing project.

- Removed the project `defaults:` section. Each block stores all its parameter values, written when it is placed.
- Changing `config/defaults.yaml` affects only blocks placed afterwards.
- New `npm run find-replace`: find a parameter across blocks (filter by type, ids, value, or "differs from
  today's default") and change them together. Preview first; `--apply` saves. Keeps comments; refuses invalid changes.
- New `npm run fill-defaults`: add today's defaults for missing values only.
- Sample project updated to store all values. 33 tests.

## 00.01.00 (phase 0: the contract)

- Project file format `ats-project` v1 (YAML), with `savedWith` version stamp.
- Block definition format `ats-block/1`: trigger and status inputs, event and status outputs,
  time/fraction parameters with min/typ/max ranges, physical I/O, step-based actions, built-in logic.
- Company defaults file `ats-config` v1 (`config/defaults.yaml`, placeholder values).
- Blocks: `pneumatic_cylinder@1`, `two_hand_start@1`, `and_gate@1`, `on_delay_timer@1`.
- Sample project `samples/two-hand-clamp.atsproj.yaml`.
- Checks: block definitions, project links and parameters, and the "which version may open this
  file" rule (`npm run check`, 23 tests).
