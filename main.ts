// Rubik's Cube solver: Kociemba two-phase search, written from first principles.
// Reads MAKEFUN_INPUT_DIR/<id>/cube.txt (54-letter facelet string, Kociemba order
// U R F D L B) and writes MAKEFUN_OUTPUT_DIR/<id>/solution.txt with a move string
// that solves the cube, as short as the node budget allows in the half-turn metric.
// Deterministic by construction: every limit is a node count, never the wall clock,
// so two executions on the same set write the same bytes.
//
// Method in brief. A cube is kept as corner/edge permutation + orientation (cubies).
// Phase 1 drives the cube into the subgroup where all corners and edges are oriented
// and the four middle-slice edges sit in the slice; phase 2 finishes inside that
// subgroup with quarter turns of U/D and half turns of R/L/F/B. Both phases are
// iterative-deepening depth-first searches guided by exact pruning tables:
//   phase 1: (slice, corner-twist) and (slice, edge-flip) tables, built by BFS;
//   phase 2: corner-permutation, edge-permutation and slice-permutation tables.
// All tables are generated at start-up from the six face turns, so the repository
// stays small and no lookup data is shipped.

import { mkdirSync, readdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';

const FACES = 'URFDLB';

// The six face turns, as cubie permutations and orientation changes. A turn is a
// pair (P, O): the cubie now at position `to` came from position P[to], and its
// orientation grew by O[to]. U is the first entry, then R, F, D, L, B.
const BCP = [
  [3, 0, 1, 2, 4, 5, 6, 7],
  [4, 1, 2, 0, 7, 5, 6, 3],
  [1, 5, 2, 3, 0, 4, 6, 7],
  [0, 1, 2, 3, 5, 6, 7, 4],
  [0, 2, 6, 3, 4, 1, 5, 7],
  [0, 1, 3, 7, 4, 5, 2, 6],
];
const BCO = [
  [0, 0, 0, 0, 0, 0, 0, 0],
  [2, 0, 0, 1, 1, 0, 0, 2],
  [1, 2, 0, 0, 2, 1, 0, 0],
  [0, 0, 0, 0, 0, 0, 0, 0],
  [0, 1, 2, 0, 0, 2, 1, 0],
  [0, 0, 1, 2, 0, 0, 2, 1],
];
const BEP = [
  [3, 0, 1, 2, 4, 5, 6, 7, 8, 9, 10, 11],
  [8, 1, 2, 3, 11, 5, 6, 7, 4, 9, 10, 0],
  [0, 9, 2, 3, 4, 8, 6, 7, 1, 5, 10, 11],
  [0, 1, 2, 3, 5, 6, 7, 4, 8, 9, 10, 11],
  [0, 1, 10, 3, 4, 5, 9, 7, 8, 2, 6, 11],
  [0, 1, 2, 11, 4, 5, 6, 10, 8, 9, 3, 7],
];
const BEO = [
  [0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0],
  [0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0],
  [0, 1, 0, 0, 0, 1, 0, 0, 1, 1, 0, 0],
  [0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0],
  [0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0],
  [0, 0, 0, 1, 0, 0, 0, 1, 0, 0, 1, 1],
];

// Compose two turns: apply (p1, o1) first, then (p2, o2). The composed turn sends
// position `to` to the cubie p1[p2[to]] and adds o1[p2[to]] + o2[to] to its twist.
function composeTurn(p1, o1, p2, o2, mod) {
  const p = new Array(p1.length);
  const o = new Array(p1.length);
  for (let t = 0; t < p1.length; t++) {
    p[t] = p1[p2[t]];
    o[t] = (o1[p2[t]] + o2[t]) % mod;
  }
  return [p, o];
}

// The 18 moves: move m is face (m / 3) with power (m % 3): 0 quarter turn,
// 1 half turn, 2 counter-quarter. MCP/MCO/MEP/MEO hold the composed turns.
const MCP = [];
const MCO = [];
const MEP = [];
const MEO = [];
for (let f = 0; f < 6; f++) {
  let cp = BCP[f].slice();
  let co = BCO[f].slice();
  let ep = BEP[f].slice();
  let eo = BEO[f].slice();
  for (let pw = 0; pw < 3; pw++) {
    MCP.push(cp);
    MCO.push(co);
    MEP.push(ep);
    MEO.push(eo);
    const nc = composeTurn(cp, co, BCP[f], BCO[f], 3);
    const ne = composeTurn(ep, eo, BEP[f], BEO[f], 2);
    cp = nc[0];
    co = nc[1];
    ep = ne[0];
    eo = ne[1];
  }
}

const moveName = (m) => FACES[(m / 3) | 0] + ['', '2', "'"][m % 3];

// Facelet positions of each cubie in the 54-letter string (faces U R F D L B,
// nine facelets each, row by row as the face is seen from outside with U up).
const CF = [
  [8, 9, 20], [6, 18, 38], [0, 36, 47], [2, 45, 11],
  [29, 26, 15], [27, 44, 24], [33, 53, 42], [35, 17, 51],
];
const EF = [
  [5, 10], [7, 19], [3, 37], [1, 46], [32, 16], [28, 25],
  [30, 43], [34, 52], [23, 12], [21, 41], [50, 39], [48, 14],
];
const CC = ['URF', 'UFL', 'ULB', 'UBR', 'DFR', 'DLF', 'DBL', 'DRB'];
const EC = ['UR', 'UF', 'UL', 'UB', 'DR', 'DF', 'DL', 'DB', 'FR', 'FL', 'BL', 'BR'];

// The cubie state a facelet string names, or null when it names no cube.
// A corner's twist is the slot holding its U/D coloured facelet; an edge is
// flipped when its two colours appear in the opposite order.
function fromFacelets(s) {
  if (typeof s !== 'string' || !/^[URFDLB]{54}$/.test(s)) return null;
  for (let i = 0; i < 6; i++) if (s[9 * i + 4] !== FACES[i]) return null;
  const cp = new Array(8);
  const co = new Array(8);
  const ep = new Array(12);
  const eo = new Array(12);
  const seenC = new Set();
  for (let i = 0; i < 8; i++) {
    let ori = 0;
    while (ori < 3 && s[CF[i][ori]] !== 'U' && s[CF[i][ori]] !== 'D') ori++;
    if (ori === 3) return null;
    const first = s[CF[i][ori]];
    const c1 = s[CF[i][(ori + 1) % 3]];
    const c2 = s[CF[i][(ori + 2) % 3]];
    let j = -1;
    for (let k = 0; k < 8; k++) {
      if (CC[k][0] === first && CC[k][1] === c1 && CC[k][2] === c2) { j = k; break; }
    }
    if (j < 0 || seenC.has(j)) return null;
    seenC.add(j);
    cp[i] = j;
    co[i] = ori;
  }
  const seenE = new Set();
  for (let i = 0; i < 12; i++) {
    const a = s[EF[i][0]];
    const b = s[EF[i][1]];
    let j = -1;
    let o = 0;
    for (let k = 0; k < 12; k++) if (EC[k][0] === a && EC[k][1] === b) { j = k; break; }
    if (j < 0) {
      for (let k = 0; k < 12; k++) if (EC[k][0] === b && EC[k][1] === a) { j = k; break; }
      o = 1;
    }
    if (j < 0 || seenE.has(j)) return null;
    seenE.add(j);
    ep[i] = j;
    eo[i] = o;
  }
  return { cp, co, ep, eo };
}

// The facelet string of a cubie state (inverse of fromFacelets).
function toFacelets(st) {
  const out = new Array(54);
  for (let i = 0; i < 6; i++) out[9 * i + 4] = FACES[i];
  for (let i = 0; i < 8; i++) {
    for (let n = 0; n < 3; n++) out[CF[i][(n + st.co[i]) % 3]] = CC[st.cp[i]][n];
  }
  for (let i = 0; i < 12; i++) {
    for (let n = 0; n < 2; n++) out[EF[i][(n + st.eo[i]) % 2]] = EC[st.ep[i]][n];
  }
  return out.join('');
}

// ---------- coordinates ----------
// twist: corner twists as a base-3 number over the first seven corners (the
// eighth follows from the twist sum). flip: edge flips as a base-2 number over
// the first eleven edges. slice: which four of the twelve slots hold the middle
// slice edges, ranked by the combinatorial number system. cperm/eperm/mperm:
// permutations as factoradic (Lehmer) codes.

const FACT = [1, 1, 2, 6, 24, 120, 720, 5040, 40320, 362880, 3628800, 39916800, 479001600];
const BINOM = [];
for (let n = 0; n <= 12; n++) {
  BINOM.push([1, 0, 0, 0, 0]);
  for (let k = 1; k <= 4; k++) {
    BINOM[n][k] = (n < k) ? 0 : ((n > 0 ? BINOM[n - 1][k] : 0) + (k > 0 && n > 0 ? BINOM[n - 1][k - 1] : 0));
  }
}
const binom = (n, k) => (n < 0 || k < 0 || k > n ? 0 : BINOM[n][k]);

function twistOf(co) {
  let t = 0;
  for (let i = 6; i >= 0; i--) t = t * 3 + co[i];
  return t;
}
function twistToCo(t, co) {
  let s = 0;
  for (let i = 0; i < 7; i++) {
    co[i] = t % 3;
    s += co[i];
    t = (t / 3) | 0;
  }
  co[7] = (3 - (s % 3)) % 3;
}
function flipOf(eo) {
  let f = 0;
  for (let i = 10; i >= 0; i--) f = f * 2 + eo[i];
  return f;
}
function flipToEo(f, eo) {
  let s = 0;
  for (let i = 0; i < 11; i++) {
    eo[i] = f & 1;
    s += eo[i];
    f >>= 1;
  }
  eo[11] = s & 1;
}
function sliceOf(ep) {
  const pos = [];
  for (let i = 0; i < 12; i++) if (ep[i] >= 8) pos.push(i);
  return binom(pos[0], 1) + binom(pos[1], 2) + binom(pos[2], 3) + binom(pos[3], 4);
}
function sliceToPos(s) {
  const pos = [0, 0, 0, 0];
  for (let k = 3; k >= 0; k--) {
    let p = k;
    while (binom(p + 1, k + 1) <= s) p++;
    pos[k] = p;
    s -= binom(p, k + 1);
  }
  return pos;
}
function permOf(p) {
  const n = p.length;
  let idx = 0;
  for (let i = 0; i < n; i++) {
    let c = 0;
    for (let j = i + 1; j < n; j++) if (p[j] < p[i]) c++;
    idx = idx * (n - i) + c;
  }
  return idx;
}
function permToArr(idx, n, out) {
  const rem = [];
  for (let i = 0; i < n; i++) rem.push(i);
  for (let i = 0; i < n; i++) {
    const f = FACT[n - 1 - i];
    const d = (idx / f) | 0;
    idx -= d * f;
    out[i] = rem[d];
    rem.splice(d, 1);
  }
}

// ---------- move tables ----------
// twistMove / flipMove / sliceMove: how each of the 18 moves changes the
// phase-1 coordinates. cPermMove / ePermMove / mPermMove: how the ten phase-2
// moves (U, U2, U', D, D2, D', R2, L2, F2, B2) change the phase-2 coordinates.
const TWIST_N = 2187;
const FLIP_N = 2048;
const SLICE_N = 495;
const PERM_N = 40320;

const twistMove = new Uint16Array(TWIST_N * 18);
const flipMove = new Uint16Array(FLIP_N * 18);
const sliceMove = new Uint16Array(SLICE_N * 18);
{
  const co = new Array(8);
  const co2 = new Array(8);
  for (let t = 0; t < TWIST_N; t++) {
    twistToCo(t, co);
    for (let m = 0; m < 18; m++) {
      const pm = MCP[m];
      const dm = MCO[m];
      for (let to = 0; to < 8; to++) co2[to] = (co[pm[to]] + dm[to]) % 3;
      twistMove[t * 18 + m] = twistOf(co2);
    }
  }
  const eo = new Array(12);
  const eo2 = new Array(12);
  for (let f = 0; f < FLIP_N; f++) {
    flipToEo(f, eo);
    for (let m = 0; m < 18; m++) {
      const pm = MEP[m];
      const dm = MEO[m];
      for (let to = 0; to < 12; to++) eo2[to] = (eo[pm[to]] + dm[to]) % 2;
      flipMove[f * 18 + m] = flipOf(eo2);
    }
  }
  const isS = new Array(12);
  const isS2 = new Array(12);
  for (let s = 0; s < SLICE_N; s++) {
    const pp = sliceToPos(s);
    for (let i = 0; i < 12; i++) isS[i] = 0;
    for (let k = 0; k < 4; k++) isS[pp[k]] = 1;
    for (let m = 0; m < 18; m++) {
      const pm = MEP[m];
      for (let to = 0; to < 12; to++) isS2[to] = isS[pm[to]];
      let v = 0;
      let k = 0;
      for (let i = 0; i < 12; i++) {
        if (isS2[i]) { v += binom(i, k + 1); k++; }
      }
      sliceMove[s * 18 + m] = v;
    }
  }
}

// Phase-2 moves and their faces (for the no-repeat / no-reverse-opposite rule).
const P2 = [0, 1, 2, 9, 10, 11, 4, 13, 7, 16];
const P2FACE = [0, 0, 0, 3, 3, 3, 1, 4, 2, 5];

const cPermMove = new Uint16Array(PERM_N * 10);
const ePermMove = new Uint16Array(PERM_N * 10);
const mPermMove = new Uint8Array(24 * 10);
{
  const cp = new Array(8);
  const cp2 = new Array(8);
  for (let c = 0; c < PERM_N; c++) {
    permToArr(c, 8, cp);
    for (let k = 0; k < 10; k++) {
      const pm = MCP[P2[k]];
      for (let to = 0; to < 8; to++) cp2[to] = cp[pm[to]];
      cPermMove[c * 10 + k] = permOf(cp2);
    }
  }
  const ep = new Array(8);
  const ep2 = new Array(8);
  for (let e = 0; e < PERM_N; e++) {
    permToArr(e, 8, ep);
    for (let k = 0; k < 10; k++) {
      const pm = MEP[P2[k]];
      for (let to = 0; to < 8; to++) ep2[to] = ep[pm[to]];
      ePermMove[e * 10 + k] = permOf(ep2);
    }
  }
  const mp = new Array(4);
  const mp2 = new Array(4);
  for (let q = 0; q < 24; q++) {
    permToArr(q, 4, mp);
    for (let k = 0; k < 10; k++) {
      const pm = MEP[P2[k]];
      for (let to = 0; to < 4; to++) mp2[to] = mp[pm[8 + to] - 8];
      mPermMove[q * 10 + k] = permOf(mp2);
    }
  }
}

// ---------- pruning tables (breadth-first, exact distances) ----------
// A pruning table entry is the exact distance from the solved state in the
// projection it indexes, hence an admissible lower bound for the search.
function bfsSingle(size, moveTable, nMoves, start) {
  const depth = new Int8Array(size).fill(-1);
  const queue = new Int32Array(size);
  let head = 0;
  let tail = 0;
  depth[start] = 0;
  queue[tail++] = start;
  while (head < tail) {
    const cur = queue[head++];
    const d = depth[cur];
    for (let m = 0; m < nMoves; m++) {
      const nxt = moveTable[cur * nMoves + m];
      if (depth[nxt] < 0) {
        depth[nxt] = d + 1;
        queue[tail++] = nxt;
      }
    }
  }
  return depth;
}
function bfsPair(sizeA, sizeB, moveA, moveB, nMoves, startA, startB) {
  const n = sizeA * sizeB;
  const depth = new Int8Array(n).fill(-1);
  const queue = new Int32Array(n);
  let head = 0;
  let tail = 0;
  const start = startA * sizeB + startB;
  depth[start] = 0;
  queue[tail++] = start;
  while (head < tail) {
    const cur = queue[head++];
    const d = depth[cur];
    const a = (cur / sizeB) | 0;
    const b = cur % sizeB;
    for (let m = 0; m < nMoves; m++) {
      const nxt = moveA[a * nMoves + m] * sizeB + moveB[b * nMoves + m];
      if (depth[nxt] < 0) {
        depth[nxt] = d + 1;
        queue[tail++] = nxt;
      }
    }
  }
  return depth;
}

// The solved slice coordinate is 494 (slice edges in slots 8, 9, 10, 11).
const SLICE_SOLVED = 494;
const sliceTwistPrun = bfsPair(SLICE_N, TWIST_N, sliceMove, twistMove, 18, SLICE_SOLVED, 0);
const sliceFlipPrun = bfsPair(SLICE_N, FLIP_N, sliceMove, flipMove, 18, SLICE_SOLVED, 0);
const cPermPrun = bfsSingle(PERM_N, cPermMove, 10, 0);
const ePermPrun = bfsSingle(PERM_N, ePermMove, 10, 0);
const mPermPrun = bfsSingle(24, mPermMove, 10, 0);

// ---------- search ----------
// Two-phase search, built for speed. Phase 1 is enumerated once per depth:
// for d1 = 0, 1, 2, ... every phase-1 solution of exactly d1 moves is found
// (depth-first, guided by the pruning tables, which keep the search on paths
// that stay near the subgroup), and phase 2 is tried for each. The best total
// found so far caps every later phase-2 attempt, so work is only ever spent on
// solutions that would beat the current best. This avoids the trap of
// re-proving, for every total length in turn, that no shorter solution exists:
// the phase-1 tree is walked once per depth, not once per total. All limits
// are node counts, so the search is deterministic and its cost is bounded no
// matter how the set looks.

let nodes = 0;
let nodeLimit = 0;
let aborted = false;
let found2Len = -1;
let bestMoves = null;
let bestLen = 25; // no solution yet; a solution counts when it is under 25 moves
let initState = null;
// A single finishing attempt may not burn the cube's whole budget on one
// prefix whose suffix is long: the cap abandons that prefix and the search
// moves on to the next candidate.
let p2Nodes = 0;
let p2Abort = false;
const P2_NODE_LIMIT = 1000000;

const path1 = new Int8Array(28);
const path2 = new Int8Array(28);

// Per-depth candidate lists (indexed depth * width + slot) so recursion never
// clobbers a caller's ordering.
const cand1K = new Int8Array(28 * 18);
const cand1H = new Int8Array(28 * 18);
const cand1T = new Uint16Array(28 * 18);
const cand1F = new Uint16Array(28 * 18);
const cand1S = new Uint16Array(28 * 18);
const cand2K = new Int8Array(28 * 10);
const cand2H = new Int8Array(28 * 10);
const cand2C = new Uint16Array(28 * 10);
const cand2E = new Uint16Array(28 * 10);
const cand2Q = new Uint8Array(28 * 10);

// Scratch cubies for replaying a phase-1 prefix (only at solved nodes).
const rpCp = new Array(8);
const rpCo = new Array(8);
const rpEp = new Array(12);
const rpEo = new Array(12);
const rpCp2 = new Array(8);
const rpCo2 = new Array(8);
const rpEp2 = new Array(12);
const rpEo2 = new Array(12);
const rpEp8 = new Array(8);
const rpMp4 = new Array(4);

// Phase-2 search from a phase-1-solved state. Returns true with the suffix in
// path2[0..found2Len-1] when the cube is solved within maxDepth moves.
function dfs2(depth, maxDepth, cperm, eperm, mperm, prevFace) {
  if (aborted || p2Abort) return false;
  if (++nodes > nodeLimit) {
    aborted = true;
    return false;
  }
  if (++p2Nodes > P2_NODE_LIMIT) {
    p2Abort = true;
    return false;
  }
  let h = cPermPrun[cperm];
  const he = ePermPrun[eperm];
  if (he > h) h = he;
  const hm = mPermPrun[mperm];
  if (hm > h) h = hm;
  if (depth + h > maxDepth) return false;
  if (h === 0) {
    found2Len = depth;
    return true;
  }
  if (depth === maxDepth) return false;
  const base = depth * 10;
  let n = 0;
  for (let k = 0; k < 10; k++) {
    const f = P2FACE[k];
    if (f === prevFace) continue;
    if (prevFace - f === 3) continue; // opposite face in reverse order: same cube
    const c2 = cPermMove[cperm * 10 + k];
    const e2 = ePermMove[eperm * 10 + k];
    const q2 = mPermMove[mperm * 10 + k];
    let h2 = cPermPrun[c2];
    const h2e = ePermPrun[e2];
    if (h2e > h2) h2 = h2e;
    const h2m = mPermPrun[q2];
    if (h2m > h2) h2 = h2m;
    let i = n;
    while (i > 0 && cand2H[base + i - 1] > h2) {
      cand2K[base + i] = cand2K[base + i - 1];
      cand2H[base + i] = cand2H[base + i - 1];
      cand2C[base + i] = cand2C[base + i - 1];
      cand2E[base + i] = cand2E[base + i - 1];
      cand2Q[base + i] = cand2Q[base + i - 1];
      i--;
    }
    cand2K[base + i] = k;
    cand2H[base + i] = h2;
    cand2C[base + i] = c2;
    cand2E[base + i] = e2;
    cand2Q[base + i] = q2;
    n++;
  }
  for (let i = 0; i < n; i++) {
    const k = cand2K[base + i];
    path2[depth] = P2[k];
    if (dfs2(depth + 1, maxDepth, cand2C[base + i], cand2E[base + i], cand2Q[base + i], P2FACE[k])) return true;
    if (aborted || p2Abort) return false;
  }
  return false;
}

// Replay a phase-1 prefix to get the phase-2 coordinates of the state it
// reaches, plus the phase-2 lower bound h2 for that state.
function phase2Coords(d1) {
  for (let i = 0; i < 8; i++) {
    rpCp[i] = initState.cp[i];
    rpCo[i] = initState.co[i];
  }
  for (let i = 0; i < 12; i++) {
    rpEp[i] = initState.ep[i];
    rpEo[i] = initState.eo[i];
  }
  for (let s = 0; s < d1; s++) {
    const m = path1[s];
    const pm = MCP[m];
    const dm = MCO[m];
    const pe = MEP[m];
    const de = MEO[m];
    for (let to = 0; to < 8; to++) {
      rpCp2[to] = rpCp[pm[to]];
      rpCo2[to] = (rpCo[pm[to]] + dm[to]) % 3;
    }
    for (let to = 0; to < 12; to++) {
      rpEp2[to] = rpEp[pe[to]];
      rpEo2[to] = (rpEo[pe[to]] + de[to]) % 2;
    }
    for (let i = 0; i < 8; i++) {
      rpCp[i] = rpCp2[i];
      rpCo[i] = rpCo2[i];
    }
    for (let i = 0; i < 12; i++) {
      rpEp[i] = rpEp2[i];
      rpEo[i] = rpEo2[i];
    }
  }
  const cperm = permOf(rpCp);
  for (let i = 0; i < 8; i++) rpEp8[i] = rpEp[i];
  const eperm = permOf(rpEp8);
  for (let i = 0; i < 4; i++) rpMp4[i] = rpEp[8 + i] - 8;
  const mperm = permOf(rpMp4);
  const h2 = Math.max(cPermPrun[cperm], ePermPrun[eperm], mPermPrun[mperm]);
  return { cperm, eperm, mperm, h2 };
}

// Try to finish a phase-1-solved state (reached after d1 moves, prefix in
// path1) within maxD2 phase-2 moves. On success bestMoves holds the whole
// solution and bestLen its length; the caller only ever asks for a strictly
// better total.
function tryPhase2(d1, maxD2) {
  const { cperm, eperm, mperm, h2 } = phase2Coords(d1);
  // Shortest suffix first: try the phase-2 depth limit upward from its lower
  // bound, so the first success is the shortest suffix for this prefix. A
  // tight limit prunes far harder than a loose one, so this costs far fewer
  // nodes than one pass with a generous limit.
  p2Nodes = 0;
  p2Abort = false;
  for (let d2 = h2; d2 <= maxD2; d2++) {
    found2Len = -1;
    if (dfs2(0, d2, cperm, eperm, mperm, -1)) {
      bestMoves = [];
      for (let i = 0; i < d1; i++) bestMoves.push(path1[i]);
      for (let i = 0; i < found2Len; i++) bestMoves.push(path2[i]);
      bestLen = bestMoves.length;
      return true;
    }
    if (aborted || p2Abort) return false;
  }
  return false;
}

// Phase-1 solutions collected at the current depth, each with its phase-2
// lower bound, so the finishing attempts can go to the most promising first.
let candidates = [];
let candFull = false;
const CAND_CAP = 2000;

// Enumerate phase-1 solutions of exactly d1Limit moves, collecting them
// (with their phase-2 lower bound) instead of finishing them on the spot: a
// finishing attempt costs far more than the replay that scores a candidate,
// so the attempts go to the best lower bounds first. A solved node before the
// limit was already tried at its own depth, so the search just keeps going
// deeper through it.
function enumPhase1(depth, d1Limit, twist, flip, slice, prevFace) {
  if (aborted || candFull) return;
  if (++nodes > nodeLimit) {
    aborted = true;
    return;
  }
  const h = Math.max(sliceTwistPrun[slice * 2187 + twist], sliceFlipPrun[slice * 2048 + flip]);
  if (depth + h > d1Limit) return;
  if (h === 0) {
    if (depth === d1Limit) {
      const { h2 } = phase2Coords(depth);
      const moves = [];
      for (let i = 0; i < depth; i++) moves.push(path1[i]);
      candidates.push({ moves, h2 });
      if (candidates.length >= CAND_CAP) candFull = true;
      return;
    }
    // Solved early: already tried at its own depth; go deeper through it.
  }
  if (depth === d1Limit) return;
  const base = depth * 18;
  let n = 0;
  for (let m = 0; m < 18; m++) {
    const f = (m / 3) | 0;
    if (f === prevFace) continue;
    if (prevFace - f === 3) continue; // opposite face in reverse order: same cube
    const t2 = twistMove[twist * 18 + m];
    const f2 = flipMove[flip * 18 + m];
    const s2 = sliceMove[slice * 18 + m];
    let h2 = sliceTwistPrun[s2 * 2187 + t2];
    const h2f = sliceFlipPrun[s2 * 2048 + f2];
    if (h2f > h2) h2 = h2f;
    let i = n;
    while (i > 0 && cand1H[base + i - 1] > h2) {
      cand1K[base + i] = cand1K[base + i - 1];
      cand1H[base + i] = cand1H[base + i - 1];
      cand1T[base + i] = cand1T[base + i - 1];
      cand1F[base + i] = cand1F[base + i - 1];
      cand1S[base + i] = cand1S[base + i - 1];
      i--;
    }
    cand1K[base + i] = m;
    cand1H[base + i] = h2;
    cand1T[base + i] = t2;
    cand1F[base + i] = f2;
    cand1S[base + i] = s2;
    n++;
  }
  for (let i = 0; i < n; i++) {
    const m = cand1K[base + i];
    path1[depth] = m;
    enumPhase1(depth + 1, d1Limit, cand1T[base + i], cand1F[base + i], cand1S[base + i], (m / 3) | 0);
    if (aborted || candFull) return;
  }
}

// Solve one cube within the node budget. Returns the best move list found, or
// null when the budget ran out before any solution was found.
function solveCube(state, budget) {
  initState = state;
  const twist0 = twistOf(state.co);
  const flip0 = flipOf(state.eo);
  const slice0 = sliceOf(state.ep);
  let solved = twist0 === 0 && flip0 === 0 && slice0 === 0;
  if (solved) {
    for (let i = 0; i < 8; i++) if (state.cp[i] !== i) solved = false;
    for (let i = 0; i < 12; i++) if (state.ep[i] !== i) solved = false;
    if (solved) return [];
  }
  nodes = 0;
  nodeLimit = budget;
  aborted = false;
  bestMoves = null;
  bestLen = 25;
  // The subgroup is at most 12 moves away; walk each phase-1 depth in turn.
  // Deeper phase-1 depths are only worth their cost while they can still beat
  // the best total found so far.
  for (let d1 = 0; d1 <= 12; d1++) {
    if (d1 >= bestLen) break;
    candidates = [];
    candFull = false;
    enumPhase1(0, d1, twist0, flip0, slice0, -1);
    if (aborted) break;
    // Finish the most promising prefixes first: the lower bound d1 + h2 can
    // only grow as the list is walked in h2 order, so the walk stops as soon
    // as no candidate left can beat the best total.
    candidates.sort((a, b) => a.h2 - b.h2);
    for (const cand of candidates) {
      if (d1 + cand.h2 >= bestLen) break;
      for (let i = 0; i < d1; i++) path1[i] = cand.moves[i];
      tryPhase2(d1, bestLen - d1 - 1);
      if (aborted) break;
    }
    if (aborted) break;
  }
  return bestMoves;
}

// ---------- driver ----------
// One node budget for the whole set, shared out cube by cube: a cube that
// solves cheaply leaves its share to the harder cubes after it. The budget is
// sized so the whole run stays far inside the 60-second wall on one CPU.
const TOTAL_NODES = 240000000;

function main() {
  const I = process.env.MAKEFUN_INPUT_DIR ?? '/input';
  const O = process.env.MAKEFUN_OUTPUT_DIR ?? '/output';
  const ids = readdirSync(I).sort();
  let remaining = TOTAL_NODES;
  for (let ci = 0; ci < ids.length; ci++) {
    const id = ids[ci];
    const cubeTxt = readFileSync(join(I, id, 'cube.txt'), 'utf8').trim();
    const state = fromFacelets(cubeTxt);
    let moves = null;
    if (state && toFacelets(state) === cubeTxt) {
      const budget = Math.max(100000, Math.floor(remaining / (ids.length - ci)));
      moves = solveCube(state, budget);
      remaining -= nodes;
      if (remaining < 0) remaining = 0;
    }
    // An empty string is still a well-formed answer; it simply scores nothing
    // for that cube, and it keeps every instance answered in the stated format.
    const text = moves ? moves.map(moveName).join(' ') : '';
    mkdirSync(join(O, id), { recursive: true });
    writeFileSync(join(O, id, 'solution.txt'), text + '\n');
  }
}

main();
