/*
 * 캔버스 렌더링: 테이블, 공, 가이드선, 큐, 당점 위젯, 두께 그림
 */
import { R, L, W } from './physics.ts';
import type { Ball, BallId, PathPoint } from './physics.ts';
import { TIP_UNIT } from './execution.ts';

const RAIL = 0.13;   // 레일(나무+쿠션) 표시 폭 (m)
const CUSH = 0.04;   // 쿠션 고무 표시 폭

interface BallColors { hi: string; mid: string; lo: string; line: string }

export const BALL: Record<BallId, BallColors> = {
  white: { hi: '#ffffff', mid: '#e4e1d6', lo: '#8d897d', line: '#f4f1e8' },
  yellow: { hi: '#fff1a8', mid: '#f2bd1d', lo: '#7d5a00', line: '#f6cd3f' },
  red: { hi: '#ff8f80', mid: '#d22a1e', lo: '#5e0b05', line: '#ff5a4a' },
  red2: { hi: '#ff9d86', mid: '#c8261c', lo: '#560a04', line: '#ff8a5c' },
};

function ctx2d(canvas: HTMLCanvasElement): CanvasRenderingContext2D {
  const g = canvas.getContext('2d');
  if (!g) throw new Error('Canvas 2D context를 만들 수 없습니다');
  return g;
}

export class View {
  readonly ctx: CanvasRenderingContext2D;
  scale = 1;
  w = 0;
  h = 0;

  constructor(private readonly canvas: HTMLCanvasElement) {
    this.ctx = ctx2d(canvas);
    this.resize();
  }

  resize(): void {
    const wrap = this.canvas.parentElement;
    const totalW = L + 2 * RAIL, totalH = W + 2 * RAIL;
    let scale = (wrap?.clientWidth ?? 800) / totalW;
    // 테이블 아래 샷 선택 줄이 화면에 보이도록 그만큼 높이를 남긴다 (main 이 data-reserve 로 알려줌)
    const reserve = Number(this.canvas.dataset.reserve) || 190;
    const maxH = Math.max(260, window.innerHeight - reserve);
    if (totalH * scale > maxH) scale = maxH / totalH;
    this.scale = scale;
    this.w = totalW * scale; this.h = totalH * scale;
    const dpr = window.devicePixelRatio || 1;
    this.canvas.style.width = this.w + 'px';
    this.canvas.style.height = this.h + 'px';
    this.canvas.width = Math.round(this.w * dpr);
    this.canvas.height = Math.round(this.h * dpr);
    this.ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
  }

  sx(x: number): number { return (RAIL + x) * this.scale; }
  sy(y: number): number { return (RAIL + W - y) * this.scale; }
  toTable(px: number, py: number): [number, number] {
    return [px / this.scale - RAIL, W - (py / this.scale - RAIL)];
  }
}

function roundRect(g: CanvasRenderingContext2D, x: number, y: number, w: number, h: number, r: number): void {
  g.beginPath();
  g.moveTo(x + r, y);
  g.arcTo(x + w, y, x + w, y + h, r);
  g.arcTo(x + w, y + h, x, y + h, r);
  g.arcTo(x, y + h, x, y, r);
  g.arcTo(x, y, x + w, y, r);
  g.closePath();
}

export function drawTable(v: View, grid: boolean): void {
  const g = v.ctx, s = v.scale;
  g.clearRect(0, 0, v.w, v.h);
  const fr = g.createLinearGradient(0, 0, 0, v.h);
  fr.addColorStop(0, '#7a4a25'); fr.addColorStop(0.5, '#5a3418'); fr.addColorStop(1, '#3e220e');
  g.fillStyle = fr;
  roundRect(g, 0, 0, v.w, v.h, 0.05 * s);
  g.fill();

  g.fillStyle = '#15467f';
  g.fillRect(v.sx(-CUSH), v.sy(W + CUSH), (L + 2 * CUSH) * s, (W + 2 * CUSH) * s);

  const cl = g.createRadialGradient(v.sx(L / 2), v.sy(W / 2), 0, v.sx(L / 2), v.sy(W / 2), L * s * 0.62);
  cl.addColorStop(0, '#3184d6'); cl.addColorStop(1, '#1a5aa3');
  g.fillStyle = cl;
  g.fillRect(v.sx(0), v.sy(W), L * s, W * s);
  g.strokeStyle = 'rgba(0,0,0,0.35)'; g.lineWidth = 1.5;
  g.strokeRect(v.sx(0), v.sy(W), L * s, W * s);

  if (grid) {
    g.save();
    g.strokeStyle = 'rgba(255,255,255,0.13)'; g.lineWidth = 1; g.setLineDash([4, 6]);
    for (let i = 1; i < 8; i++) { g.beginPath(); g.moveTo(v.sx(i * L / 8), v.sy(0)); g.lineTo(v.sx(i * L / 8), v.sy(W)); g.stroke(); }
    for (let j = 1; j < 4; j++) { g.beginPath(); g.moveTo(v.sx(0), v.sy(j * W / 4)); g.lineTo(v.sx(L), v.sy(j * W / 4)); g.stroke(); }
    g.restore();
  }

  // 다이아몬드 (포인트)
  const m = (RAIL + CUSH) / 2;
  const dz = Math.max(3, 0.011 * s);
  const diamond = (x: number, y: number) => {
    const px = v.sx(x), py = v.sy(y);
    g.beginPath(); g.moveTo(px, py - dz); g.lineTo(px + dz * 0.7, py); g.lineTo(px, py + dz); g.lineTo(px - dz * 0.7, py); g.closePath();
    g.fill();
  };
  g.fillStyle = '#f1ead7';
  for (let i = 1; i < 8; i++) { diamond(i * L / 8, -m); diamond(i * L / 8, W + m); }
  for (let j = 1; j < 4; j++) { diamond(-m, j * W / 4); diamond(L + m, j * W / 4); }

  // 스팟
  g.fillStyle = 'rgba(255,255,255,0.45)';
  for (const [x, y] of [[L / 4, W / 2], [L / 2, W / 2], [3 * L / 4, W / 2]]) {
    g.beginPath(); g.arc(v.sx(x), v.sy(y), 1.6, 0, Math.PI * 2); g.fill();
  }
}

export function drawBall(v: View, b: Ball, highlight: boolean): void {
  const g = v.ctx, x = v.sx(b.x), y = v.sy(b.y), r = R * v.scale;
  const c = BALL[b.id];
  g.fillStyle = 'rgba(0,0,0,0.33)';
  g.beginPath(); g.ellipse(x + r * 0.22, y + r * 0.3, r * 1.02, r * 0.92, 0, 0, Math.PI * 2); g.fill();
  const gr = g.createRadialGradient(x - r * 0.38, y - r * 0.42, r * 0.08, x, y, r);
  gr.addColorStop(0, c.hi); gr.addColorStop(0.55, c.mid); gr.addColorStop(1, c.lo);
  g.fillStyle = gr;
  g.beginPath(); g.arc(x, y, r, 0, Math.PI * 2); g.fill();
  if (highlight) {
    g.strokeStyle = 'rgba(255,255,255,0.9)'; g.lineWidth = 1.5; g.setLineDash([3, 3]);
    g.beginPath(); g.arc(x, y, r + 4, 0, Math.PI * 2); g.stroke();
    g.setLineDash([]);
  }
}

export interface StrokeOpts {
  alpha?: number;
  width?: number;
  dash?: number[];
  tmax?: number;
}

export function drawPath(v: View, pts: readonly PathPoint[] | null | undefined, color: string, opt: StrokeOpts = {}): void {
  if (!pts || pts.length < 2) return;
  const g = v.ctx;
  g.save();
  g.strokeStyle = color; g.globalAlpha = opt.alpha ?? 0.8;
  g.lineWidth = opt.width ?? 2; g.lineJoin = 'round';
  if (opt.dash) g.setLineDash(opt.dash);
  g.beginPath();
  g.moveTo(v.sx(pts[0][0]), v.sy(pts[0][1]));
  const tmax = opt.tmax ?? Infinity;
  for (let i = 1; i < pts.length; i++) {
    if (pts[i][2] > tmax) break;
    g.lineTo(v.sx(pts[i][0]), v.sy(pts[i][1]));
  }
  g.stroke();
  g.restore();
}

export function drawLine(v: View, x1: number, y1: number, x2: number, y2: number, color: string, opt: StrokeOpts = {}): void {
  const g = v.ctx;
  g.save();
  g.strokeStyle = color; g.globalAlpha = opt.alpha ?? 0.85;
  g.lineWidth = opt.width ?? 1.5;
  if (opt.dash) g.setLineDash(opt.dash);
  g.beginPath(); g.moveTo(v.sx(x1), v.sy(y1)); g.lineTo(v.sx(x2), v.sy(y2)); g.stroke();
  g.restore();
}

export function drawGhost(v: View, x: number, y: number, color = 'rgba(255,255,255,0.85)'): void {
  const g = v.ctx;
  g.save();
  g.strokeStyle = color; g.lineWidth = 1.2; g.setLineDash([3, 3]);
  g.beginPath(); g.arc(v.sx(x), v.sy(y), R * v.scale, 0, Math.PI * 2); g.stroke();
  g.restore();
}

export function drawMarker(v: View, x: number, y: number, label: string, color = 'rgba(20,20,20,0.85)'): void {
  const g = v.ctx, px = v.sx(x), py = v.sy(y);
  g.save();
  g.fillStyle = color;
  g.strokeStyle = '#fff'; g.lineWidth = 1;
  g.beginPath(); g.arc(px, py, 8, 0, Math.PI * 2); g.fill(); g.stroke();
  g.fillStyle = '#fff'; g.font = 'bold 10px system-ui, sans-serif';
  g.textAlign = 'center'; g.textBaseline = 'middle';
  g.fillText(label, px, py + 0.5);
  g.restore();
}

/** 큐대: 힘이 셀수록 더 뒤로 당겨진 모습 */
export function drawCue(v: View, b: Ball, angle: number, power: number): void {
  const g = v.ctx, s = v.scale;
  const dx = Math.cos(angle), dy = Math.sin(angle);
  const gap = R + 0.015 + 0.16 * power;
  const len = 1.25;
  const p1 = [v.sx(b.x - dx * gap), v.sy(b.y - dy * gap)];
  const p2 = [v.sx(b.x - dx * (gap + len)), v.sy(b.y - dy * (gap + len))];
  const nx = -(p2[1] - p1[1]), ny = p2[0] - p1[0];
  const nl = Math.hypot(nx, ny) || 1;
  const w1 = 0.0065 * s, w2 = 0.016 * s;
  g.save();
  const gr = g.createLinearGradient(p1[0], p1[1], p2[0], p2[1]);
  gr.addColorStop(0, '#e8f0ff'); gr.addColorStop(0.015, '#f3e3c3'); gr.addColorStop(0.6, '#c99a5b');
  gr.addColorStop(0.62, '#222'); gr.addColorStop(1, '#3a1d0c');
  g.fillStyle = gr;
  g.beginPath();
  g.moveTo(p1[0] + nx / nl * w1, p1[1] + ny / nl * w1);
  g.lineTo(p2[0] + nx / nl * w2, p2[1] + ny / nl * w2);
  g.lineTo(p2[0] - nx / nl * w2, p2[1] - ny / nl * w2);
  g.lineTo(p1[0] - nx / nl * w1, p1[1] - ny / nl * w1);
  g.closePath();
  g.shadowColor = 'rgba(0,0,0,0.4)'; g.shadowBlur = 6; g.shadowOffsetY = 3;
  g.fill();
  g.restore();
}

/** 당점 위젯 */
export function drawTip(canvas: HTMLCanvasElement, a: number, b: number, ballId: BallId, safe: number, limit: number, tipMax: number, chalk = 1): void {
  const g = ctx2d(canvas);
  const size = canvas.width;
  const cx = size / 2, cy = size / 2, r = size * 0.42;
  g.clearRect(0, 0, size, size);
  const c = BALL[ballId];
  const gr = g.createRadialGradient(cx - r * 0.3, cy - r * 0.35, r * 0.1, cx, cy, r);
  gr.addColorStop(0, c.hi); gr.addColorStop(0.7, c.mid); gr.addColorStop(1, c.lo);
  g.fillStyle = gr;
  g.beginPath(); g.arc(cx, cy, r, 0, Math.PI * 2); g.fill();

  // 미스큐 위험 구역
  g.save();
  g.beginPath(); g.arc(cx, cy, r * tipMax, 0, Math.PI * 2); g.arc(cx, cy, r * safe, 0, Math.PI * 2, true);
  g.fillStyle = 'rgba(220,40,40,0.22)'; g.fill();
  g.restore();

  g.strokeStyle = 'rgba(0,0,0,0.25)'; g.lineWidth = 1;
  g.beginPath(); g.moveTo(cx - r, cy); g.lineTo(cx + r, cy); g.moveTo(cx, cy - r); g.lineTo(cx, cy + r); g.stroke();
  for (let k = 1; k <= 3; k++) {
    g.beginPath(); g.arc(cx, cy, r * TIP_UNIT * k, 0, Math.PI * 2);
    g.strokeStyle = 'rgba(0,0,0,0.12)'; g.stroke();
  }
  g.setLineDash([4, 3]);
  g.strokeStyle = 'rgba(30,140,60,0.9)';
  g.beginPath(); g.arc(cx, cy, r * safe, 0, Math.PI * 2); g.stroke();
  g.strokeStyle = 'rgba(200,30,30,0.9)';
  g.beginPath(); g.arc(cx, cy, r * limit, 0, Math.PI * 2); g.stroke();
  g.setLineDash([]);

  // 큐 팁 (약 12mm ≈ 반지름의 0.2)
  const px = cx + a * r, py = cy - b * r;
  // 팁 색: 초크가 많으면 파랑, 닳을수록 가죽색
  const k = Math.max(0, Math.min(1, chalk));
  const mix = (x: number, y: number) => Math.round(x + (y - x) * k);
  g.fillStyle = `rgba(${mix(150, 40)},${mix(120, 110)},${mix(90, 220)},0.92)`;
  g.strokeStyle = '#fff'; g.lineWidth = 2;
  g.beginPath(); g.arc(px, py, r * 0.19, 0, Math.PI * 2); g.fill(); g.stroke();
  g.fillStyle = '#fff';
  g.beginPath(); g.arc(px, py, 2, 0, Math.PI * 2); g.fill();
}

/** 큐 기울기 옆모습: 테이블, 공, 기울어진 큐와 당점 높이 */
export function drawElevation(canvas: HTMLCanvasElement, elev: number, a: number, b: number, ballId: BallId): void {
  const g = ctx2d(canvas);
  const w = canvas.width, h = canvas.height;
  g.clearRect(0, 0, w, h);
  const r = h * 0.3, cx = w * 0.62, cy = h - 12 - r;
  // 테이블 면
  g.fillStyle = '#1d5fb8'; g.fillRect(0, cy + r, w, h - cy - r);
  // 공
  const c = BALL[ballId];
  const gr = g.createRadialGradient(cx - r * 0.3, cy - r * 0.35, r * 0.1, cx, cy, r);
  gr.addColorStop(0, c.hi); gr.addColorStop(0.7, c.mid); gr.addColorStop(1, c.lo);
  g.fillStyle = gr; g.beginPath(); g.arc(cx, cy, r, 0, Math.PI * 2); g.fill();
  // 큐: 방향 d = (cosθ, −sinθ) (화면 y 는 아래 +), 당점 높이 b 는 큐에 수직인 방향
  const ct = Math.cos(elev), st = Math.sin(elev);
  const k = Math.sqrt(Math.max(0, 1 - a * a - b * b));
  const px = cx + r * (b * st - k * ct), py = cy - r * (b * ct + k * st);
  const len = w * 1.2;
  g.lineCap = 'round';
  g.strokeStyle = '#c8a46a'; g.lineWidth = 6;
  g.beginPath(); g.moveTo(px - ct * (len + 6), py - st * (len + 6)); g.lineTo(px - ct * 10, py - st * 10); g.stroke();
  g.strokeStyle = '#3a7bd5'; g.lineWidth = 6;
  g.beginPath(); g.moveTo(px - ct * 10, py - st * 10); g.lineTo(px - ct * 2, py - st * 2); g.stroke();
  // 각도 호
  if (elev > 0.01) {
    g.strokeStyle = 'rgba(255,255,255,0.6)'; g.lineWidth = 1;
    g.beginPath(); g.arc(px, py, 28, Math.PI + elev, Math.PI, true); g.stroke();
    g.beginPath(); g.moveTo(px - 36, py); g.lineTo(px, py); g.setLineDash([3, 3]); g.stroke(); g.setLineDash([]);
  }
  g.fillStyle = '#fff'; g.font = '12px system-ui, sans-serif';
  g.fillText(`${Math.round(elev * 180 / Math.PI)}°`, 6, 16);
}

/** 두께 그림: 1적구(뒤)와 수구(앞) 겹침. f가 null이면 맞는 공 없음 */
export function drawThickness(canvas: HTMLCanvasElement, f: number | null, side: 'L' | 'R' = 'L', objId: BallId = 'red', cueId: BallId = 'white'): void {
  const g = ctx2d(canvas);
  const w = canvas.width, h = canvas.height;
  g.clearRect(0, 0, w, h);
  if (f === null) {
    g.fillStyle = '#8a94a6'; g.font = '13px system-ui, sans-serif'; g.textAlign = 'center';
    g.fillText('조준선에 맞는 공 없음', w / 2, h / 2 + 4);
    return;
  }
  const r = h * 0.3, cx = w / 2, cy = h * 0.4;
  const off = 2 * r * (1 - f) * (side === 'L' ? -1 : 1);
  const co = BALL[objId], cc = BALL[cueId];
  g.fillStyle = co.mid;
  g.beginPath(); g.arc(cx, cy, r, 0, Math.PI * 2); g.fill();
  // 겹친 부분 강조
  g.save();
  g.beginPath(); g.arc(cx, cy, r, 0, Math.PI * 2); g.clip();
  g.fillStyle = 'rgba(255,255,255,0.45)';
  g.beginPath(); g.arc(cx + off, cy, r, 0, Math.PI * 2); g.fill();
  g.restore();
  g.strokeStyle = cc.line; g.lineWidth = 2; g.setLineDash([4, 3]);
  g.beginPath(); g.arc(cx + off, cy, r, 0, Math.PI * 2); g.stroke();
  g.setLineDash([]);
  g.fillStyle = '#cfd6e3'; g.font = '11px system-ui, sans-serif'; g.textAlign = 'center';
  g.fillText('겹침 = 두께', cx, h - 3);
}
