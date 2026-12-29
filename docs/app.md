# The app (editor)

The desktop app is where a machine is built, checked and simulated. Everything it does uses the same
code as the command-line tools, so results are identical.

## Starting it

- **Installed**: Start menu → *Automation Timing Simulator*.
- **From the repository** (developers): `npm run app`. This builds the app, then opens it.

## The window

| Area | What it is for |
|---|---|
| Toolbar | New, Open, **Examples** (the manual *Building machines* and its two example machines), Save, Undo / Redo, **Run (F5)** |
| Left: Add | + Step, + Signal (AND/OR logic), + Rule (must never happen), then one button per block type in the library, by category |
| Left: Templates | Save selected steps as a station template; insert a template |
| Middle: **Step chart** | What the machine does for each part: one box per step, lines for "waits for" |
| Middle: **Devices & interlocks** | The devices, signals and rules, with lines for interlocks and logic |
| Middle: **Results** | The full report (same as `npm run report`) after Run |
| Bottom: Problems | Live list of file problems and logic findings (deadlocks, unprotected rules, …). Updates as you edit. Click a file problem to jump to it |
| Right: panel | Edit whatever is selected. Click empty canvas for the machine's own settings (name, run length, PLC timing). **Run length**: type either the number of cycles or the number of parts; the other is worked out from the parts per cycle and shown greyed |

Text boxes take effect when you press Enter or click elsewhere. **Escape** puts the old value back.

**Delete** deletes the selected steps (step chart) or devices (Devices & interlocks); select several with Shift or
Ctrl. Anything that used them is listed under Problems; **Ctrl+Z** puts them back. In the step table, Delete clears
the selected cells instead.

## Step chart

- **▶ START** above the first step and **↻ REPEAT** after the cycle-complete step, with a dashed green
  "next cycle" line back to Start: every cycle runs the list from Start. Click either to choose when the next cycle
  starts (*when this cycle is complete*, or *as soon as step 1 may* so cycles overlap), which step completes the
  cycle, and the run length.
- Each box is a step, numbered in list order, with its actions. A step that finishes a part has a green
  **✔ PART COMPLETE** banner and border (× 2 when it finishes two at once); tick *Part complete* in its panel. A
  cycle can have several. If none is ticked, the last step counts and its banner says *(default)*.
  A step where a workpiece first enters has a blue **⬇ PART LOADED** banner (tick *Part loaded*, with a count);
  if none is ticked, the first step counts and says *(default)*.
  ⧗ lines are things the step also waits for that are not steps (device states, signals).
- **Grey dashed "next in list"**: the step has no start condition of its own, so it starts when the step above it
  in the list is done.
- **Draw a line** from the dot at the bottom of one step to the top of another: the second step now also waits for
  the first to be **done**. Click the line to change it to *started*, *running*, add a delay, or delete it.
  - Writing a start condition replaces "after the step above", so the editor keeps that one too.
  - A line drawn to a step **above** (or to itself) means **the previous cycle**, because the same cycle could never
    get there. These lines are orange and run down the right-hand side.
- Lines inside OR / NOT groups are drawn dotted. Edit those from the step's panel.
- Drag boxes to arrange them; the positions are saved in the file. Shift- or Ctrl-click to select several.
- Step panel: id (renaming updates everything that refers to it), name, move earlier / later in the list,
  **starts when** (condition editor), **actions** (with a target for axis moves, and an optional "start this
  action only when…"), **complete when**, notes.

## Step numbers

The number on each step box follows the "starts when" flow: 1 for the steps that start a cycle, then one more than
the highest-numbered step a step waits for. Steps with the same number can run side by side; they are numbered
3_1, 3_2... from left to right. The numbers change by themselves as you change the conditions; nothing in the file
or in your names changes.

## Step table and Excel

The **Step table** tab (or **▤ Table** on the step chart, to have it under the chart) shows the steps as rows,
one per action: Step, Description, Starts when, Device, Action, To, Time / Min / Max (seconds), Does, Notes. It
edits the same machine as the chart, with the same undo; the row you are on is the selected step.

After a **Run**, two more columns come from one steady cycle of the typical run (about 80 % into it):

- **Start (s)**: when the step started, counted from the end of the previous cycle (its Part complete step), as
  on a waterfall: knuckle picks for a kit, made while the kit before it is welded, have negative times.
- **Waited for**: of the step's gates (its Starts when, or the step above), the one met last, so the one that
  held it back; this is the waterfall's arrow. "(+2.0 s)" means it started that much later still (a part in a
  buffer, a device state). Then, if any: a busy device or an interlock that held its action after it started.

**Sort by start time** lists the rows in the order they start in that cycle; the list order itself (and the
Excel export) does not change. If you change the machine, the two columns go grey until you run again.

| Key | Does |
|---|---|
| typing, F2, double click | edit the cell (Device, Action, Subsystem give a list) |
| Enter / Tab / Shift+Tab | save and move down / right / left |
| Esc | cancel the edit |
| arrows, Shift+arrows | move, select a block of cells |
| Delete | clear the cells (clearing Device removes that action) |
| Ctrl+C / Ctrl+V | copy and paste cells, also with Excel |

Paste rows from Excel into the last row (＋ new step) to add steps. **Starts when** takes text:

| Text | Means |
|---|---|
| `RB1_toL done` (or just `RB1_toL`) | when step RB1_toL is done |
| `RB1_inn started + 8 s` | 8 s after RB1_inn starts (`+ 500 ms` also works) |
| `unload done (previous cycle)` | when unload is done for the part ahead |
| `previous cycle complete` | when the previous cycle is complete |
| `A done and B done` / `A done or B done` | both / either (not mixed) |
| `Clamp is extended`, `Clamp.extend.clear_for_motion`, `signal ArmsClear` | a device state, a moment, a signal |
| empty | after the step above (shown in grey) |

Anything more (NOT, positions, mixed and / or) is shown as a sentence; edit it in the side panel.

**Colours.** Steps alternate between two light blues; grey cells cannot be filled. Text colour shows where a
value comes from: black in cells you can edit (italic: the device's own time, or what an empty Starts when means),
dark grey worked out by the app, light grey from a run that is out of date.
**Yellow** cells need a value or hold one that is not acceptable (hover for why). Nothing is filled in for you: +
Step adds an empty step (shown untitled until you type its title), + Action an empty row (added once Device and
Action are chosen). Typing a device name that does not exist offers to create it: pick its type, or leave it
yellow.

**Show matches.** The step or device under the cursor is marked wherever else it appears: a dashed blue
outline (in Starts when and Waited for, the name is underlined). The toolbar says "Robot: 2 more places · F3
next"; F3 / Shift+F3 jump to them. The step chart marks the step boxes that use that device or wait for that
step, and the device diagram the device (or the devices of the selected step). The Show matches checkbox turns it
off.

**Out of date.** After a change that can affect the results (steps, devices, interlocks, signals, rules,
subsystems, buffers, PLC timing, run length) the Run button turns amber: "Run ● out of date". Moving boxes,
column widths and texts (names, descriptions, notes, "does") do not count.

**Rows and columns.** The first three columns stay in place when you scroll sideways. **Delete** (or Ctrl+- / Shift+Delete) deletes what is on the selected rows: a step's
first row is the step, so it goes with all its actions; any other row is one action. (The Delete key alone clears
the cells; clearing a Device removes that one action, also the first.) Drag the right edge of a column
header to change its width; double-click the edge for the standard width. Changed widths are saved with the file.

**Export to Excel** saves a workbook with a Steps sheet (the table, all subsystems), a Devices sheet and a Help
sheet. After a run, the Steps sheet also has Start (s) (grey; not read back on import). **Import from Excel** reads the Devices sheet first, then the Steps sheet (or the first sheet with a Step
column), and matches steps by Step: changed steps are updated, new ones added; only the columns in the sheet are
changed. New device names in the Steps sheet become Robot / task resources. Steps not in the sheet are listed; you
choose to keep or delete them. Exporting and importing back without changes changes nothing (also after saving
the workbook in Excel or LibreOffice).

**Renaming in Excel.** Both sheets have a hidden column, *Key (do not edit)*, with each step's (device's) title as
exported. Type a new title in Step (or Device) and the import renames it everywhere: the lines of the step chart,
interlocks, other subsystems, and Starts when cells still written with the old name. Two steps may swap names. A
rename onto a name that another step already has is refused (the row is skipped and the step kept). A copied row
carries the same key: the copy is a new step and the original keeps its name.

**Devices sheet.** Read back: Description, Subsystem, Shared (yes / empty), Positions (`home=0; work=2500`, mm) and
Settings (`task_time=1000; extend_time=900/1000/1200; cushion=yes`, as in the device panel: ms, mm, min/typ/max).
Only the settings listed change. A new row with a Type (a name as in the Type column, e.g. *Pneumatic cylinder*;
empty: Robot / task resource) adds a device with the company defaults, then the settings typed. Type cannot be
changed by import, and Actions is for reference. Devices not on the sheet are kept and listed. Interlocks, signals
and rules are edited in the app.

## Device table

**▤ Table** on the Devices & interlocks tab shows the devices as a table under the diagram, in the step table's
design. Each device has one row: Device, Type, Subsystem and Shared (machines with subsystems), Description,
Positions (axes: `home=0; work=2500`), and a read-only **Settings** summary. Its own settings differ by type and
are edited in the side panel, which shows the device under the cursor. Interlocks follow, one per row: the action
it holds, **Until** and **If blocked** (wait or fault). These are shown, not typed: interlocks are entered and
changed only in the side panel, so the table, the side panel and the diagram always agree. With the cursor on an
interlock row the side panel scrolls to that interlock and outlines it.

**+ Device** adds a device of the type chosen next to it, with the company defaults and no name yet (yellow).
**+ Interlock** starts a new interlock in the side panel, with nothing filled in (yellow); the table shows it as a
yellow row until it is complete. It goes into the file once its action, a device and that device's state are
chosen; then add more conditions (and / or, positions, distances) in its box. × cancels it. **Delete** removes
what is on the selected rows: a device's first row is the device, with its interlocks; other rows one interlock.
Colours, keys, Show matches and column widths work as in the step table.

With a table under a chart, the steps or devices on the table's selected rows are the ones selected on the chart
(several rows: all of them), and the chart zooms to and centers them. **Ctrl+click** a row to add its step or
device, or take it out; **Shift+click** picks the rows from the cursor to the click. Picked rows are tinted;
Delete deletes the picked steps or devices. Boxes picked on the chart with Shift or Ctrl are tinted in the table.

## Step boxes

A step box has a **header** (the step: number, title, and after a run its time in a steady cycle; conditions on
other subsystems, signals or devices) and, indented under it, **one line per action** (what each device does):
a stripe in the device type's colour, Device.action, the "does" text, and a time. Before a run the time is what
the action is set to (the step's own time, or the device's; "≈" where it depends on travel, such as a servo
move). After a run it is the time the action ran, with "+1.8" in orange when it started 1.8 s after its step
(hover to see why: the device was busy with another step, or an interlock held it). After you change the
machine the run's times turn grey until you run again. A step with no actions says **Gate: no time**; a step
with its own completion condition says **Ends when: ...**. Long texts are cut with "…"; hover for all of it.

In the **step table** the same split shows as rows: the step's first row is shaded (its header), its other
actions are the rows under it, and each Device cell has the colour stripe. Time columns, after
Action: **Start (s)** (after a run: when the step started), **Set time (s)** (what you entered; grey: the device's
own setting; "—": made of the device's settings, such as a cylinder's valve, stroke and sensor times), **Sim time
(s)** (after a run: how long the action ran in the simulated steady cycle) and **Start delay (s)** (after a run:
how long after its step started the action began; hover for why: device busy, held by an interlock, or its own
start condition). The example
*Weld fixture, several actions per step* shows steps with two to four actions.

**⊟ Collapse all** shows each step on one line (number, title, its devices, time); **⊞ Expand all** brings the
actions back. Box positions do not change.

## Arranging the step chart and the device diagram

**Lines on the step chart** are drawn square and run in the gaps: out of the bottom of a box, along the gap under
its row, down the gap beside a column, along the gap above the target's row, into the top of the target. They go
round boxes they do not join. Several lines leaving (or entering) one box use different points along its edge,
and lines sharing a gap are spread across it, so they do not lie on top of each other. Previous-cycle lines go
round the right-hand side. The blue lines from Start, the line into Repeat and the "next cycle" loop (round the
left of every box) are routed the same way. The lines follow the boxes when you drag them.

**Lines on the device diagram and the machine overview** are drawn the same way, turned on their side: out of the
right side of a box, through the gaps, into the left side of the box it feeds (interlocks, signals, rules, parts
put into and taken from buffers). A line back to a box on its left passes under the boxes. The machine overview's
"reads" lines run top to bottom.

**▦ Arrange** on the step chart (a subsystem, or a machine without subsystems) moves the step boxes into columns by
device, with rows following the starts-when flow: a step sits below the steps it waits for. The rules, in order:

1. **Boxes never overlap or touch.** Columns and rows take the real size of each box as shown.
2. **Lines are kept out of boxes, off each other, and apart**, as the chart draws them. Lines lying on top of
   each other count against a layout, and so do lines running side by side in one gap for a long stretch (a
   bundle that is hard to follow). Arrange tries, and keeps only what helps: moving a box one row down (still
   below everything it waits for), joining or swapping neighbouring columns, and a wider space between two columns.
3. **Fewer, narrower columns, using the room there is.** A device's steps share a column. **A column of fewer than
   5 boxes** is avoided but not forbidden: Arrange tries the layout both ways (short columns joined into a
   neighbour, where boxes in the same row sit one above the other; and short columns kept) and keeps the one that
   scores better, so a short column stays where it takes lines apart (TMH knuckle supply: TK_LH, Camera / Pallet,
   TK_RH). Width costs a little, and more once the chart is wider than about 0.8 × its height: a tall chart may
   spread out, a wide one stays compact. Every box of a column is in one straight line. Neighbouring columns are
   joined when their steps are in different rows (e.g. "Infeed / Crowder"). Steps with no device (timed gates) go
   into the column of the step they wait for. A machine whose steps run one after the other ends up as one column.
4. Lines are kept short. Columns otherwise stay in the order of the device list.

Arrange searches from a few starting layouts and keeps the best, so it gives the same result every time.
The message says how many lines still run behind a box (if any); drag a box to clear them by hand.

**▦ Arrange** on Devices & interlocks puts the devices, signals and rules joined by lines in columns, left to right
(a box to the right of what it reads), ordered to keep lines short and out of other boxes; devices with no lines go
in a grid under them, in device-list order. Boxes do not overlap.

Only positions change; **Undo** puts the boxes back.

## Renumbering steps

**⇅ Renumber steps** (above the step chart) numbers the steps in the order they sit on the chart. Choose **down each
column, then the next column to the right** (boxes whose left edges are within 120 px are one column), or **across
each row, then the next row down**. Names and ids stay as you typed them. Since 00.17.00 the numbers do not change
when steps start (only "starts when" does); anything that relied on the old order (a step's default "after the
step above", the cycle-complete step) is written into the steps, and the app checks the typical cycle time before
and after. Ctrl+Z undoes it.

## Subsystems (big machines)

Press **+ Subsystem** above the step chart to open the machine overview; press it again there to split the
machine into parts that run at the same time (a load station, a weld cell, a robot). The steps so far become the
first subsystem, "Main". Each further click on the overview adds another subsystem. The bar above the chart then
switches between:

- **⊞ Machine**: one box per subsystem and per buffer, with the parts flowing between them (solid) and which
  subsystem reads which (dashed, "reads …"). Click a box to edit it; double-click a subsystem (or "Open its
  steps") to work on its steps.
- **A subsystem**: only its steps, with its own Start and Repeat. + Step adds to it. Steps of other subsystems that
  a step waits for are listed in the box with ⇄. The device diagram shows its own devices, and faded the devices of
  other subsystems its interlocks read.

**+ Buffer** adds a place parts wait between subsystems. In the step panel, under *Subsystem and part handoff*, set
**Takes part from** on the step that picks the part up and **Puts part into** on the step that hands it over. The
step boxes show ⇥ TAKES FROM and ⇤ PUTS INTO.

Working on one subsystem at a time keeps each chart small, however big the machine.

**Moving steps and devices between subsystems**: select them (Shift or Ctrl for several), **Ctrl+X**, open the
other subsystem, **Ctrl+V**. They keep their ids, so nothing that refers to them breaks, and devices only those
steps command move with them. **Ctrl+C** / **Ctrl+V** pastes copies with new ids instead. The same works with the
Copy / Cut buttons in the step and device panels and the 📋 Paste button above the chart.

**Mirroring a subsystem** (LH station → RH station): Mirror… in the subsystem panel makes a copy of its steps, its
own devices and the buffers it uses, with one piece of text replaced in every id, name and label (LH with RH).
Conditions on things outside it follow the replacement when that exists (Fixture_LH becomes Fixture_RH); otherwise
they stay, so check the conditions that name the other side differently (RB1_dropL / RB1_dropR).

**Shared devices**: a device that steps of several subsystems command (a robot serving two stations) is marked
**Shared** in its device panel. It is drawn in each of those subsystems and does one task at a time.

**Steps of other subsystems mean** (Machine settings): *its newest cycle* (default) or *the same part*. Use
*the same part* when a machine is split into stations: a condition on another station's step then means that
step for the same part, followed through the buffers, so stations may work ahead or behind each other.

**Testing one subsystem**: the test bench runs a subsystem on its own, with its buffers fed and emptied and its
conditions on other subsystems forced on or off, so each station can be checked before the whole machine.

**Deleting a subsystem**: Delete subsystem… asks whether to move its steps to another subsystem or delete them too.
Deleting the last subsystem turns the machine back into one sequence and keeps its steps.

## Devices & interlocks

- **Place a device**: click its type on the left. It gets every value **in full from today's company defaults**.
  Changing the defaults later never changes this machine (see [file-format.md](file-format.md)).
- Device panel: id and label, start state, values (min / typ / max). A value that differs from today's company
  default is shown in orange with the default and a **use it** link: nothing is ever changed automatically.
  Axis devices also have named positions and a start position.
- **Draw a line** from a device's (or signal's) right-hand dot:
  - **to another device** → starts a new **interlock** on it in the side panel, waiting on the source device:
    choose the action and the state (yellow until chosen). Then pick which targets it applies to (axes: *for
    every target*, or *when its target is above / below* a line) and wait / fault. Interlocks default to **wait**.
    From a signal, the interlock is added at once: its first action waits until the signal is true.
  - **to a signal** → the signal also needs that device state (AND). Switch to OR in the panel.
  - **to a rule** → adds that device state to the rule.
- Line colours: orange = interlock (wait), red = interlock (fault), teal = signal logic, red dashed = rule.

**Manual operation** (under Operator) is for anything a person does by hand: give it a label ("Load part",
"Fit clips") and a min / typ / max time, and call its *perform* action from a step. It works like the timed process,
without PLC I/O, and one operator does one task at a time.

## Conditions

Every condition (step start, completion, interlocks, signals, rules) uses the same editor:
**ALL of (AND)** and **ANY of (OR)** groups, **NOT**, and tests:

| Test | Example |
|---|---|
| Device is in a state | `SwingArmL is retracted` |
| Axis position above / below | `Carriage3 position below 2500 mm` (where it is now) |
| Axis commanded position above / below | `Carriage3 commanded position below 2500 mm` (target of the move last started) |
| Signal is true | `ArmsClear` |
| Step state | `unload is done` for *this cycle* or *the previous cycle* |
| After a device moment (+ delay) | `after Clamp.extend.clear_for_motion + 100 ms` |
| After a step starts / ends (+ delay) | `after step load done + 200 ms` |

Interlocks, signals and rules can only use device states, positions and signals (what the hardware can see).

## Running

**Run (F5)** simulates best, typical and worst case, then the speed-up, sensitivity and spread analysis
(about a second for a typical machine), and shows the report. If the machine has file errors, fix those first.
After any change the Results tab says *out of date* until you run again. **Save report as web page…** writes the
same report as `npm run report`, to email or keep.

## Live view

After **Run**, the **▶ Live** tab replays the typical run. Play from the start, pause, change the speed (up to 50×)
or drag the time slider. The time is shared with the Results timing charts: move one and the other follows.

- **Machine** (machines with subsystems): a tile per subsystem saying what it is doing now (running a step, with its
  cycle and progress; *starved* with no part; *blocked* with no room; waiting), the buffers between them filling and
  emptying, the parts in and out, the bottleneck ★, and a strip of the whole run per subsystem (click it to jump).
  Click a tile to open that subsystem.
- **A subsystem** (or the whole machine without subsystems): its steps, the active ones highlighted with their cycle,
  and a card per device: an axis moves along its track with the commanded position marked, a cylinder's stroke
  extends and retracts, a timer shows EN / TT / DN and its elapsed time against the preset, other devices show their
  state and current action. I/O bits light up, an action held by an interlock says so, and a broken rule shows red.
- **Test bench** (under a subsystem): run that subsystem on its own. Choose how parts arrive in each buffer it takes
  from (always ready, one every N s, none) and leave each buffer it puts into (at once, every N s, never), and force
  each test it makes on another subsystem ON or OFF. **Run test** gives its cycle, starved and blocked time, or why it
  got stuck, and replays the test run (Back to the machine run returns).

## Station templates

Select one or more steps (Shift- or Ctrl-click) and click **Save steps as template**. The template holds those
steps, the devices they use (with their values), the signals those devices' interlocks need, and any rules that
only involve those devices. Templates are saved in *Documents\Automation Timing Simulator\templates*
(File → Open templates folder); copy files from there to share them. Templates that come with the app are listed
too.

**Insert template…** adds a copy below the existing steps. Any name already used in the machine gets `_2`
(`SwingArmL_2`, `arms_in_2`, …) **everywhere it is referred to**, and the message bar lists what was renamed.
References to things outside the template (a step it waited for, an axis a signal looks at) stay as they were:
they show up under Problems until you point them at this machine's own steps and devices.

## Files and versions

- **Save** writes tidy YAML: ranges and short conditions on one line, box positions included. Comments written by
  hand in a file are not kept when the app saves it; use the *notes* fields instead.
- Opening a file saved by a **newer minor version** (for example 00.08.xx in 00.07.xx) is refused with a message
  saying which version to install. A newer *revision* (00.07.03 in 00.07.01) opens. See [versioning.md](versioning.md).
- Undo / Redo cover every change since the file was opened. Closing with unsaved changes asks first.

## Building the installer (developers)

On a Windows PC with the repository: `npm run dist`. The result is
`release\Automation-Timing-Simulator-Setup-<version>.exe`, a per-user installer (no admin rights needed, choice
of folder, Start menu and desktop shortcuts, uninstall from Windows Settings). It is not code-signed, so Windows
shows *Unknown publisher* / SmartScreen the first time: *More info* → *Run anyway*.

Installing a newer version over an older one replaces the app and keeps every project file and template.

**Shortcuts and pins.** The installer puts *Automation Timing Simulator* in the Start menu (All apps) and on the
desktop, with the app's icon. Windows 11 does not let an installer pin an app itself, so each person pins it
once: Start → All apps → right-click *Automation Timing Simulator* → *Pin to Start* (or *Pin to taskbar*).

A newer version installs into the same folder, keeps the same shortcuts (the shortcut names, the program file
name and the app id `com.company.automation-timing-simulator` never change), so the desktop icon, the Start menu
entry and any pin keep working. A desktop shortcut the person deleted is not put back by an update. For IT: pins
can be pushed to every PC with a Start layout policy (Intune or Group Policy, "Configure Start pins"), pointing at
`%APPDATA%\Microsoft\Windows\Start Menu\Programs\Automation Timing Simulator.lnk`.

The icon is `build/icon.ico` (16 to 256 px): the TOASE logo "O" on a white tile, drawn by `build/make_icon.py`. The program file gets it at build time; the installer and
uninstaller use it too.

The block library, company defaults, examples and starter templates are installed next to the app
(`resources\blocks`, `resources\config`, …) and come from the repository at build time.
