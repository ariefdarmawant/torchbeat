// Torchbeat palette. One character per color so sprite matrices stay readable.
// Every hex the gno.land Render page uses appears here verbatim (marked "chain"), so the chain-drawn
// map and the game read as one product. Ramps lean warm: shadows drift toward brown, highlights toward cream.
// Light comes from the top-left; the outline color is the page background.

export const TRANSPARENT = '.';

export const PALETTE = {
  // darks and stone
  K: '#14110f', // outline + background (chain: background)
  '0': '#000000', // pit (chain)
  '2': '#1f1a17', // floor crevice / deep shadow
  '3': '#2a2420', // floor (chain)
  '4': '#342c27', // floor light
  '5': '#4a3f36', // wall (chain)
  '6': '#5e5045', // wall light
  '7': '#7a6957', // wall highlight / dust
  c: '#6b5a48', // crumble (chain)
  '8': '#8a8378', // spikes, steel (chain)
  a: '#e0d4b0', // arrow, bone, steel glint (chain)
  // people
  h: '#f2e3c6', // hero (chain)
  H: '#c49f7e', // skin shade
  w: '#fff8e8', // hit flash, glints
  // gold, bronze, leather
  Y: '#ffd27a', // flame core, gold glint
  g: '#e8b04a', // hub gold (chain)
  y: '#d9a441', // chest (chain)
  G: '#b08d57', // gate closed, bronze (chain)
  b: '#5a4a30', // gate open, leather (chain)
  // fire
  o: '#ff8a3d', // fireball (chain)
  O: '#c4501f', // ember
  // archer reds
  r: '#d07a6a', // archer (chain)
  R: '#8a4440', // archer dark, heart shade
  // greens
  l: '#b6e88f', // slime light
  s: '#7bc96f', // slime (chain)
  e: '#5fbf77', // exit (chain)
  S: '#3c7448', // slime dark, moss
  // plate teal
  P: '#5e9a82', // plate light
  p: '#3d6b5a', // plate (chain)
  // brute purples
  v: '#9a7bd0', // brute (chain)
  V: '#5d4690', // brute dark
  // gargoyle blues
  n: '#a9c3e8', // gargoyle light
  u: '#6f93c9', // gargoyle (chain)
  U: '#3d5785', // gargoyle dark
};

export function hexToRgb(hex) {
  const v = parseInt(hex.slice(1), 16);
  return [(v >> 16) & 0xff, (v >> 8) & 0xff, v & 0xff];
}
