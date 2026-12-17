# Changelog

Versions are `MAJOR.MINOR.REVISION`, two digits each. See [docs/versioning.md](docs/versioning.md).

## 00.01.00 (phase 0: the contract)

- Project file format `ats-project` v1 (YAML), with `savedWith` version stamp.
- Block definition format `ats-block/1`: trigger and status inputs, event and status outputs,
  time/fraction parameters with min/typ/max ranges, physical I/O, step-based actions, built-in logic.
- Company defaults file `ats-config` v1 (`config/defaults.yaml`, placeholder values).
- Blocks: `pneumatic_cylinder@1`, `two_hand_start@1`, `and_gate@1`, `on_delay_timer@1`.
- Sample project `samples/two-hand-clamp.atsproj.yaml`.
- Checks: block definitions, project links and parameters, and the "which version may open this
  file" rule (`npm run check`, 23 tests).
