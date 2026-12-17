# Project file format (`ats-project`, format version 1)

A project file describes one machine. It is plain YAML text, named `<something>.atsproj.yaml`,
so it can be read and edited in any text editor and compared line by line in Git.

## Annotated example

```yaml
format: ats-project          # always this
formatVersion: 1             # changes only in a minor or major app release
savedWith: "00.01.00"        # app version that last saved the file (quotes required)
name: Two-hand clamp and slide
description: Optional free text.

plc:                         # optional; overrides config/defaults.yaml for this machine
  scanTime: { min: 8, typ: 10, max: 12 }

defaults:                    # optional; project-wide defaults per block type
  pneumatic_cylinder:
    sensor_debounce: 15

blocks:
  - id: TwoHand              # unique name, used in links: letters, digits, _
    type: two_hand_start@1   # block type @ block version
    connect:
      request: sim.start     # input <- source

  - id: Clamp
    type: pneumatic_cylinder@1
    label: Part clamp        # optional display name
    params:                  # only values that differ from the defaults
      extend_time: { min: 350, typ: 450, max: 600 }
      extend_clear_fraction: 0.7
    connect:
      extend: TwoHand.cycle_start
    timedOutputs:            # optional extra outputs at a set time into an action
      - { id: lube_pulse, action: extend, after: 300 }
    layout: { x: 260, y: 0 } # position in the editor

  - id: Slide
    type: pneumatic_cylinder@1
    connect:
      extend:                # long form of a link, with an extra delay
        from: Clamp.extend_clear
        delay: 20

cycle:
  start: sim.start           # what starts the cycle
  end: Slide.extended        # what marks it complete
```

## Times

All times are **milliseconds**. Write either one number (`400`) or a range
`{ min: 350, typ: 450, max: 600 }`. A single number means min = typ = max. Ranges must satisfy
min ≤ typ ≤ max. The engine will report best-case (all min), typical and worst-case (all max) cycle times.

## Where a value comes from

For every block parameter the first value found wins:

1. the block's own `params:` in the project
2. the project's `defaults:` for that block type
3. the company file `config/defaults.yaml`
4. the default written in the block definition

If none has a value, the project is reported as invalid and names the parameter.

## Links

`connect:` maps each **input** of a block to a **source**: `BlockId.output`, or `sim.start`.

| Input kind | Can connect to |
|---|---|
| `trigger` | an `event` output, or a `status` output (reacts when it turns on) |
| `status`  | a `status` output only (an event has no on/off level) |

## Rules that keep files safe

- A file is never changed by opening or checking it.
- A block type that is not installed is reported but kept in the file, unchanged.
- Older apps refuse files from newer minor/major versions (see [versioning.md](versioning.md)).
- YAML tip: in the short `{ … }` form, put text that contains a comma or colon in quotes,
  e.g. `description: "Travel time, retracted to extended"`. The checker will catch it if you forget.
