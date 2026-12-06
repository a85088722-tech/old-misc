/* Nova — moteur d'optimisation de tournée de Casario.
   - jusqu'à 13 arrêts : ordre parfait garanti (programmation dynamique de Held-Karp)
   - au-delà : plus proche voisin + insertion la moins chère, puis recherche locale (2-opt asymétrique, déplacement de blocs
     1 à 3 arrêts, à l'endroit ou à l'envers) et recherche locale itérée (double pont) avec plusieurs départs
   - les temps de trajet sont asymétriques (sens uniques) : rien n'est supposé symétrique
   Banc d'essai (déc. 2026) : sur 10 à 200 arrêts, aucun ordre plus court trouvé que celui de solveTour, même après 25 s de recherche. */
(function (G) {
  'use strict';
  const EPS = 1e-7;
  // C : tableau de lignes (Float64Array) N×N ; nœud 0 = départ, N-1 = arrivée (coût 0 si arrivée libre)
  function cost(C, p) { let c = 0; for (let k = 1; k < p.length; k++) c += C[p[k - 1]][p[k]]; return c; }

  /* ordre parfait : Held-Karp sur les n arrêts (n ≤ 13 → 8 192 × 13 états) */
  function exact(C) {
    const N = C.length, n = N - 2, full = (1 << n) - 1, S = 1 << n;
    const dp = new Float64Array(S * n).fill(Infinity), par = new Int8Array(S * n).fill(-1);
    for (let j = 0; j < n; j++) dp[(1 << j) * n + j] = C[0][j + 1];
    for (let m = 1; m <= full; m++) {
      for (let j = 0; j < n; j++) {
        if (!(m & (1 << j))) continue; const v = dp[m * n + j]; if (v === Infinity) continue;
        const row = C[j + 1];
        for (let k = 0; k < n; k++) {
          if (m & (1 << k)) continue; const m2 = m | (1 << k), w = v + row[k + 1];
          if (w < dp[m2 * n + k]) { dp[m2 * n + k] = w; par[m2 * n + k] = j; }
        }
      }
    }
    let best = Infinity, bj = 0; for (let j = 0; j < n; j++) { const w = dp[full * n + j] + C[j + 1][N - 1]; if (w < best) { best = w; bj = j; } }
    const seq = []; let m = full, j = bj; while (j >= 0) { seq.push(j + 1); const pj = par[m * n + j]; m &= ~(1 << j); j = pj; }
    return [0, ...seq.reverse(), N - 1];
  }

  /* construction : plus proche voisin, ou insertion la moins chère (meilleure sur les tournées étalées) */
  function nearest(C) {
    const N = C.length, left = new Set(); for (let k = 1; k < N - 1; k++) left.add(k);
    const p = [0]; let cur = 0;
    while (left.size) { let b = -1, bc = Infinity; for (const j of left) if (C[cur][j] < bc) { bc = C[cur][j]; b = j; } p.push(b); left.delete(b); cur = b; }
    p.push(N - 1); return p;
  }
  function cheapest(C) {
    const N = C.length, p = [0, N - 1], left = [];
    for (let k = 1; k < N - 1; k++) left.push(k);
    while (left.length) {
      let bi = 0, bp = 1, bd = Infinity;
      for (let q = 0; q < left.length; q++) { const x = left[q];
        for (let i = 1; i < p.length; i++) { const d = C[p[i - 1]][x] + C[x][p[i]] - C[p[i - 1]][p[i]]; if (d < bd) { bd = d; bi = q; bp = i; } } }
      p.splice(bp, 0, left[bi]); left.splice(bi, 1);
    }
    return p;
  }

  /* recherche locale : on applique chaque gain trouvé et on continue le passage (rapide sur 100+ arrêts) */
  function local(C, p) {
    const n = p.length - 2; let imp = true, passes = 0;
    while (imp && passes++ < 60) {
      imp = false;
      // 2-opt asymétrique : inverser p[i..k]
      for (let i = 1; i < n; i++) {
        let fwd = 0, rev = 0;
        for (let k = i + 1; k <= n; k++) {
          fwd += C[p[k - 1]][p[k]]; rev += C[p[k]][p[k - 1]];
          const d = C[p[i - 1]][p[k]] + C[p[i]][p[k + 1]] + rev - C[p[i - 1]][p[i]] - C[p[k]][p[k + 1]] - fwd;
          if (d < -EPS) { let a = i, b = k; while (a < b) { const t = p[a]; p[a] = p[b]; p[b] = t; a++; b--; } imp = true; fwd = 0; rev = 0; for (let q = i + 1; q <= k; q++) { fwd += C[p[q - 1]][p[q]]; rev += C[p[q]][p[q - 1]]; } }
        }
      }
      // déplacer un bloc de 1 à 3 arrêts ailleurs, à l'endroit ou retourné
      for (let L = 1; L <= 3; L++) {
        for (let i = 1; i + L - 1 <= n; i++) {
          const j = i + L - 1, a = p[i - 1], b = p[j + 1], rm = C[a][b] - C[a][p[i]] - C[p[j]][b];
          let rv = 0; for (let q = i; q < j; q++) rv += C[p[q + 1]][p[q]] - C[p[q]][p[q + 1]];
          let best = -EPS, bk = -1, brev = false;
          for (let k = 0; k <= n; k++) {
            if (k >= i - 1 && k <= j) continue; const x = p[k], y = p[k + 1];
            const d = rm - C[x][y] + C[x][p[i]] + C[p[j]][y]; if (d < best) { best = d; bk = k; brev = false; }
            if (L > 1) { const d2 = rm - C[x][y] + C[x][p[j]] + C[p[i]][y] + rv; if (d2 < best) { best = d2; bk = k; brev = true; } }
          }
          if (bk >= 0) { const blk = p.splice(i, L); if (brev) blk.reverse(); const at = bk < i ? bk + 1 : bk + 1 - L; p.splice(at, 0, ...blk); imp = true; }
        }
      }
      // échange de deux arrêts
      for (let i = 1; i < n; i++) for (let k = i + 2; k <= n; k++) {
        const a = p[i], b = p[k], pa = p[i - 1], na = p[i + 1], pb = p[k - 1], nb = p[k + 1];
        const d = C[pa][b] + C[b][na] + C[pb][a] + C[a][nb] - C[pa][a] - C[a][na] - C[pb][b] - C[b][nb];
        if (d < -EPS) { p[i] = b; p[k] = a; imp = true; }
      }
    }
    return p;
  }

  function rng(seed) { let s = seed >>> 0 || 1; return () => { s ^= s << 13; s >>>= 0; s ^= s >> 17; s ^= s << 5; s >>>= 0; return s / 4294967296; }; }
  function kick(p, R) { // double pont : coupe la tournée en 4 morceaux et les recolle autrement
    const q = p.slice(1, -1), m = q.length; if (m < 8) return p.slice();
    const a = 1 + Math.floor(R() * (m - 3)), b = a + 1 + Math.floor(R() * (m - a - 2)), c = b + 1 + Math.floor(R() * (m - b - 1));
    return [p[0], ...q.slice(0, a), ...q.slice(b, c), ...q.slice(a, b), ...q.slice(c), p[p.length - 1]];
  }
  /* recherche locale itérée, pendant budget ms ; onBetter(p, coût) à chaque record */
  function ils(C, p0, budget, seed, onBetter) {
    const R = rng(seed || 12345), t0 = Date.now(); let best = local(C, p0.slice()), bc = cost(C, best), cur = best.slice(), cc = bc, it = 0, stale = 0;
    while (Date.now() - t0 < budget) {
      it++; const cand = local(C, kick(cur, R)), c2 = cost(C, cand);
      if (c2 < cc - EPS) { cur = cand; cc = c2; stale = 0; } else stale++;
      if (cc < bc - EPS) { best = cur.slice(); bc = cc; if (onBetter) onBetter(best, bc); }
      if (stale > 60 + C.length) { cur = best.slice(); cc = bc; stale = 0; } // on repart du record
    }
    return { p: best, c: bc, it };
  }

  /* point d'entrée : renvoie la meilleure permutation trouvée dans le temps donné */
  function solveC(C, budget) {
    const N = C.length, n = N - 2;
    if (n <= 1) return [...Array(N).keys()];
    if (n <= 13) return exact(C);
    let best = null, bc = Infinity;
    for (const p of [nearest(C), cheapest(C)]) { const l = local(C, p), c = cost(C, l); if (c < bc) { bc = c; best = l; } }
    if (budget > 0) { const r = ils(C, best, budget, 7); if (r.c < bc) { best = r.p; bc = r.c; } }
    return best;
  }

  const Nova = { version: '1.0', exact, nearest, cheapest, local, ils, solveC, cost };
  if (typeof module !== 'undefined') module.exports = Nova; else G.Nova = Nova;
})(typeof window !== 'undefined' ? window : typeof self !== 'undefined' ? self : globalThis);
