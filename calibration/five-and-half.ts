/*
 * 파이브앤하프(50 시스템) 보정 스크립트
 *
 *   node calibration/five-and-half.ts            현재 DEFAULTS 로 비교표 출력
 *   node calibration/five-and-half.ts --tune     파라미터 탐색 후 전/후 비교
 *   node calibration/five-and-half.ts '{"muCushion":0.25}'   일부 파라미터를 바꿔 비교
 *
 * 시스템 (Tonny Carlsen "50 System" 도표, Dr. Dave Corner-5 도표 기준):
 *   3쿠션값 = 출발값 − 1쿠션값
 *   - 출발값: 위쪽 장쿠션 다이아몬드. 왼쪽 위 코너 = 50, 오른쪽으로 한 포인트마다 −5 (45, 40 … 15)
 *   - 1쿠션값: 아래쪽 장쿠션. 오른쪽 아래 코너 = 0, 왼쪽으로 한 포인트마다 +10 (50 이후는 반 포인트마다 +10)
 *   - 3쿠션값: 위쪽 장쿠션. 오른쪽 위 코너 = 0, 왼쪽으로 한 포인트마다 +10 (도착 지점 바로 위 다이아몬드로 읽음)
 *   - 조준선: 출발 다이아몬드(프레임)에서 1쿠션 다이아몬드(프레임)를 잇는 직선 위에 수구가 있다.
 *   - 당점: 진행 방향 회전(러닝) 3팁, 9시 30분 (도착값 20 이하이거나 출발값 30 이하면 10시 30분)
 *   - 속도: 보통 3쿠션 속도
 *
 * 가정 (출처에 수치가 없어서 정한 값):
 *   - 다이아몬드는 쿠션 끝에서 8.5cm 바깥 (화면 render.ts 와 같은 값)
 *   - 3팁 = 반지름의 75% (TIP_UNIT 0.25)
 *   - 보통 속도 = 수구 초속 2.6 m/s (4~5 쿠션 정도 가는 힘)
 *   - 스쿼트는 조준에서 보정한다 (실제로 공이 조준선 위로 나가게)
 */
import * as P from '../src/physics.ts';

// 가정값은 환경 변수로 바꿔 볼 수 있다 (예: SIGHT=0.06 TIP3=0.6 node calibration/five-and-half.ts)
const SIGHT = Number(process.env.SIGHT ?? 0.085);  // 다이아몬드(조준점)의 쿠션 끝에서의 거리 (m)
const TIP3 = Number(process.env.TIP3 ?? 0.75);     // 3팁 = 반지름 비율
const SPEED = Number(process.env.SPEED ?? 2.6);    // 보통 3쿠션 속도 (m/s)

type Params = P.PhysicsParams;

interface Case { D: number; F: number }
interface Result { D: number; F: number; T: number; sim: number | null; err: number | null; rails: string }

const L = P.L, W = P.W, R = P.R;

/** 출발값 → 위쪽 장쿠션(또는 코너) 다이아몬드 좌표 */
function originPoint(D: number): [number, number] {
  const k = (50 - D) / 5;                       // 왼쪽 위 코너에서 몇 포인트
  return [k * L / 8, W + SIGHT];
}
/** 1쿠션값 → 아래쪽 장쿠션 다이아몬드 좌표 (50 이후 반 포인트마다 +10) */
function firstPoint(F: number): [number, number] {
  const diamonds = F <= 50 ? F / 10 : 5 + (F - 50) / 20;
  return [L - diamonds * L / 8, -SIGHT];
}
/** 위쪽 장쿠션 x 좌표 → 3쿠션값 (40 이후 반 포인트마다 +10) */
function thirdValue(x: number): number {
  const diamonds = (L - x) / (L / 8);
  return diamonds <= 4 ? diamonds * 10 : 40 + (diamonds - 4) * 20;
}

/** 시스템 당점 (러닝 잉글리시: 이 경로는 반시계 방향이라 왼쪽 회전) */
function systemTip(D: number, T: number): { a: number; b: number } {
  const clock = T <= 20 || D <= 30 ? 10.5 : 9.5;  // 시
  const ang = (clock / 12) * 2 * Math.PI;          // 12시 = 0, 시계 방향
  return { a: TIP3 * Math.sin(ang), b: TIP3 * Math.cos(ang) };
}

export function playCase(c: Case, p: Params, speed = SPEED): Result {
  const T = c.D - c.F;
  const [ox, oy] = originPoint(c.D);
  const [fx, fy] = firstPoint(c.F);
  const dx = fx - ox, dy = fy - oy, len = Math.hypot(dx, dy);
  const ux = dx / len, uy = dy / len;
  // 조준선이 플레이 영역(공 중심 기준)에 들어오는 지점에서 25cm 더 들어간 곳에 수구
  let s = 0;
  while (s < len) {
    const x = ox + ux * s, y = oy + uy * s;
    if (x > R + 0.01 && x < L - R - 0.01 && y > R + 0.01 && y < W - R - 0.01) break;
    s += 0.002;
  }
  s += 0.25;
  const cue = P.ball('white', ox + ux * s, oy + uy * s);
  const tip = systemTip(c.D, T);
  const power = P.shotPower(speed, p);
  const angle = Math.atan2(uy, ux) - p.squirt * tip.a;   // 스쿼트만큼 반대로 조준
  const cs = P.applyShot(cue, { angle, power, a: tip.a, b: tip.b }, p);
  const ev: P.PhysEvent[] = [];
  let t = 0;
  const rails: string[] = [];
  let sim: number | null = null;
  while (t < 20 && rails.length < 4) {
    P.step([cue], p, P.DT, ev, t, cs);
    t += P.DT;
    const last = ev[ev.length - 1];
    if (last && last.type === 'cushion' && last.t === t - P.DT) {
      rails.push(last.side);
      if (rails.length === 3) sim = last.side === 'T' ? thirdValue(last.x) : null;
    }
    if (!P.moving(cue)) break;
  }
  const ok = rails.slice(0, 3).join('') === 'BRT';
  return { D: c.D, F: c.F, T, sim: ok ? sim : null, err: ok && sim !== null ? (sim - T) / 10 : null, rails: rails.join('') };
}

export const CASES: Case[] = [
  { D: 50, F: 10 }, { D: 50, F: 20 }, { D: 50, F: 30 }, { D: 50, F: 40 },
  { D: 45, F: 15 }, { D: 45, F: 25 }, { D: 45, F: 35 },
  { D: 40, F: 10 }, { D: 40, F: 20 }, { D: 40, F: 30 },
  { D: 35, F: 15 }, { D: 35, F: 25 },
  { D: 30, F: 10 }, { D: 30, F: 20 },
];

export function score(p: Params, speed = SPEED): { mae: number; bias: number; fails: number; rows: Result[] } {
  const rows = CASES.map((c) => playCase(c, p, speed));
  const errs = rows.filter((r) => r.err !== null).map((r) => r.err as number);
  const fails = rows.length - errs.length;
  const mae = errs.reduce((s, e) => s + Math.abs(e), 0) / Math.max(1, errs.length) + fails * 1.0;
  const bias = errs.reduce((s, e) => s + e, 0) / Math.max(1, errs.length);
  return { mae, bias, fails, rows };
}

function table(p: Params, title: string): number {
  const { mae, bias, fails, rows } = score(p);
  console.log(`\n== ${title} ==`);
  console.log('출발 − 1쿠션 = 시스템 3쿠션 | 시뮬 3쿠션 | 오차(포인트) | 쿠션 순서');
  for (const r of rows) {
    const sim = r.sim === null ? '  —  ' : r.sim.toFixed(1).padStart(5);
    const err = r.err === null ? '  경로 다름' : `${r.err >= 0 ? '+' : ''}${r.err.toFixed(2)}`;
    console.log(`  ${String(r.D).padStart(2)} − ${String(r.F).padStart(2)} = ${String(r.T).padStart(2)}      | ${sim}     | ${err.padStart(6)}       | ${r.rails}`);
  }
  console.log(`평균 절대 오차 ${(mae).toFixed(2)} 포인트 · 평균 쏠림 ${bias >= 0 ? '+' : ''}${bias.toFixed(2)} (+ = 길게) · 경로 다름 ${fails}개`);
  for (const v of [2.0, 3.4]) {
    const s = score(p, v);
    console.log(`  (속도 ${v} m/s: 평균 절대 오차 ${s.mae.toFixed(2)}, 쏠림 ${s.bias >= 0 ? '+' : ''}${s.bias.toFixed(2)})`);
  }
  return mae;
}

// ---------- 기존 기준(물리 감각) 확인 ----------
/** 반두께 구름 샷 분리각 (30도 법칙), 45° 쿠션 반사각 (무회전/러닝/역회전, 느리게/세게) */
export function sanity(p: Params): string {
  // 30도 법칙: 굴러가는 수구로 반두께
  const cue = P.ball('white', 0.5, 0.5), obj = P.ball('red', 1.5, 0.5 + R);
  cue.vx = 1.5; cue.wy = 1.5 / R;
  const ev: P.PhysEvent[] = [];
  let t = 0, hit: [number, number] | null = null, bs = [cue, obj];
  while (t < 10) {
    P.step(bs, p, P.DT, ev, t); t += P.DT;
    if (!hit && ev.some((e) => e.type === 'ball')) { hit = [cue.x, cue.y]; bs = [cue]; }
    if (hit && Math.hypot(cue.x - hit[0], cue.y - hit[1]) > 0.6) break;
    if (!P.moving(cue) || ev.some((e) => e.type === 'cushion')) break;
  }
  const sep = hit ? Math.abs(Math.atan2(cue.y - hit[1], cue.x - hit[0])) * 180 / Math.PI : NaN;
  // 45° 로 아래 쿠션에 굴러 들어갈 때 반사각 (쿠션 수직선 기준, 클수록 길게)
  const rebound = (V: number, english: number) => {
    const b = P.ball('white', 1.0, 0.5);
    const th = Math.PI / 4;
    b.vx = V * Math.sin(th); b.vy = -V * Math.cos(th);
    b.wx = -b.vy / R; b.wy = b.vx / R; b.wz = english * 2.5 * V * 0.5 / R;
    const e2: P.PhysEvent[] = [];
    let tt = 0, h: [number, number] | null = null;
    while (tt < 10) {
      P.step([b], p, P.DT, e2, tt); tt += P.DT;
      if (!h && e2.length) h = [b.x, b.y];
      if (h && (Math.hypot(b.x - h[0], b.y - h[1]) > 0.6 || !P.moving(b))) break;
    }
    return h ? Math.atan2(b.x - h[0], b.y - h[1]) * 180 / Math.PI : NaN;
  };
  const f = (x: number) => x.toFixed(1) + '°';
  return `30도 법칙 분리각 ${f(sep)} | 45° 반사: 무회전 ${f(rebound(2.5, 0))}, 러닝 ${f(rebound(2.5, -1))}, 역회전 ${f(rebound(2.5, 1))}, 느리게 ${f(rebound(1.0, 0))}, 세게 ${f(rebound(5.0, 0))}`;
}

// ---------- 파라미터 탐색 ----------
// 탐색 범위는 실제로 있을 법한 값으로 제한한다 (범위 밖 값으로 다른 오차를 덮지 않도록)
const SEARCH: [keyof Params, number, number][] = [
  ['muCushion', 0.1, 0.3],         // 쿠션 고무 마찰
  ['eCushion', 0.7, 0.95],         // 쿠션 반발
  ['cushionHeight', 0.036, 0.038], // UMB 규격 37 ± 1mm
  ['muSlide', 0.14, 0.25],         // 천 미끄럼 마찰
  ['muRoll', 0.006, 0.015],        // 천 구름 저항 (캐롬 열선 테이블은 빠름)
  ['muSpin', 0.03, 0.06],          // 수직축 회전 감쇠
];

function tune(base: Params): Params {
  let best = { ...base };
  let bestScore = score(best).mae;
  for (let round = 0; round < 3; round++) {
    for (const [k, lo, hi] of SEARCH) {
      const steps = 9;
      for (let i = 0; i <= steps; i++) {
        const v = lo + (hi - lo) * i / steps;
        const cand = { ...best, [k]: v };
        const sc = score(cand).mae;
        if (sc < bestScore - 1e-4) { bestScore = sc; best = cand; }
      }
      // 찾은 값 주변을 더 잘게
      const cur = best[k] as number, span = (hi - lo) / 9;
      for (let i = -4; i <= 4; i++) {
        const v = Math.min(hi, Math.max(lo, cur + span * i / 4));
        const cand = { ...best, [k]: v };
        const sc = score(cand).mae;
        if (sc < bestScore - 1e-4) { bestScore = sc; best = cand; }
      }
    }
    console.log(`탐색 ${round + 1}회차: 평균 절대 오차 ${bestScore.toFixed(3)} · ` +
      SEARCH.map(([k]) => `${k}=${(best[k] as number).toFixed(4)}`).join(' '));
  }
  return best;
}

// ---------- 실행 ----------
const isMain = import.meta.url === `file:///${process.argv[1].replace(/\\/g, '/')}` || process.argv[1].endsWith('five-and-half.ts');
if (isMain) {
  const arg = process.argv[2];
  const base: Params = { ...P.DEFAULTS, ...(arg && arg.startsWith('{') ? JSON.parse(arg) : {}) };
  table(base, '현재 파라미터');
  console.log(sanity(base));
  if (arg === '--tune') {
    const best = tune(base);
    table(best, '보정 후');
    console.log(sanity(best));
    console.log('\n바뀐 값:');
    for (const [k] of SEARCH) {
      const a = base[k] as number, b = best[k] as number;
      if (Math.abs(a - b) > 1e-9) console.log(`  ${k}: ${a} → ${+b.toFixed(4)}`);
    }
  }
}
