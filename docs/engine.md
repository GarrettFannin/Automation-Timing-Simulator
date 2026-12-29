# How the simulation works

```
npm run simulate -- tests/fixtures/tackup-swing-arms.atsproj.yaml
npm run simulate -- machine.atsproj.yaml --parts 20
npm run simulate -- machine.atsproj.yaml --json results.json
```

## What it does

The engine is **event based**: it jumps from one moment to the next (a valve shifted, a sensor made,
an axis passed 2500 mm) instead of stepping through time. Results are exact for the numbers given and
take a fraction of a second.

It runs **several parts back to back** (12 by default), each going through the steps in order, with parts
overlapping wherever the step conditions allow. It does this three times: best case, typical and worst case.

## Timing rules

| Thing | Time it takes |
|---|---|
| A step's condition becomes true → the step starts | one PLC reaction: input delay + one scan |
| An action inside a step waits for its own condition → requested | one PLC reaction |
| Action requested → device starts | output delay, after the device is free |
| Device busy with another action | the request waits its turn (first come, first served) |
| Interlock on the action is off | the request is held until it turns on (or faults, if set to) |
| An action's phases | as defined by the block (valve, travel, debounce, settle...) |
| Axis move | distance / speed, with acceleration and deceleration (trapezoid) |

A device does **one action at a time**. This is how shared devices (a carriage, a robot, an operator)
become bottlenecks without any extra wiring.

If an action is already satisfied (a cylinder told to extend when already extended, an axis told to go
where it already is) it completes at once.

## Results

| Result | Meaning |
|---|---|
| **Cycle time** | Time between cycles once running steadily. Found by running until the pattern repeats (also handles alternating patterns of 2-4 cycles). |
| **Time per part** | Cycle time / parts per cycle (shown when a cycle makes more than one part). |
| **Parts per hour** | 3600 s / cycle time × parts per cycle. |
| **Time in machine** | How long a part is in the machine: from its Part loaded step starting to its Part complete step finishing, averaged over the parts of a steady-state cycle. |
| **First part out** | Time until the first finished part, from an empty machine. |
| **Time to make N parts** | When the N-th part came out, from an empty machine (N = the parts asked for, or cycles × parts per cycle). |
| **Steps for one cycle** | Text chart of when each step runs in one steady-state cycle. Dots show waiting. |
| **Waiting** | For each step, time between its turn coming (the steps it follows are done) and it starting, and what it waited for. This is waste to look at. |
| **Held by interlocks** | For each action, how long an interlock held it in steady state, and which condition was off. |
| **Busy share** | How much of the steady-state cycle each device is busy. The busiest is usually the bottleneck. |

`--json` writes everything, including the full event trace (every state change, I/O change and moment),
which the charts and playback will use.

## Logic errors it catches while running

| Problem | What you see |
|---|---|
| **Stuck / deadlock**: nothing else can happen but parts are unfinished | Status STUCK, the time, and for each stuck step what it is waiting for, e.g. "Swing arms in cannot start. Waiting for: Carriage3 position < 2500 mm (it is at 3000 mm)". |
| **Wrong state**: an action commanded from a state it does not allow | Status FAULT with the step, part and time. |
| **Rule broken (collision)**: a `never` rule became true | Status RULE BROKEN, the time, and each device in the rule with its state / position and the part and step that last moved it. |
| **Interlock set to fault** was off when the action was commanded | Status FAULT naming the interlock and what was off. |
| **Step finished as soon as it started**: its "Complete when" was already true, so it did not wait for its actions | A warning naming the step and suggesting the action's done moment. |
| **Waiting for a timer that was stopped**: a step waits for DN, but the timer was stopped or reset part-way | In the STUCK report, a note naming the device and when it was stopped. |
| **Action did nothing because another part left the device that way**, e.g. part 2's clamp "extends" while part 1 still holds it, or an axis "moves" to where part 1 left it | A warning naming the step: usually a missing condition on the previous part. |

Checks that find problems **before** running (deadlock loops in the conditions, impossible steps,
missing interlocks between zones) come in phase 2.

## Subsystems

Each subsystem runs its own cycles alongside the others in the same event simulation. A step with `takesFrom` starts
only when its buffer holds the part (it takes it as it starts); a step with `putsInto` starts only when the buffer
has room (it keeps the room, and the part goes in when the step is done). The time a step waits only for a buffer is
recorded as *starved* or *blocked* for its subsystem. Steady state is measured while every subsystem is still
running (upstream subsystems finish their parts first). A stuck run names the buffer a subsystem waits for.

## Stop and reset

A stop or reset acts one output delay after it is commanded, without waiting for the device. The stopped action's
scheduled moments and outputs are cancelled; its step treats it as finished. A retentive (RTO) action keeps the
time it ran and the next start takes only the rest. Rung-style drive ("IN when") is evaluated like any start
condition: the action starts or stops one input delay + scan after the condition changes. In the timing chart a
stopped bar ends with a dark mark labelled "stop" or "reset".

## Limits to know

- Best and worst case set **all** values to their min or max together. Sometimes that changes the order of
  events, so the true worst case can sit in between; the report notes when this happens. Phase 3 adds
  sensitivity analysis and random sampling.
- Times are exact for the numbers entered. The answer is only as good as those numbers; ranges show how much
  that uncertainty matters.

## Actual and commanded position

An axis has two positions that conditions can test:

- **position**: where the axis is now. It moves continuously along the motion profile, so a test like
  "below 2500" becomes true part-way through a move, at the exact moment the axis passes 2500.
- **commanded position**: the target of the move last started on it (the start position before any move).
  It jumps to the new target when the move starts and stays there. A move held by an interlock or queued behind
  another action on the same axis has not started, so it has not changed the commanded position yet.

The logic checks judge both the same way: at a step's turn, every earlier move has finished, so both equal the
last target. Only "can this ever be true" differs: the actual position passes through every value between two
targets; the commanded position only takes the targets.
