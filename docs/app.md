# The app (editor)

The desktop app is where a machine is built, checked and simulated. Everything it does uses the same
code as the command-line tools, so results are identical.

## Starting it

- **Installed**: Start menu → *Automation Timing Simulator*.
- **From the repository** (developers): `npm run app`. This builds the app, then opens it.

## The window

| Area | What it is for |
|---|---|
| Toolbar | New, Open, Examples, Save, Undo / Redo, **Run (F5)** |
| Left: Add | + Step, + Signal (AND/OR logic), + Rule (must never happen), then one button per block type in the library, by category |
| Left: Templates | Save selected steps as a station template; insert a template |
| Middle: **Step chart** | What the machine does for each part: one box per step, lines for "waits for" |
| Middle: **Devices & interlocks** | The devices, signals and rules, with lines for interlocks and logic |
| Middle: **Results** | The full report (same as `npm run report`) after Run |
| Bottom: Problems | Live list of file problems and logic findings (deadlocks, unprotected rules, …). Updates as you edit. Click a file problem to jump to it |
| Right: panel | Edit whatever is selected. Click empty canvas for the machine's own settings (name, run length, PLC timing). **Run length**: type either the number of cycles or the number of parts; the other is worked out from the parts per cycle and shown greyed |

Text boxes take effect when you press Enter or click elsewhere. **Escape** puts the old value back.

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

## Devices & interlocks

- **Place a device**: click its type on the left. It gets every value **in full from today's company defaults**.
  Changing the defaults later never changes this machine (see [file-format.md](file-format.md)).
- Device panel: id and label, start state, values (min / typ / max). A value that differs from today's company
  default is shown in orange with the default and a **use it** link: nothing is ever changed automatically.
  Axis devices also have named positions and a start position.
- **Draw a line** from a device's (or signal's) right-hand dot:
  - **to another device** → adds an **interlock** on it: its first action waits until the source device is in its
    start state (or the signal is true). Pick the action, which targets it applies to (axes: *for every target*, or *when its target is above / below* a
    line), the state, and wait / fault in the
    panel. Interlocks default to **wait**.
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

The block library, company defaults, examples and starter templates are installed next to the app
(`resources\blocks`, `resources\config`, …) and come from the repository at build time.
