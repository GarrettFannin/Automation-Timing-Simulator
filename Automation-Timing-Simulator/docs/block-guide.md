# Writing a function block

A function block is **one YAML file**. You do not write any UI code: the editor draws the block,
its connection points and its parameter panel from this file. Most blocks also need no program
code, because their behavior is described as timed steps.

## Steps to add a block

1. Copy the closest existing block folder in `blocks/`, e.g. `blocks/pneumatic_cylinder/`.
2. Rename the folder and file to your type: `blocks/<type>/<type>.v1.block.yaml`.
   `type` is lower_snake_case, e.g. `vacuum_cup`, `rotary_actuator`.
3. Edit the file (sections below).
4. Add default values for its time parameters to `config/defaults.yaml` under the type name.
5. Run `npm run check`. Fix anything it reports. It must end with **OK**.
6. Add a small sample or test machine that uses the block.
7. Open a pull request (or send the change for review, see [workflow.md](workflow.md)).

## The sections of a block file

```yaml
schema: ats-block/1
type: vacuum_cup
version: 1
name: Vacuum cup
category: Motion          # Motion | Operator | Logic | Timing | Sensor | PLC | Other
description: One or two sentences shown in the editor.
```

### Connection points: `ports`

```yaml
ports:
  inputs:
    - { id: pick, kind: trigger, required: true, description: Turn vacuum on }
    - { id: enable, kind: status, description: Only works while this is on }
  outputs:
    - { id: gripped, kind: event,  description: Vacuum switch made }
    - { id: holding, kind: status, description: On while holding a part }
```

- **Inputs** are `trigger` (react to a moment) or `status` (read an on/off bit).
- **Outputs** are `event` (a moment, like *done* or *clear for motion*) or `status` (a bit, like *busy*).
- Mark an input `required: true` if the block makes no sense without it.

### Parameters: `params`

```yaml
params:
  - { id: build_time, kind: time, unit: ms, description: Valve on until the vacuum switch makes }
  - { id: clear_point, kind: fraction, description: Point in the stroke (0-1) that counts as clear }
```

Kinds: `time` (ms, may be a min/typ/max range), `fraction` (0 to 1), `number`, `bool`.
Put the company default value in `config/defaults.yaml`, not here, so it can be changed without a new block version.

### Physical signals: `io`

Every real signal goes here. This is what builds the I/O list.

```yaml
io:
  - { id: sol_vacuum, direction: DO, device: Solenoid valve, description: Vacuum on }
  - { id: sw_vacuum,  direction: DI, device: Vacuum switch,  description: Vacuum OK }
```

### Behavior: timed steps

An **action** starts on an input and runs its steps one after another. Each step lasts for a
time parameter (or a fixed number of ms). Things happen **at** points in the action:

| `at:` | Meaning |
|---|---|
| `start` / `end` | start or end of the whole action |
| `build.end` | the end of the step called `build` (also `build.start`) |
| `{ step: travel, fraction: clear_point }` | part way through a step (number or fraction param) |
| `{ after: 300 }` | a fixed time after the action starts (ms or a time param) |

```yaml
behavior:
  kind: sequence
  abortOn: [release]                 # inputs that stop any running action
  actions:
    - id: pick
      startOn: pick                  # trigger input; for a status input use "enable.rise" / "enable.fall"
      whenBusy: ignore               # ignore | fault | restart
      steps:
        - { id: build,    duration: build_time }
        - { id: debounce, duration: switch_debounce }
      io:
        - { io: sol_vacuum, value: true, at: start }
        - { io: sw_vacuum,  value: true, at: build.end }
      set:
        - { output: holding, value: true, at: end }
      emit:
        - { output: gripped, at: end }
```

Use `emit:` for event outputs and `set:` for status outputs. The checker tells you if you mix them up.

### Logic blocks

AND / OR / NOT are built into the engine. Their file only declares ports and says:

```yaml
behavior:
  kind: builtin
  function: and
```

## Changing a block that is already in use

Never edit the behavior, ports or parameters of a released block version: saved machines depend on it.
Instead:

1. Copy `<type>.v1.block.yaml` to `<type>.v2.block.yaml` and set `version: 2`.
2. Make the change in v2.
3. Say how to upgrade v1 instances:

   ```yaml
   migrateFrom:
     version: 1
     renameParams: { stroke_time: extend_time }
     renamePorts: { start: extend }
     notes: Split stroke_time into extend_time and retract_time.
   ```

4. Keep v1 in the library so old files still open. New blocks placed in the editor use v2.

A new block version always means a **minor** release, never a revision (see [versioning.md](versioning.md)).

## YAML tips

- Indent with spaces, never tabs. VS Code with the Red Hat YAML extension shows mistakes as you type.
- In the short `{ … }` form, quote text containing a comma or colon:
  `description: "Travel time, retracted to extended"`.
- `npm run check` checks the whole library and names the file and line of any problem.

## Asking Claude for a block

Describe what the device does, its physical signals, its timings, and which moments other
blocks need to react to ("clear for motion at 70%", "done when the sensor makes"). Claude writes
the block file, its defaults, a test machine and tests, in the same format as above.
