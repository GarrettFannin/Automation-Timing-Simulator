# Project file format (`ats-project`, format version 1)

A project file describes one machine. It is plain YAML text, named `<something>.atsproj.yaml`,
so it can be read and edited in any text editor and compared line by line in Git.

Its main parts:

- **blocks**: the devices on the machine (cylinders, servo axes, operators, robots and task resources, processes), each storing all
  its values, plus any **interlocks** the hardware enforces
- **signals**: named AND / OR / NOT logic between devices, like internal PLC bits
- **steps**: what the machine does for every part, in order, with the conditions for each step to start
- **rules**: things that must never happen (collisions), checked at every moment
- **simulation**: how many parts to run to reach steady state

Steps say what the sequence wants. Interlocks say what the hardware allows. Rules say what must never happen.

See `tests/fixtures/tackup-swing-arms.atsproj.yaml` for a complete example.

## Header and PLC timing

```yaml
format: ats-project
formatVersion: 1
savedWith: "00.04.00"        # app version that last saved the file (quotes required)
name: Tack Up swing arms and carriage 3
description: Optional free text.

plc:                         # PLC timing for this machine
  scanTime:    { min: 5, typ: 10, max: 15 }
  inputDelay:  { min: 1, typ: 2,  max: 3 }
  outputDelay: { min: 1, typ: 2,  max: 3 }

simulation:
  parts: 12                  # how long to run: parts OR cycles (cycles: 6), not both. Default 12 parts.
  nextCycleStarts: afterCycle  # afterCycle: one cycle at a time. free: cycles overlap (step 1 starts when it may)
  cycleCompleteStep: unload  # the step after which the cycle is complete (default: the last step)
```

**Cycles and parts.** A *cycle* is one pass through the step list. Each step marked `partComplete` finishes a part
when it is done (`partComplete: true`), or several at once (`partComplete: 2`); a cycle can have several of them.
Parts per cycle = the total, and running for N parts means running enough cycles to make them (the last cycle
may make a few extra). If no step is marked, the last step counts as one part (with a warning).

**Part loaded.** `partLoaded: true` (or a count) marks the step where a workpiece first enters the machine, at the
moment the step *starts*. Each part's production time runs from there to its part-complete step finishing; parts
are paired first in, first out (the 3rd part loaded is the 3rd part out). If no step is marked, every part of a
cycle counts as entering at the first step. A cycle that loads a different number of parts than it completes gets
a warning.

**Next cycle.** With `afterCycle` (what the app uses for new machines), the first step of a cycle also waits for
the cycle-complete step of the previous cycle to be done, so one cycle runs at a time. With `free` (the default
for files from before 00.10.00), it starts as soon as its own condition allows, so cycles overlap: give it a
condition on the previous cycle (`part: previous`) so two cycles never fight over a device. The logic checks warn
when they might.

Files from before 00.10.00 used `partDoneStep: unload`; they still open, and are saved with `partComplete: true`
on that step.

## Blocks

```yaml
blocks:
  - id: Carriage3            # unique name: letters, digits, _
    type: servo_axis@1       # block type @ block version
    label: Servo carriage 3  # optional display name
    params:                  # every value, written in full when the block was placed
      speed:  300            # mm/s
      accel:  1500           # mm/s²
      settle: { min: 20, typ: 50, max: 100 }   # ms
    positions: { home: 0, work: 3000 }         # axis blocks: named positions, mm
    startPosition: home                        # axis blocks: where it is at the start
    interlocks:                                # see "Signals, interlocks and rules" below
      - action: move
        whenTarget: { above: 2500 }
        requires: { signal: ArmsClear }

  - id: SwingArmL
    type: pneumatic_cylinder@1
    initialState: retracted  # optional; default is the block's own initial state
    params: { ... }

  - id: DwellTimer
    type: timer@1
    params: { preset: 2000, retentive: false }   # retentive false = TON, true = RTO
    inWhen: { step: weld, is: running }          # optional: driven like a ladder rung
    resetWhen: { step: unload, is: started }     # optional
```

### Robots and other task resources

The **Robot / task resource** block (`robot@1`) is a device that does one task at a time: states `idle`, `moving`
and `working`, actions `move` (a robot path) and `work` (tool on: arc, scan, picture, clamp). Each step gives the
time of its own task (see Actions below), because a robot's paths all take different times. Use it for robots,
weld power sources, cameras, fixtures or any station measured as "this takes 5.5 s". Interlocks can test it, e.g.
no picture while either weld robot is `working`.

### Timers and rung-style drive

The **Timer** block (`timer@1`) has states `idle`, `timing` and `done`, PLC bits `en`, `tt` and `dn`, and
actions `start`, `stop` and `reset`. The timed process (`timed_process@2`) and manual operation
(`manual_operation@2`) have the same stop, reset and retentive setting. Two ways to drive them:

- **From steps**, like set and reset coils: a step does `DwellTimer.start`; another step (or a later action in
  the same step, with its own start condition) does `DwellTimer.stop` or `DwellTimer.reset`. Wait for done with
  `{ block: DwellTimer, is: done }` or `{ after: DwellTimer.start.done }`.
- **Like a rung**: `inWhen` on the device. While it is true the device runs; when it turns false it is stopped.
  `resetWhen` resets it whenever it becomes true. Conditions about steps refer to the newest cycle that has
  started. Use one way or the other for the run action; the check warns when a device has both.

A stop never makes the step hang: the step that started the stopped action finishes. Its `done` does not happen,
so anything waiting for DN keeps waiting (the STUCK report says which device was stopped).

## Signals, interlocks and rules

These describe the **machine itself**, so their conditions can only test device states, axis positions
and other signals (not steps or moments).

### Signals: named logic between devices

```yaml
signals:
  ArmsClear:
    all:
      - { block: SwingArmL, is: retracted }
      - { block: SwingArmR, is: retracted }
  CarriageClear: { block: Carriage3, position: { below: 2500 } }
```

Use them anywhere a condition goes: `{ signal: ArmsClear }`. Signals can use other signals (not in a loop).
In the editor they will be drawn as AND / OR gates between devices.

### Interlocks: what the hardware allows

On a block, per action. The action is **held** while `requires` is false, whatever step commands it,
like a PLC output that will not energise.

```yaml
  - id: SwingArmL
    type: pneumatic_cylinder@1
    interlocks:
      - { action: extend, requires: { signal: CarriageClear }, name: Left arm vs carriage }
  - id: Carriage3
    type: servo_axis@1
    interlocks:
      - action: move
        whenTarget: { above: 2500 }      # axis moves only: only moves whose target is above 2500 mm are held
        requires: { signal: ArmsClear }
        onBlocked: wait                  # wait (default) or fault (stop the simulation and report)
```

Read it as a sentence: *hold Carriage3 move when its target is above 2500 mm until ArmsClear; if not met, wait.*
`whenTarget` takes `above`, `below`, or both (a target between the two). Leave it out to hold every move.
Files from before 00.09.00 wrote this as `entering`; they still open, and are saved with `whenTarget`.
(`entering` only held moves that crossed the line from the other side. `whenTarget` holds every move that
ends on that side, which is simpler and never less safe.)

Don't use the axis's **own** commanded position in its move interlock: the commanded position is the target of
the move before and only changes when this move starts, so the move would wait for itself. The checks warn about it.

Hold time is reported ("Held by interlocks"), so an interlock that costs cycle time shows up.

### Distance between two axes

```yaml
{ block: Axis2, distance: { to: Axis1, above: 300 } }        # more than 300 mm apart
{ block: Axis2, distance: { to: Axis1, below: 300 } }        # within ±300 mm of each other
{ block: Axis2, distance: { to: Axis1, above: 300, offset: -2000, commanded: true } }
```

The distance is |Axis2 − (Axis1 + offset)|. `offset` is for axes whose zero points differ (default 0).
`commanded: true` compares the commanded positions (move targets) instead of the actual ones. To hold a move
while two axes are within ±N mm, give the interlock `requires: { block: A, distance: { to: B, above: N } }`.

- **Actual positions** (default): the interlock is checked when the move is commanded and holds it until the
  axes are far enough apart; a move that has started is not stopped if the other axis comes close afterwards. Use
  a rule to catch that: rules are checked continuously, also in the middle of moves.
- **Commanded positions**: in an interlock on a move, this axis's commanded position is the target of the move
  being checked, so the interlock asks "is my target far enough from where the other axis is going?".

### Rules: what must never happen

```yaml
rules:
  - name: Swing arms vs carriage 3
    never:
      all:
        - { not: { signal: ArmsClear } }
        - { block: Carriage3, position: { above: 2500 } }
```

Checked at every moment of the simulation, including part way through moves. If a rule becomes true
the report says **RULE BROKEN**, when, and which devices were where (and which part and step moved them).
Rules back up interlocks: if an interlock is missing or wrong, the rule still catches the collision.

## Steps

Each step runs once **per part**. A step has a start condition, actions, and a completion condition.

```yaml
steps:
  - id: carriage_out
    name: Carriage 3 to work
    startWhen:
      all:
        - { step: load, is: done }
        - { step: carriage_home, is: done, part: previous }
        - { block: SwingArmL, is: retracted }
        - { block: SwingArmR, is: retracted }
    actions:
      - { do: Carriage3.move, to: work }

  - id: arms_in
    name: Swing arms in
    startWhen:
      all:
        - { step: carriage_home, is: started }
        - { block: Carriage3, position: { below: 2500 } }
    actions: [SwingArmL.extend, SwingArmR.extend]
```

### Start conditions (`startWhen`)

| Condition | True when |
|---|---|
| `{ block: SwingArmL, is: retracted }` | the block is in that state |
| `{ block: Carriage3, position: { below: 2500 } }` | an axis is below (or `above`) a position, mm |
| `{ block: Carriage3, commanded: { below: 2500 } }` | an axis's **commanded position** is below (or `above`), mm: the target of the move the PLC last started, or the start position before any move. It changes the moment a move starts, while the axis is still on its way, and keeps the target after it arrives. A move held by an interlock has not started, so it does not change the commanded position yet. Use it for logic written on the PLC's target value rather than on the encoder. |
| `{ step: load, is: done }` | a step is `done`, `started`, `running` or `not_started` for this part |
| `{ step: unload, is: done, part: previous }` | ... for the previous cycle |
| `{ after: Clamp.extend.clear_for_motion }` | a moment of an action has happened for this part |
| `{ after: Clamp.extend.started, delay: 300 }` | ... plus a delay, ms |
| `{ afterStep: load, event: started, delay: 200 }` | a step's `started` / `done` moment, plus a delay |
| `{ signal: ArmsClear }` | a named signal is on |
| `{ all: [...] }`, `{ any: [...] }`, `{ not: ... }` | combine conditions |

Every action has the moments `started` and `done`; some blocks add more (the cylinder has `clear_for_motion`).
For the first part, conditions on the "previous part" count as met.

**Titles**: a step's `id` (letters, digits and _, starting with a letter; capitals allowed since 00.18.00) is its
title everywhere. `name` is an optional description. The same for a device: `id` is the title, `label` a
description.

**If `startWhen` is left out**, the step starts when the step above it is done (the first step: right away).
**If you write `startWhen`, it replaces that default**, so include the step(s) it follows.

One rule always applies as well: a step finishes one cycle before it starts the next (a station holds one part).

Otherwise **only "starts when" decides when a step starts**; the order of the list does not (since 00.17.00).
The list order is used only for the defaults: a step without `startWhen` follows the step above it, and the last
step is the default cycle-complete step.

**Entry steps** are the steps that wait for no other step of the same cycle (the first step, and any step whose
`startWhen` names no step of this cycle). They start each cycle: with `nextCycleStarts: afterCycle` every entry step
also waits until the previous cycle is complete. On the step chart they hang off Start.

### Actions

- `Clamp.extend`: start the action when the step starts.
- `{ do: Carriage3.move, to: work }`: actions that need a target take a named position or a value in mm.
- `{ do: Slide.extend, startWhen: { after: Clamp.extend.clear_for_motion } }`: an action inside a step
  can wait for its own condition (overlapping motions within a step).
- `{ do: RB1.move, time: 5500, label: to fixture LH }`: an action that takes one set time (the robot's `move` and
  `work`, a timed process) can be given **its own time in this step**, in ms or `{ min, typ, max }`. Left out, the
  device's own value is used. `label` says what the action does here; it is shown on the step box, the timing
  chart and the Live view. Times given this way are in the speed-up and uncertainty analysis, named by step.

A block does one action at a time. If it is busy (for example with the part ahead), the action waits for it.
If the block has an interlock on the action, the action is also held until the interlock is on.

### Completion (`completesWhen`)

Left out: the step is complete when all its actions are done. Or give a condition, e.g. the step is complete
as soon as a moment has happened, while its actions carry on.

Careful with a device state that is already true when the step starts (`{ block: Load, is: idle }` before Load
has started): the step then completes at once. The run reports this as a warning; use a moment such as
`{ after: Load.perform.done }` or leave `completesWhen` out.

## View (editor only)

How the file is shown in the app; no effect on results. Written only when you change something (since 00.23.00).

```yaml
view:
  stepTable:
    widths: { startsWhen: 320, does: 260 }   # step table column widths, px
  deviceTable:                             # since 00.24.00
    widths: { requires: 420 }
```

## Subsystems and buffers

A machine can be split into **subsystems** (stations, cells, robots) that run **at the same time**, each with its
own steps and its own cycles. Parts move between them through **buffers**. Without `subsystems:` a machine is one
sequence, as before.

```yaml
subsystems:
  - { id: Load, name: Load station }
  - { id: Weld, name: Weld cell, nextCycleStarts: afterCycle, cycleCompleteStep: release }   # both optional
buffers:
  - { id: BufA, name: Buffer A, capacity: 3 }            # initial: parts in it at the start (default 0)
steps:
  - { id: push_in, subsystem: Load, putsInto: BufA, actions: [Pusher.extend] }
  - { id: take_part, subsystem: Weld, takesFrom: BufA, actions: [WeldClamp.extend] }
```

- **Every step names its subsystem.** "The step above" and Start / Repeat work within the subsystem. Each
  subsystem's first step and cycle-complete step are its own; `nextCycleStarts` defaults to the machine's.
- **`takesFrom`**: the step waits until the buffer holds the part, and takes it as the step starts (*starved*
  while it waits). **`putsInto`**: the step waits until the buffer has room, and the part goes in when the step is
  done (*blocked* while it waits). Several parts at once: `{ buffer: BufA, count: 2 }`.
- **Devices belong to one subsystem**: the one whose steps command it (or `subsystem:` on the device). A step of
  another subsystem may not command it, but any condition may read it. That is how subsystems hand-shake: a
  condition on another subsystem's device, step or a signal.
- **Shared devices** (`shared: true` on the device): steps of several subsystems may command it, for a robot that
  serves two stations or picks for one subsystem and places for another. It does one task at a time, first come
  first served. `subsystem:` is where it is drawn first; it is drawn in every subsystem that commands it.
- **What a condition on another subsystem's step means** (`simulation.crossSubsystem`):
  - `newest` (default): that subsystem's newest cycle ("previous cycle": the one before it). Fine for a supply
    that runs on its own.
  - `samePart`: the cycle of that subsystem working on **the same part**, followed through the buffers. A
    subsystem that puts into a buffer holding *n* parts at the start is *n* parts ahead of the one taking from it;
    subsystems not joined by buffers count together. Subsystems may then work ahead or behind each other. Use it
    when one machine is split into stations: "LH_release is done" in the rail handler then means done for the
    rail the handler is about to pick, not for whatever the station did last.
  ```yaml
  simulation: { parts: 30, nextCycleStarts: free, crossSubsystem: samePart }
  ```
- **Parts and run length**: Part loaded / Part complete are marked on steps as before. The machine's cycle is the
  cycle of the subsystem with the Part complete step. Each subsystem runs enough cycles for the parts asked for.
- Results add, per subsystem, its own cycle time without waiting at buffers (the longest per part is the
  bottleneck) and its share of time working, starved and blocked; and per buffer its average and highest level.
- One file holds all subsystems. `tests/fixtures/tmh-mast-cell-subsystems.atsproj.yaml` is a real cell split into six
  subsystems (pin cell, infeed, rail handler, knuckle supply, LH and RH weld stations); it gives the same cycle
  time as the one-sequence `tmh-mast-cell` sample.

## Editor layout (optional)

The app saves where boxes sit. These fields have no effect on results; leave them out in hand-written files.

```yaml
blocks:
  - id: Clamp
    layout: { x: 380, y: 40 }      # box on the device diagram
steps:
  - id: load
    layout: { x: 40, y: 30 }       # box on the step chart
diagram:                           # signal and rule boxes on the device diagram, by name
  signals:
    ArmsClear: { x: 1060, y: 160 }
  rules:
    Swing arms vs carriage 3: { x: 1060, y: 400 }
```

When the app saves a file it writes tidy YAML (ranges and short conditions on one line) and does **not** keep
comments; use the `notes` fields for anything that should stay with the machine.

## Station templates (`*.atstemplate.yaml`)

A template is a piece of a machine for reuse: `format: ats-template`, `formatVersion: 1`, `savedWith`, `name`,
`description`, and `blocks`, `signals`, `steps`, `rules` written exactly as in a project. The app makes them
(*Save steps as template*) and inserts them with automatic renaming; see [app.md](app.md).

## Times and ranges

Times are **milliseconds**, distances **mm**, speeds **mm/s**, accelerations **mm/s²**.
Write one number (`400`) or a range `{ min: 350, typ: 450, max: 600 }`; min ≤ typ ≤ max.
The simulator runs **best case** (everything fastest: shortest times, highest speeds), **typical**, and
**worst case**.

## Where values come from, and what never changes them

**Every block stores all of its values in the project file.** When a block is placed it gets the company
defaults (`config/defaults.yaml`) as they are at that moment. After that:

- Changing the company defaults **never** changes an existing project. Blocks placed afterwards get the new values.
- A block missing a value is reported as an error (run `fill-defaults`, below).
- To change values on purpose, in one place or many, use find and replace.

### Find and replace values

Nothing is saved unless you add `--apply`; without it you get a preview.

```
npm run find-replace -- machine.atsproj.yaml --param sensor_debounce
npm run find-replace -- machine.atsproj.yaml --param sensor_debounce --type pneumatic_cylinder --value 10 --set 15
npm run find-replace -- machine.atsproj.yaml --param sensor_debounce --type pneumatic_cylinder --value 10 --set 15 --apply
npm run find-replace -- machine.atsproj.yaml --param extend_time --blocks SwingArmL,SwingArmR --set 800/900/1100 --apply
npm run find-replace -- machine.atsproj.yaml --param valve_response --differs
npm run find-replace -- machine.atsproj.yaml --param valve_response --differs --set default --apply
```

Filters: `--type` (block type), `--blocks` (ids, comma separated), `--value` (current value), `--differs`
(differs from today's company default). Values: `15`, `350/450/600` (min/typ/max), `true`, `false`, or `default`.

Saving changes only the matched values (everything else in the file stays exactly as it was), stamps
`savedWith`, and refuses a change that would make the file invalid.

### Fill missing values

```
npm run fill-defaults -- machine.atsproj.yaml           # preview
npm run fill-defaults -- machine.atsproj.yaml --apply   # save
```

Adds today's company default for any block value or PLC value that is missing. Existing values are never changed.

## Rules that keep files safe

- A file is never changed by opening, checking or simulating it.
- A block type that is not installed is reported but kept in the file, unchanged.
- Older apps refuse files from newer minor/major versions (see [versioning.md](versioning.md)).
- YAML tip: in the short `{ … }` form, put text that contains a comma or colon in quotes. The checker catches it if you forget.
- Avoid YAML anchors (`&name` / `*name`) for values: find and replace edits each block separately.
