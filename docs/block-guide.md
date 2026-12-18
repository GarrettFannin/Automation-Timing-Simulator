# Writing a function block

A function block is **one YAML file** describing a device: its states, its actions and how long they
take. You do not write UI code or program code: the editor will draw the block from this file and the
engine runs it.

## Steps to add a block

1. Copy the closest block folder in `blocks/`, e.g. `blocks/pneumatic_cylinder/`.
2. Rename the folder and file: `blocks/<type>/<type>.v1.block.yaml` (`type` is lower_snake_case, e.g. `vacuum_cup`).
3. Edit the file (sections below).
4. Add default values for its parameters to `config/defaults.yaml` under the type name.
5. Add a small test machine that uses it, and run `npm run simulate` on it to check the timing looks right.
6. Run `npm run check`. It must end with **OK**.
7. Open a pull request (or send the change for review, see [workflow.md](workflow.md)).

## The sections of a block file

```yaml
schema: ats-block/2
type: vacuum_cup
version: 1
name: Vacuum cup
category: Motion          # Motion | Transfer | Operator | Process | Sensor | Other
description: One or two sentences shown in the editor.

states: [off, building, holding, releasing]
initialState: off
```

### States

The named conditions the device can be in. Steps test them: `{ block: Cup1, is: holding }`.
Include the in-between states (`extending`, `moving`) so other steps can tell a device is on its way.

### Parameters

```yaml
params:
  - { id: build_time,      kind: time,     description: Valve on until the vacuum switch makes }
  - { id: switch_debounce, kind: time,     description: Vacuum switch debounce }
  - { id: clear_point,     kind: fraction, description: Point in a phase (0-1) that counts as clear }
```

Kinds: `time` (ms), `fraction` (0-1), `distance` (mm), `speed` (mm/s), `accel` (mm/s²), `bool`.
Put company values in `config/defaults.yaml`, not here, so they can change without a new block version.

### Physical signals

Every real signal goes here. This builds the I/O list and the bit chart.

```yaml
io:
  - { id: sol_vacuum, direction: DO, device: Solenoid valve, description: Vacuum on }
  - { id: sw_vacuum,  direction: DI, device: Vacuum switch,  description: Vacuum OK }
```

`direction: internal` is a PLC bit with no wiring, such as a timer's `en`, `tt` and `dn`. It shows in the bit
chart but not in the I/O list.

### Actions

An action runs **phases** one after another. Each phase lasts for a time parameter (or a fixed number of ms),
or is an axis **move** (time from distance, speed and acceleration).

```yaml
actions:
  - id: pick
    from: [off]                 # states it may start from; anything else is reported as a fault
    during: building            # state while running
    endState: holding           # state when done
    skipWhen: inEndState        # completes at once if already holding (never | inEndState | atTarget)
    phases:
      - { id: build,    duration: build_time }
      - { id: debounce, duration: switch_debounce }
    events:                     # extra moments steps can wait for
      - { id: clear_for_motion, at: { phase: build, fraction: clear_point } }
    io:
      - { io: sol_vacuum, value: true, at: start }
      - { io: sw_vacuum,  value: true, at: build.end }
```

**Every action automatically has the moments `started` and `done`.** Steps use them as
`{ after: Cup1.pick.done }`. Only declare extra moments (like `clear_for_motion`) under `events:`.

`at:` can be:

| `at:` | Meaning |
|---|---|
| `start` / `end` | start or end of the action |
| `build.end` | the end of the phase called `build` (also `build.start`) |
| `{ phase: travel, fraction: clear_point }` | part way through a phase (number or fraction param) |
| `{ after: 300 }` | a time after the action starts (ms or a time param) |

### Stop, reset and retentive (timer-like blocks)

An action can **stop** or **reset** another action of the same block. These act at once, without waiting for
the device, and have no phases. A stopped action ends where it is: the step that started it can finish, but its
`done` moment does not happen.

```yaml
params:
  - { id: retentive, kind: bool, default: false, description: "RTO: a stop keeps the time until a reset" }
drive: { run: start, stop: stop, reset: reset }   # lets a device be driven by "IN when" / "reset when"
actions:
  - id: start
    during: timing
    endState: done
    retainWhen: retentive       # bool param: when on, a stop keeps the time run (RTO); off, a stop clears it (TON)
    phases: [ { id: timing, duration: preset } ]
  - id: stop
    stops: start                # stops "start" if it is running
    endState: idle
    io: [ { io: dn, value: false, at: start } ]
  - id: reset
    resets: start               # stops it if running and clears any kept time
    endState: idle
```

What a stop does:

| Device | Stop while running | Stop while not running | Reset |
|---|---|---|---|
| TON (`retainWhen` off) | ends the action, clears its time, stop's end state and outputs | stop's end state and outputs (clears DN) | as stop, always |
| RTO (`retainWhen` on) | ends the action, **keeps** its time; the next start carries on | nothing (DN stays on) | ends it, clears its time, end state and outputs |

Only timed phases can be stopped; an axis move cannot. `drive:` names the run, stop and reset actions that the
device's "IN when" and "reset when" conditions use (see the file format).

### Axis blocks

Give the block `axis: { unit: mm }` and an action with `needsTarget: true` and a move phase:

```yaml
axis: { unit: mm }
actions:
  - id: move
    needsTarget: true
    during: moving
    endState: stopped
    skipWhen: atTarget
    phases:
      - { id: travel, move: { speed: speed, accel: accel } }
      - { id: settle, duration: settle }
```

Projects give the block named positions; steps call `{ do: Carriage3.move, to: work }` and can test
`{ block: Carriage3, position: { below: 2500 } }`.

## Changing a block that is already in use

Never change the states, actions, phases or parameters of a released block version: saved machines depend on it.

1. Copy `<type>.v1.block.yaml` to `<type>.v2.block.yaml` and set `version: 2`.
2. Make the change in v2, and say how to upgrade v1 instances:

   ```yaml
   migrateFrom:
     version: 1
     renameParams: { stroke_time: extend_time }
     renameActions: { go: extend }
     notes: Split stroke_time into extend_time and retract_time.
   ```

3. Keep v1 in the library so old files still open.

A new block version always means a **minor** release, never a revision (see [versioning.md](versioning.md)).

## YAML tips

- Indent with spaces, never tabs. VS Code with the Red Hat YAML extension shows mistakes as you type.
- In the short `{ … }` form, quote text containing a comma or colon: `description: "Travel time, retracted to extended"`.
- `npm run check` checks the whole library and names the file and line of any problem.

## Asking Claude for a block

Describe what the device does, its states, its physical signals, its timings, and which moments other
steps need to react to ("clear for motion at 70%", "done when the sensor makes"). Claude writes the block
file, its defaults, a test machine and tests in this format.
