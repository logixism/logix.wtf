// A BLUE_N × BLUE_N blue-noise threshold map: every value 0..255 equally often, spread so that no two close
// texels are near in value (a dither with it looks like fine grain instead of the Bayer matrix's crosshatch).
// Made with the void phase of the void-and-cluster method: points go one by one into the emptiest spot (the
// lowest Gaussian energy, on a torus so the map tiles), and the order each went in is its threshold. Made on
// first use (a few tens of ms) and kept.
export const BLUE_N = 64;
let made: Uint8Array | null = null;
export const blueNoise = () => {
  if (made) return made;
  const N = BLUE_N, n = N * N, R = 6, side = 2 * R + 1, energy = new Float32Array(n), taken = new Uint8Array(n), rank = new Uint8Array(n);
  const kernel = new Float32Array(side * side);
  for (let dy = -R; dy <= R; dy++) for (let dx = -R; dx <= R; dx++) kernel[(dy + R) * side + dx + R] = Math.exp(-(dx * dx + dy * dy) / (2 * 1.9 * 1.9));
  for (let k = 0; k < n; k++) {
    // the emptiest free spot, looking from a random place so ties fall anywhere
    let best = 0, low = Infinity;
    const from = (Math.random() * n) | 0;
    for (let j = 0; j < n; j++) {
      const i = (from + j) % n;
      if (!taken[i] && energy[i] < low) { low = energy[i]; best = i; }
    }
    taken[best] = 1;
    rank[best] = Math.floor((k * 256) / n);
    const bx = best % N, by = (best / N) | 0;
    for (let dy = -R; dy <= R; dy++) {
      const row = ((by + dy + N) % N) * N;
      for (let dx = -R; dx <= R; dx++) energy[row + ((bx + dx + N) % N)] += kernel[(dy + R) * side + dx + R];
    }
  }
  return (made = rank);
};
