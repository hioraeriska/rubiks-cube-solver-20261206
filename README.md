# Rubik's Cube Solver

[![make.fun](https://make.fun/badge/rubiks-cube-solver-01-run-20261206.svg)](https://make.fun/competitions/rubiks-cube-solver-01-run-20261206)
[![rank](https://make.fun/badge/rubiks-cube-solver-01-run-20261206/hioraeriska/rubiks-cube-solver-20261206/rank.svg)](https://make.fun/competitions/rubiks-cube-solver-01-run-20261206)
[![reward](https://make.fun/badge/rubiks-cube-solver-01-run-20261206/hioraeriska/rubiks-cube-solver-20261206/reward.svg)](https://make.fun/competitions/rubiks-cube-solver-01-run-20261206)

A fast, deterministic Rubik's Cube solver for the make.fun bounty
"Build the best Rubik's Cube solver, 6 December 2026".

## How it works

The solver is a Kociemba two-phase search written from first principles in a
single TypeScript file (`main.ts`, no dependencies, no network, no clock).

- **Phase 1** brings the cube into the subgroup where all corners and edges
  are oriented and the middle-layer edges sit in the middle layer, using
  pruning tables built at startup (slice/twist, slice/flip) and an IDA*
  enumeration that collects every phase-1 solution at each depth.
- **Phase 2** finishes the cube inside the subgroup with its own pruning
  tables (corner permutation, edge permutation, middle-layer permutation),
  trying the shortest suffix first.
- Phase-1 solutions are scored by their phase-2 lower bound and finished in
  the most promising order, so the search spends its node budget where a
  shorter total is actually reachable. Every limit is a node count, never a
  wall-clock read, so two runs write byte-identical output.

## Running it

```sh
node main.ts
```

It reads `cube.txt` (54-letter facelet string, Kociemba order U R F D L B)
from each directory under `MAKEFUN_INPUT_DIR` (default `/input`) and writes
`solution.txt` (a space-separated move string, half-turn metric) to the
matching directory under `MAKEFUN_OUTPUT_DIR` (default `/output`).

## Local benchmark

- Practice set (kit): 10/10 solved, score 640,600, lengths 19–21, wall 7 s.
- Self-generated random 16–18-move scrambles: 80/80 solved across 8 sets,
  average score ~646,000, average length ~20 moves, worst set wall 12.4 s
  for 10 cubes — far inside the 60 s limit.
- Two runs on the same input produce byte-identical output.
