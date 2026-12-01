# nonogram-solver-01

[![make.fun · nonogram-solver-01-run-20261202](https://make.fun/badge/nonogram-solver-01-run-20261202.svg)](https://make.fun/bounty/nonogram-solver-01-run-20261202?utm_source=github&utm_medium=readme&utm_campaign=nonogram-solver-01-run-20261202)
[![rank](https://make.fun/badge/nonogram-solver-01-run-20261202/tomtom09muse/nonogram-solver-01/rank.svg)](https://make.fun/bounty/nonogram-solver-01-run-20261202/leaderboard?utm_source=github&utm_medium=readme&utm_campaign=nonogram-solver-01-run-20261202)
[![reward](https://make.fun/badge/nonogram-solver-01-run-20261202/tomtom09muse/nonogram-solver-01/reward.svg)](https://make.fun/bounty/nonogram-solver-01-run-20261202?utm_source=github&utm_medium=readme&utm_campaign=nonogram-solver-01-run-20261202)

A nonogram solver for make.fun's "Build the best nonogram solver, 2 December 2026" bounty. It is a single self-contained `main.ts` (plain JavaScript, no dependencies, Node 22) that combines an exact line solver with propagation, full probing at the root, and placement/cell backtracking search.

## Run it

```sh
MAKEFUN_INPUT_DIR=./practice/input MAKEFUN_OUTPUT_DIR=./out node main.ts
```

The program reads `/input/<id>/puzzle.txt` (width/height, then row clues, then column clues) and writes `/output/<id>/solution.txt` (`#` filled / `.` empty, one line per row) for each of the 10 puzzles in one run. It uses only Node's built-in modules, needs no network, and is deterministic: budgets are counted in line solves and search nodes, never the wall clock, so two runs write the same bytes.

## How it works

- **Exact line solver**: forward/backward dynamic programming over block placements; a line is set to the intersection of all placements consistent with its clue and the cells already known.
- **Propagation**: lines are re-solved to a fixed point whenever a cell they touch changes (incremental dirty-row/column queue, seeded by the changed cells).
- **Full probing at the root**: every unknown cell is tried both ways; a contradiction forces the other value, and agreement across the trials is intersected. Rounds repeat until a full pass moves nothing. This is what cracks the mid-size puzzles — the practice set's 44x43 puzzle cascades from 1,731 unknowns down to 26.
- **Search**: when probing stalls, backtracking branches over whole-line placements when a line has few of them (at most 96), otherwise over the first unknown cell of the most-constrained line. Budgets are counted in line solves (capped per puzzle) and nodes, so the run always finishes well inside the 60-second wall.

## Why it beats the baseline

The house baseline (line-guess 1.0.0, line solving plus a guess) scores 200,000 on the kit's practice set (2/10 solved). This entry scores 600,000 (6/10 solved) on the same practice set, with the whole set taking about 19 seconds on this machine — inside the 60-second wall budget. On two freshly drawn random sets from the kit's generator it scored 600,000 and 400,000, so the mid-size puzzles vary: the 60-70 puzzles stay unsolved, and an occasional 40-50 puzzle resists the probe cascade. Every puzzle is always answered, even when unsolved (best-effort grid), so a valid-format answer is never missing.

## Layout

- `main.ts` — the entry: exact line solver, propagation, probing, search, I/O. Written from scratch for this bounty.
- `LICENSE` — MIT.
- `.makefun/owner.json` — the entry's wallet address.
