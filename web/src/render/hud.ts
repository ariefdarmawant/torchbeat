// The HUD strip above the board and the caption below it. Drawn in device
// pixels with the board's integer scale so sprites stay crisp; text uses
// Pixelify Sans at a whole multiple of the scale.

import type { Atlas } from './atlas';

export const HUD_H = 20;
export const CAPTION_H = 14;
export const FONT = '"Pixelify Sans", ui-monospace, monospace';

export const INK = '#f2e3c6';
export const DIM = '#7a6957';
export const GOLD = '#e8b04a';
export const RED = '#d07a6a';
export const GREEN = '#5fbf77';

export interface HudInfo {
  hp: number;
  maxHp: number;
  dashCd: number;
  dashMax: number;
  beats: number;
  par: number;
  name: string;
  objective: 'EXIT' | 'SLAY';
  /** perf ms of the last hurt, for the heart bounce. */
  hurtAt: number;
  /** perf ms when the dash became ready again. */
  dashReadyAt: number;
  /** perf ms of the last step, for the counter pulse. */
  stepAt: number;
  rewinding: boolean;
}

export function drawHud(ctx: CanvasRenderingContext2D, atlas: Atlas, s: number, ox: number, oy: number, bw: number, bh: number, h: HudInfo, now: number): void {
  const top = oy - HUD_H * s;
  ctx.setTransform(s, 0, 0, s, ox, top);
  // Hearts: 16 px frames with the heart inset, spaced 12 px.
  for (let i = 0; i < h.maxHp; i++) {
    const lost = i >= h.hp;
    const pop = lost && i === h.hp && now - h.hurtAt < 300 ? Math.sin(((now - h.hurtAt) / 300) * Math.PI) * 2 : 0;
    atlas.draw(ctx, lost ? 'heart_empty' : 'heart_full', -2 + i * 12, 2 - Math.round(pop));
  }
  // Dash pips: one per beat of cooldown, lit as it recharges; all lit means ready.
  const px0 = h.maxHp * 12 + 6;
  const lit = h.dashMax - h.dashCd;
  const ready = h.dashCd === 0;
  const flash = ready && now - h.dashReadyAt < 220;
  const gap = h.dashMax > 5 ? 7 : 9; // the pip art is 10 px wide; long cooldowns pack tighter
  for (let i = 0; i < h.dashMax; i++) {
    const on = i < lit;
    atlas.draw(ctx, 'dash_pip', px0 + i * gap - 3, 2, { alpha: on ? (ready ? 1 : 0.55) : 0.18, white: flash });
  }

  // Beat counter on the right: beats so far, par, and the split once over par.
  ctx.setTransform(1, 0, 0, 1, 0, 0);
  const size = Math.round(9 * s);
  const small = Math.round(6 * s);
  const right = ox + bw * s;
  const mid = top + Math.round(HUD_H * s * 0.55);
  ctx.textBaseline = 'middle';
  ctx.textAlign = 'right';
  let x = right;
  // Split against par: minus while under (beats to spare), plus once over.
  // A room without a par yet (Forge test-play, par 0) shows the beats only.
  const over = h.par > 0 ? h.beats - h.par : 0;
  if (h.par > 0) {
    ctx.font = `${small}px ${FONT}`;
    ctx.fillStyle = over > 0 ? RED : over === 0 ? GOLD : GREEN;
    const t = over > 0 ? `+${over}` : over === 0 ? '+0' : `-${-over}`;
    ctx.fillText(t, x, mid);
    x -= ctx.measureText(t).width + 4 * s;
    ctx.font = `${small}px ${FONT}`;
    ctx.fillStyle = DIM;
    const parText = `/ ${h.par}`;
    ctx.fillText(parText, x, mid);
    x -= ctx.measureText(parText).width + 2 * s;
  } else {
    ctx.font = `${small}px ${FONT}`;
    ctx.fillStyle = DIM;
    const label = 'beats';
    ctx.fillText(label, x, mid);
    x -= ctx.measureText(label).width + 3 * s;
  }
  const pulse = now - h.stepAt < 90 ? 1 : 0;
  ctx.font = `${size + pulse * s}px ${FONT}`;
  ctx.fillStyle = over > 0 ? RED : INK;
  ctx.fillText(String(h.beats), x, mid);

  // Caption: room name, and how to open the exit.
  const cy = oy + bh * s + Math.round(CAPTION_H * s * 0.55);
  ctx.textAlign = 'left';
  ctx.font = `${small}px ${FONT}`;
  ctx.fillStyle = INK;
  ctx.fillText(h.name, ox, cy);
  ctx.textAlign = 'right';
  ctx.fillStyle = h.rewinding ? GOLD : DIM;
  ctx.fillText(h.rewinding ? 'Rewind' : h.objective === 'SLAY' ? 'Slay every foe to open the exit' : 'Find the exit', right, cy);
  ctx.textAlign = 'left';
}
