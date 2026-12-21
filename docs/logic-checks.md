# Logic checks (before running)

```
npm run logic -- machine.atsproj.yaml
```

They also run automatically at the top of every `npm run simulate` report.

These checks read the project file only. They find mistakes in the logic even when a simulation would
happen to run fine with today's numbers, and they explain each one as a chain of reasons.

## What they find

| Finding | Severity | Example |
|---|---|---|
| **Deadlock: steps wait for each other in a loop** | error | "a" waits for "b" to be done; "b" waits for "a" to be done |
| **Deadlock at a step**: it needs a device state that only steps waiting for it can produce | error | "Swing arms in" cannot start until Carriage3 position < 2500 mm (it is at 3000 mm). Only "Carriage 3 home" makes that true, but "Carriage 3 home" waits for "Swing arms in" to be done |
| **Step can never start**: it needs a device state no remaining step produces | error | When its turn comes, D is retracted, and no step that can still run makes that true |
| **Action held forever**: an interlock that can never be satisfied at that point | error | C.extend in "a" is held by "C needs D out" until D is extended |
| **Step can never complete / signal can never be on** | error / warning | no step ever makes that true |
| **Rule not protected by an interlock** | warning | SwingArmL.extend can help make the rule true, and nothing on SwingArmL checks Carriage3 before it runs. A rule with "any of" is checked branch by branch: each way it can become true needs its own interlock |
| **Action may be commanded from the wrong state** (would fault) | warning | For the first part, C is extending; extend is allowed from: retracted, retracting |
| **Block not used by any step** | warning | |
| **Cycles overlap on a shared device**: the next cycle's first step can start while this cycle still has steps to run on the same device | warning | The next cycle's "Move to 3000" can start while this cycle's "Step 2", "Step 4" may still have to run. They and "Move to 3000" both use ServoAxis |
| **A step that is both Part loaded and Part complete and does nothing** | warning | Step step_1 is both Part loaded and Part complete, and does nothing |
| **The cycle can be complete before its part**: with "next cycle starts when this cycle is complete", the cycle-complete step does not wait for the Part complete step | warning | The cycle can be complete before its part: RH_TK_home_kn does not wait for RB1_outfeed |

**Subsystems**: each subsystem is checked as a sequence of its own (titled with its name). Devices of other
subsystems and their steps change by themselves, so conditions about them are left to the simulation. The machine
as a whole is checked for rules, unused devices and **buffer loops**: subsystems that take parts from each other
in a loop where no buffer starts with parts can never start (for pallets or carriers going round, give a buffer its
starting parts).

Devices driven by "IN when" / "reset when" change by themselves, so these checks skip conditions about them;
the simulation still runs them exactly.

## How it works

For every step the checker works out:

1. **Which steps it must follow**: from its start condition (`step ... is done / started`, `afterStep`,
   `after Block.action.done` when only one step calls that action) and the default (previous step done). The
   list order adds nothing else (since 00.17.00).
2. **The state of every device when its turn comes**: starting from where the part ahead left everything
   (steady running) and applying the actions of every step it is guaranteed to follow.
3. **What it still needs**: device states and positions in its start condition, in the start conditions of its
   actions, and in the interlocks on its actions (for axis moves, only interlocks whose zone the move enters).

Anything still needed must be produced by a step that can still run. If there is none, the step can never start.
If every step that could produce it is itself waiting for this step, it is a deadlock.

For rules, each action used by the steps is checked: if it can make the rule's condition true (for example an
arm leaving "retracted", or the carriage moving past 2500 mm), it should have an interlock that checks the
devices on the other side of the rule.

## Limits

- Only conditions joined by `all` are followed when looking for waits. Conditions inside `any` or `not` are not
  used, so some loops through them are not found (the simulation still catches them when they happen).
- Device states between steps assume the part ahead has finished (steady running). The wrong-state check also
  looks at the first part, from the initial states.
- A warning is a question, not a verdict: a rule may be safe because of the step order alone. The check points
  out that nothing in the hardware enforces it.
