# Results, bottleneck and uncertainty

## Commands

```
npm run simulate -- machine.atsproj.yaml            # text results in the terminal
npm run report -- machine.atsproj.yaml              # HTML report: machine.report.html, open it in a browser
npm run report -- machine.atsproj.yaml --out reports/machine.html --samples 500
npm run simulate -- machine.atsproj.yaml --quick    # skip the speed-up / sensitivity / spread runs
```

The HTML report is one file with everything inside it (no internet needed). Send it to anyone; it opens in
any web browser.

## What the report shows

| Section | What it tells you |
|---|---|
| **Results** | Cycle time, time per part (when a cycle makes more than one), parts per hour, time in machine, first part out and **time to make all the parts asked for**, for best case, typical and worst case. |
| **Time to make all parts** | Two charts per part (typical case), each on its own scale. **Part out at**: when it came out, from a standing start; the last one is the time to make all of them. **Time to produce each part**: from its Part loaded step starting to its Part complete step finishing. Best / worst case totals are in the text above. |
| **Problems** | Logic check findings, broken rules, stuck runs (with what each step was waiting for) and warnings. |
| **Timing bars** | The whole run, scrolling left / right, with about two cycles on screen; the two steady-state cycles are marked under the time axis. One row per step and one per device, bars alternating blue and green by cycle, labelled "Cycle 10" where the bar is long enough (orange is only used for interlock holds). The top row marks every part loaded (▲) and every part complete (▼) with the running count; part-complete steps are labelled ✔ in green, their bars outlined and marked where they end. Grey: a step waiting for its condition. Orange: an action held by an interlock. Red: a step that never started (stuck). Hover a bar for details. |
| **Bit chart** | The same part-complete row, then every physical I/O signal high / low over the same time span (shaded = on). |
| **Time cursor** | **Play from start** runs a cursor from 0 s through the timing bars and the bit chart together, scrolling them to follow it; **Pause / Resume**; speed from 0.1× to 50×. Or drag the slider. Scrolling one chart scrolls the other. |
| **Waiting and holds** | Steps that waited in steady state and what for; actions held by interlocks and by what. |
| **Busy share** | How much of the cycle each device is busy. |
| **What to speed up** | Cycle time saved if one value is made 10% faster (times shorter, speeds higher), everything else typical. The top items are the bottleneck. Values that only help together (e.g. both clamps) are also listed as a group when the group gains more than any one of them. |
| **Which uncertain values matter** | For every value with a min / typ / max range: the cycle time with that value at its best and at its worst, everything else typical. Measure the top ones first. |
| **Spread** | The cycle time over many random runs (200 by default), each uncertain value drawn between its min and max, most often near typical (triangular distribution). Shows the 5%, median and 95% points. The draws are repeatable (same file, same result). Runs that get stuck or fault are counted: some combinations of values can break the logic. |

## Reading it

- A value high on **What to speed up** but absent from **Which uncertain values matter** is a known value
  that limits the machine: a design question (faster axis, shorter process, more overlap).
- A value high on **Which uncertain values matter** is a guess that moves the answer: get a measurement or a
  supplier figure before quoting.
- Steps that wait and actions held by interlocks are time lost to the sequence or the safety logic, not to the
  devices; look there for overlap.

## Limits

- Speed-up and sensitivity change one value (or one group) at a time; values that only matter in combination
  show up in the spread rather than in those rankings.
- Delays written inside conditions (`delay:`) use their typical value in these analyses.
