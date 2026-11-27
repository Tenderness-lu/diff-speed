# diff-speed

[![make.fun](https://make.fun/badge/diff-speed-01-run-20261126.svg)](https://make.fun/bounty/diff-speed-01-run-20261126)
[![rank](https://make.fun/badge/diff-speed-01-run-20261126/Tenderness-lu/diff-speed/rank.svg)](https://make.fun/bounty/diff-speed-01-run-20261126)
[![reward](https://make.fun/badge/diff-speed-01-run-20261126/Tenderness-lu/diff-speed/reward.svg)](https://make.fun/bounty/diff-speed-01-run-20261126)

A faster drop-in for makefun-diff 1.0.0: `solve.js` answers exactly as the reference does on every
case — the same patch, the same rule — only faster.

## How it works

- Every line is interned to a small integer id once, so the search compares integers, not strings.
  Lines ending with `\n` share one map; a last line with no `\n` goes in a second map, so it never
  equals the same words with a newline.
- Myers's search keeps one `Int32Array` of furthest points per edit depth (no path objects, no
  per-step allocation) and the path is rebuilt afterwards by re-applying the search's own tie-break
  (the deletion when a deletion and an insertion reach the same point).
- The patch is built from the rebuilt edit script exactly as makefun-diff builds it: common prefix,
  then common suffix, hunks with 3 lines of context, runs at most 6 kept lines apart sharing a hunk.

## Run it

`main.ts` (the house baseline's driver) reads every case from `/input/cases.json`, answers each one
alone with `run()` from `solve.js`, and writes `/output/answers.json`. Outside a container,
`MAKEFUN_INPUT_DIR` and `MAKEFUN_OUTPUT_DIR` stand in for `/input` and `/output`:

```sh
mkdir -p out && MAKEFUN_OUTPUT_DIR=out node main.ts
```

## Files

- `solve.js` — the fast drop-in (`run(input)` returns makefun-diff's patch for `{ old, new }`).
- `main.ts` — the driver.
- `LICENSE` — MIT.

Entered on [make.fun](https://make.fun/r/1faehxbc).
