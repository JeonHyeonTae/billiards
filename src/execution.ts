/*
 * 샷 실행 모델: 실력에 따른 오차(조준각/힘/당점)와 미스큐 확률
 */
import type { Shot, StrokeType } from './physics.ts';

export interface ExecConfig {
  skill: number;       // 1 (초보) ~ 10 (프로)
  errMult: number;     // 실행 오차 배율
  miscueSens: number;  // 미스큐 민감도
  noError: boolean;    // 오차 없음 (완벽한 샷)
  chalkWear: number;   // 초크 닳는 속도 배율 (0 = 닳지 않음)
  autoChalk: boolean;  // 매 샷 전에 자동으로 초크칠
}

export interface Sigmas {
  angleDeg: number;  // 조준각 1σ (도)
  elevDeg: number;   // 큐 기울기 1σ (도)
  power: number;     // 힘 1σ (비율)
  tip: number;       // 당점 1σ (반지름 비율)
}

export interface ExecutedShot {
  shot: Shot;
  miscue: boolean;
  pMiscue: number;
  sigmas: Sigmas;
}

export const TIP_UNIT = 0.25;      // 1팁 = 공 반지름의 25% (표시용)
export const TIP_MAX = 0.85;       // 당점 입력 한계 (반지름 비율)
export const MISCUE_LIMIT = 0.9;   // 이 이상이면 거의 확실한 미스큐

// 기본은 오차 없음 (errMult 0): 같은 샷은 항상 같은 길로 간다. 연습에서 오차를 넣고 싶으면 배율을 올린다.
export const DEFAULTS: Readonly<ExecConfig> = { skill: 6, errMult: 0, miscueSens: 1.0, noError: false, chalkWear: 1.0, autoChalk: false };

/**
 * 스트로크별 실행 경향.
 *  - angle/power/tip: 오차 크기 배율
 *  - powerBias: 속도가 의도보다 한쪽으로 쏠리는 정도 (끊어치기 = 맞기 전 감속)
 *  - elevBiasDeg: 큐 뒤가 들려 생기는 의도치 않은 기울기 (끊어치기)
 * 쏠림은 실력이 낮을수록 크고, 오차 없음이면 0.
 */
export const STROKE_ERR: Record<StrokeType, { angle: number; power: number; tip: number; powerBias: number; elevBiasDeg: number }> = {
  punch: { angle: 1.1, power: 1.0, tip: 1.15, powerBias: -0.04, elevBiasDeg: 2 },
  normal: { angle: 1.0, power: 1.0, tip: 1.0, powerBias: 0, elevBiasDeg: 0 },
  long: { angle: 0.85, power: 1.1, tip: 0.9, powerBias: 0, elevBiasDeg: 0 },
};

const lerp = (a: number, b: number, t: number) => a + (b - a) * t;
const clamp = (x: number, a: number, b: number) => Math.max(a, Math.min(b, x));

function gauss(): number {
  let u = 0, v = 0;
  while (!u) u = Math.random();
  while (!v) v = Math.random();
  return Math.sqrt(-2 * Math.log(u)) * Math.cos(2 * Math.PI * v);
}
const g3 = () => clamp(gauss(), -3, 3);
const skillT = (cfg: ExecConfig) => clamp((cfg.skill - 1) / 9, 0, 1);

/** 1σ 오차: 실력이 낮을수록, 힘이 셀수록, 당점이 클수록 커진다 */
export function sigmas(shot: Shot, cfg: ExecConfig): Sigmas {
  const s = skillT(cfg);
  const r = Math.hypot(shot.a, shot.b);
  const m = cfg.noError ? 0 : cfg.errMult;
  const se = STROKE_ERR[shot.stroke ?? 'normal'];
  const el = Math.sin(shot.elev ?? 0);               // 큐를 세울수록 조준·당점이 어려워짐
  return {
    angleDeg: lerp(0.15, 0.01, Math.pow(s, 0.7)) * (0.6 + 0.8 * shot.power) * (1 + 0.6 * r) * (1 + 1.5 * el) * m * se.angle,
    elevDeg: lerp(1.2, 0.2, s) * m,
    power: lerp(0.035, 0.005, s) * m * se.power,
    tip: lerp(0.03, 0.004, s) * (1 + el) * m * se.tip,
  };
}

/** 실력별 미스큐 없이 칠 수 있는 당점 반경 */
export function safeRadius(cfg: ExecConfig): number {
  return lerp(0.42, 0.62, skillT(cfg));
}

/**
 * 큐 기울기·초크 상태까지 반영한 안전 반경.
 *  - 큐를 세우면 줄어든다 (70°에서 약 25% 감소)
 *  - 초크가 닳으면 줄어든다 (초크 0% 에서 60% 로)
 */
export function effectiveSafe(cfg: ExecConfig, elev = 0, chalk = 1): number {
  return safeRadius(cfg) * (1 - 0.27 * Math.sin(elev)) * (0.6 + 0.4 * clamp(chalk, 0, 1));
}

/** 미스큐 확률. chalk: 초크 상태 0(다 닳음) ~ 1(방금 칠함) */
export function miscueProb(a: number, b: number, power: number, cfg: ExecConfig, elev = 0, chalk = 1): number {
  if (cfg.noError || cfg.miscueSens <= 0) return 0;
  const r = Math.hypot(a, b), safe = effectiveSafe(cfg, elev, chalk);
  if (r <= safe) return 0;
  const x = Math.min(1, (r - safe) / (MISCUE_LIMIT - safe));
  const dry = 1 + (1 - clamp(chalk, 0, 1));          // 초크가 없으면 위험 구역 안에서도 확률 최대 2배
  return Math.min(0.98, Math.pow(x, 1.6) * (0.6 + 0.7 * power) * dry * cfg.miscueSens);
}

/** 한 샷에 닳는 초크 양: 당점이 클수록·세게 칠수록 많이, 미스큐가 나면 크게 */
export function chalkWear(shot: Shot, miscue: boolean, cfg: ExecConfig): number {
  const r = Math.hypot(shot.a, shot.b);
  return (0.05 + 0.2 * r + 0.05 * shot.power + (miscue ? 0.25 : 0)) * cfg.chalkWear;
}

/** 계획한 샷에 오차를 적용해 실제로 실행되는 샷을 만든다 */
export function sample(shot: Shot, cfg: ExecConfig, chalk = 1): ExecutedShot {
  const sg = sigmas(shot, cfg);
  const out: Shot = { ...shot };
  const se = STROKE_ERR[shot.stroke ?? 'normal'];
  const bias = cfg.noError ? 0 : cfg.errMult * lerp(1.5, 0.5, skillT(cfg));
  out.power = clamp(out.power * (1 + se.powerBias * bias), 0.01, 1);
  if (se.elevBiasDeg) out.elev = (out.elev ?? 0) + se.elevBiasDeg * bias * Math.PI / 180;
  out.angle += g3() * sg.angleDeg * Math.PI / 180;
  out.power = clamp(out.power * (1 + g3() * sg.power), 0.01, 1);
  out.a = shot.a + g3() * sg.tip;
  out.b = shot.b + g3() * sg.tip;
  if (out.elev) out.elev = Math.max(0, out.elev + g3() * sg.elevDeg * Math.PI / 180);
  const pMiscue = miscueProb(out.a, out.b, out.power, cfg, out.elev, chalk);
  const miscue = Math.random() < pMiscue;
  if (miscue) {
    // 큐가 공 옆면을 미끄러짐: 약하게, 당점 반대 방향으로 튀고 회전은 거의 없음
    const r = Math.hypot(out.a, out.b) || 1;
    out.power *= lerp(0.25, 0.6, Math.random());
    out.angle += (out.a / r) * (0.05 + Math.random() * 0.15);
    out.a *= 0.3; out.b *= 0.3;
  }
  return { shot: out, miscue, pMiscue, sigmas: sg };
}

// ---------- 표시용 ----------
function clockOf(a: number, b: number): string {
  let deg = Math.atan2(a, b) * 180 / Math.PI;
  if (deg < 0) deg += 360;
  const h = Math.round(deg / 30) % 12;
  return (h === 0 ? 12 : h) + '시';
}

function tipParts(a: number, b: number): string[] {
  const parts: string[] = [];
  const h = Math.abs(a) / TIP_UNIT, v = Math.abs(b) / TIP_UNIT;
  if (h >= 0.1) parts.push((a > 0 ? '우 ' : '좌 ') + h.toFixed(1) + '팁');
  if (v >= 0.1) parts.push((b > 0 ? '상단 ' : '하단 ') + v.toFixed(1) + '팁');
  return parts;
}

export function strokeType(a: number, b: number): string {
  const t: string[] = [];
  if (b > 0.2) t.push('밀어치기');
  else if (b < -0.1) t.push('끌어치기');
  else t.push('중단');
  if (Math.abs(a) >= 0.1) t.push(a > 0 ? '우회전' : '좌회전');
  return t.join(' + ');
}

export function tipLabel(a: number, b: number): string {
  if (Math.hypot(a, b) < 0.025) return '정중앙 (무회전)';
  return `${tipParts(a, b).join(' · ')} <span class="muted">(${clockOf(a, b)} 방향 · ${strokeType(a, b)})</span>`;
}

export function tipShort(a: number, b: number): string {
  const p = tipParts(a, b);
  return p.length ? p.join(' ') : '중앙';
}

export function eighths(f: number): string {
  return (Math.round(f * 80) / 10) + '/8';
}
