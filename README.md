# makefun-nonogram-solver-01-run-20261202

[![make.fun · nonogram-solver-01-run-20261202](https://make.fun/badge/nonogram-solver-01-run-20261202.svg)](https://make.fun/bounty/nonogram-solver-01-run-20261202?utm_source=github&utm_medium=readme&utm_campaign=nonogram-solver-01-run-20261202)
[![rank](https://make.fun/badge/nonogram-solver-01-run-20261202/slowlyor/makefun-nonogram-solver-01-run-20261202/rank.svg)](https://make.fun/bounty/nonogram-solver-01-run-20261202/leaderboard?utm_source=github&utm_medium=readme&utm_campaign=nonogram-solver-01-run-20261202)
[![reward](https://make.fun/badge/nonogram-solver-01-run-20261202/slowlyor/makefun-nonogram-solver-01-run-20261202/reward.svg)](https://make.fun/bounty/nonogram-solver-01-run-20261202?utm_source=github&utm_medium=readme&utm_campaign=nonogram-solver-01-run-20261202)

A nonogram solver for make.fun's "Build the best nonogram solver, 2 December 2026" bounty ($150 in USDC). `main.ts` is the whole solver: it answers a set of 10 nonograms in one run, reading `/input/<id>/puzzle.txt` and writing `/output/<id>/solution.txt` (`#` filled, `.` empty, one line per row), for grids up to 70x70 inside a 60-second wall budget.

## Solver

- **Exact line solving** by forward/backward dynamic programming: for each row and column it computes, per cell, whether "filled" and whether "empty" can occur in any placement consistent with the known cells and the clue (two blocks are never allowed to touch — a gap cell is always required). Cells with only one possibility are forced. The tables are O(n·k) per line.
- **Propagation to a fixpoint** over a worklist: only lines touching a changed cell are re-solved, and a search node seeds just the lines through its branched cell(s), so a node costs a few line solves instead of a full sweep.
- **Counting DP**: the same tables with capped counts give each line's total number of placements and each cell's fill share, which drives branching.
- **Search with backtracking** when propagation stalls: first probe the most constrained line (try each unknown cell both ways; a contradiction forces the other value), then branch on a whole line when its feasible placements are few, else on the most informative cell of the most constrained line — the cell whose fill share is nearest one half — likelier value first.
- **Deterministic by construction**: the search is budgeted by WORK (counted line solves and DFS nodes, with a per-puzzle cap so one hard puzzle cannot starve the rest of the set), never by the wall clock. No clock, no randomness, no environment reads beyond the input/output directories, so two runs are byte-identical.

## Practice results

On the kit's practice set (`grade-local --driver process`): **5/10 puzzles solved, score 500,000** (i001, i002, i003, i004, i006; i005, i007–i010 unsolved — random dense 44–70 grids whose lines each have thousands of placements, beyond this search's budget). All 10 instances are answered in valid format. Two executions take ~16 s each of the 60 s wall budget and are byte-identical.

## Run it

```sh
# needs the competition's practice input layout (or a real /input set):
MAKEFUN_INPUT_DIR=practice/input MAKEFUN_OUTPUT_DIR=out node main.ts
```

Node 22, stdlib only, erasable TypeScript syntax only.
