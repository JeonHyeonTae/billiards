/*
 * 당구 물리 엔진 (캐롬 / 3쿠션)
 * 좌표계: x = 테이블 긴 쪽(오른쪽 +), y = 짧은 쪽(위 +), z = 테이블 위쪽. 단위 SI(m, s).
 * 공 상태: 위치(x,y), 속도(vx,vy), 각속도(wx,wy = 수평축 회전 = 밀어/끌어치기, wz = 수직축 회전 = 좌/우 회전)
 */

export type BallId = 'white' | 'yellow' | 'red' | 'red2';

export interface Ball {
  id: BallId;
  x: number; y: number;
  vx: number; vy: number;
  wx: number; wy: number; wz: number;
}

/** 스트로크 방식: 끊어치기 / 보통 / 길게 (긴 팔로우 스루) */
export type StrokeType = 'punch' | 'normal' | 'long';

/**
 * 큐 샷. angle(rad), power(0~1), a: 좌우 당점(+우, 반지름 비율), b: 상하 당점(+상단),
 * stroke: 스트로크 방식, elev: 큐 기울기(rad, 0 = 수평)
 * 당점 (a, b) 는 큐 방향에 수직인 면에서 잰 값이다 (큐를 세우면 '상단'도 같이 기울어진다).
 */
export interface Shot {
  angle: number;
  power: number;
  a: number;
  b: number;
  stroke?: StrokeType;
  elev?: number;
}

export const ELEV_MAX = 70 * Math.PI / 180;   // 큐 기울기 상한

export interface StrokeSpec {
  label: string;
  desc: string;
  hand: number;    // 맞는 순간 손이 큐에 주는 힘 (N, + 가속 / − 감속)
  follow: number;  // 팔로우 스루: 맞은 뒤 큐가 더 나가는 최대 거리 (m)
}

export const STROKES: Record<StrokeType, StrokeSpec> = {
  punch: {
    label: '끊어치기', hand: -25, follow: 0.02,
    desc: '맞는 순간 큐를 멈춤 (팔로우 2cm). 공이 붙어 있어도 투터치가 없음. 대신 미리 감속해 속도가 의도보다 조금 낮고, 큐 뒤가 들려 살짝 찍히는 경향',
  },
  normal: {
    label: '보통', hand: -5, follow: 0.08,
    desc: '팔로우 약 8cm. 적구가 아주 가까우면 투터치가 날 수 있음',
  },
  long: {
    label: '길게', hand: 8, follow: 0.18,
    desc: '끝까지 밀어 줌 (팔로우 약 18cm). 큐가 곧게 나가 방향·당점이 정확. 적구가 가까우면 큐가 수구를 다시 밀어 투터치(파울)',
  },
};

// 큐-공 충돌 (시간 적분으로 확인한 값: 접촉 약 1.2ms, 그동안 공은 2mm 남짓 이동)
export const CUE_MASS = 0.54;     // 큐 (kg)
export const BALL_MASS = 0.21;    // 캐롬 공 (kg)
export const TIP_E = 0.75;        // 팁-공 반발계수
export const CONTACT_T = 0.0012;  // 팁 접촉 시간 (s)

export interface PhysicsParams {
  muSlide: number;     // 미끄럼 마찰 (공-천)
  muRoll: number;      // 구름 마찰 (천 속도)
  muSpin: number;      // 수직축 회전 감쇠
  eBall: number;       // 공-공 반발계수 (아주 느리게 부딪힐 때)
  eBallDrop: number;   // 공끼리 1 m/s 빠르게 부딪힐 때마다 줄어드는 반발계수
  muBall: number;      // 공-공 마찰: 접점이 아주 느리게 미끄러질 때 (스로우가 가장 큼)
  muBallFast: number;  // 공-공 마찰: 접점이 빠르게 미끄러질 때 (세게 칠수록 이쪽에 가까워짐)
  muBallDecay: number; // 미끄러지는 속도 1 m/s 마다 마찰이 빠른 쪽으로 넘어가는 정도
  eCushion: number;    // 쿠션 반발계수 (아주 느리게 부딪힐 때)
  eCushionDrop: number; // 쿠션에 수직으로 1 m/s 빠를 때마다 줄어드는 반발계수 (세게 칠수록 쿠션이 더 먹음)
  muCushion: number;   // 쿠션 고무 마찰: 회전이 반사각을 바꾸는 정도
  cushionHeight: number; // 쿠션 접점 높이 (m, 테이블 면 기준)
  squirt: number;      // 좌/우 당점에 의한 수구 밀림(rad, 당점 1.0 기준)
  spinPunch: number;   // 끊어치기 회전 보정 배율 (게임용, 1 = 끔)
  spinLong: number;    // 길게 칠 때 회전 보정 배율 (게임용, 1 = 끔)
  minSpeed: number;    // 힘 0% 의 속도 (m/s)
  maxSpeed: number;    // 힘 100% 의 속도 (m/s)
  powerCurve: number;  // 힘 곡선: 0 = 직선, 클수록 약~중간 힘은 빠르게 · 센 힘은 완만하게
  swerve: number;      // 큐를 살짝 세웠을 때 휘는 정도 (1 = 이상적인 마세 이론, 많이 세울수록 1에 가까워짐)
}

export type CushionSide = 'L' | 'R' | 'B' | 'T';

export type PhysEvent =
  | { t: number; type: 'cushion'; ball: BallId; side: CushionSide; x: number; y: number }
  | { t: number; type: 'ball'; a: BallId; b: BallId; x: number; y: number }
  | { t: number; type: 'push'; ball: BallId; x: number; y: number };   // 큐가 수구에 다시 닿음 (투터치)

/**
 * 샷 직후 팔로우 스루 중인 큐. 큐 끝(팁)은 수평 직선 위를 움직이며,
 * 수구가 적구에 막혀 느려지면 따라잡아 다시 칠 수 있다.
 */
export interface CueState {
  ball: BallId;
  lx: number; ly: number;   // 큐 축이 지나는 기준점 (처음 수구 중심 + 좌우 당점 오프셋)
  z0: number; slope: number; // 처음 팁 높이(테이블 면 기준), 수평으로 1 나갈 때 내려가는 높이 (= tan 큐 기울기)
  dx: number; dy: number;   // 수평 진행 방향
  ex: number; ey: number;   // 오른쪽 방향
  s: number; s0: number;    // 팁 위치 (기준점에서 축 방향 거리), 시작 위치
  v: number; acc: number;   // 큐 속도 (수평), 손에 의한 가속도
  sMax: number;             // 팔로우 스루 한계 (수평 거리)
  active: boolean;
  pushed: boolean;
}

/** 경로 점: [x, y, t] */
export type PathPoint = [number, number, number];

export interface RunResult {
  events: PhysEvent[];
  paths: PathPoint[][] | null;
  time: number;
}

export interface RunOptions {
  maxTime?: number;
  record?: boolean;
  recordEvery?: number;
  cue?: CueState | null;   // applyShot 이 돌려준 큐 (팔로우 스루·투터치 계산)
}

export type TableId = 'large' | 'medium';

export interface TableSpec {
  label: string;
  L: number;             // 플레이 면 길이 (m)
  W: number;             // 폭
  R: number;             // 공 반지름
  cushionHeight: number; // 쿠션 접점 높이
}

export const TABLES: Record<TableId, TableSpec> = {
  // 국제식 대대: 2844 × 1422mm, 61.5mm 공 (UMB 규격)
  large: { label: '대대 (2.84 × 1.42m · 61.5mm 공)', L: 2.844, W: 1.422, R: 0.03075, cushionHeight: 0.037 },
  // 국내 중대: 4구/3구용. 65.5mm 공, 쿠션 높이는 공 지름 비율로 환산
  medium: { label: '중대 (2.54 × 1.27m · 65.5mm 공)', L: 2.54, W: 1.27, R: 0.03275, cushionHeight: 0.0415 },
};

/** 현재 테이블 치수. setTable() 로 바꾸며, import 한 쪽에서도 바로 반영된다(ES 모듈 live binding). */
export let R = TABLES.large.R;
export let L = TABLES.large.L;
export let W = TABLES.large.W;

export function setTable(t: TableSpec): void {
  R = t.R; L = t.L; W = t.W;
}
export const G = 9.81;
export const DT = 0.0005;   // 시뮬레이션 고정 스텝 (0.5ms)
const EPS = 1e-4;

export const DEFAULTS: Readonly<PhysicsParams> = {
  muSlide: 0.24,     // 보정: 50 시스템 (calibration/five-and-half.ts)
  muRoll: 0.007,     // 열선 캐롬 테이블은 빠르다 (0.0125 → 0.007: 같은 힘에서 20% 남짓 더 감)
  muSpin: 0.03,
  eBall: 0.96,       // 느리게 부딪힐 때. 1 m/s 마다 0.01 씩 줄어든다 (3 m/s 면 0.93)
  eBallDrop: 0.01,
  // 공-공 마찰은 접점이 미끄러지는 속도에 따라 줄어든다 (Alciatore 측정: μ = 0.01 + 0.108·e^(−1.088·v))
  muBall: 0.118,
  muBallFast: 0.01,
  muBallDecay: 1.088,
  eCushion: 0.97,    // 느리게 부딪힐 때. 수직 속도 1 m/s 마다 0.02 씩 줄어든다 (3 m/s 면 0.91)
  eCushionDrop: 0.02,
  muCushion: 0.13,
  cushionHeight: 0.037,
  squirt: 0.02,
  spinPunch: 1.0,
  spinLong: 1.0,
  minSpeed: 0.35,
  maxSpeed: 5.2,     // 힘 100% ≈ 일반인이 세게 치는 정도
  powerCurve: 0.54,  // 힘 50% = 3.43 m/s (예전과 같음), 80% = 4.65 m/s (예전 5.27)
  swerve: 0.5,       // 15° 에서 이론값의 약 52%, 30° 63%, 60° 88%
};

export function ball(id: BallId, x: number, y: number): Ball {
  return { id, x, y, vx: 0, vy: 0, wx: 0, wy: 0, wz: 0 };
}

export function cloneBalls(bs: readonly Ball[]): Ball[] {
  return bs.map((b) => ({ ...b }));
}

export function moving(b: Ball): boolean {
  const ux = b.vx - R * b.wy, uy = b.vy + R * b.wx;
  return Math.hypot(b.vx, b.vy) > EPS || Math.hypot(ux, uy) > EPS;
}

export function anyMoving(bs: readonly Ball[]): boolean {
  return bs.some(moving);
}

export function settle(bs: Ball[]): void {
  for (const b of bs) { b.vx = b.vy = b.wx = b.wy = b.wz = 0; }
}

/**
 * 힘(0~1) → 수구 초속. 사람의 힘은 끝으로 갈수록 잘 늘지 않으므로 위쪽을 완만하게 휜 곡선:
 * g(p) = p + c·p(1−p)  (c = powerCurve, 0 이면 직선)
 */
export function shotSpeed(power: number, p: PhysicsParams): number {
  const c = p.powerCurve;
  return p.minSpeed + (p.maxSpeed - p.minSpeed) * (power + c * power * (1 - power));
}

/** shotSpeed 의 역함수: 초속 → 힘(0~1) */
export function shotPower(speed: number, p: PhysicsParams): number {
  const g = Math.max(0, Math.min(1, (speed - p.minSpeed) / (p.maxSpeed - p.minSpeed)));
  const c = p.powerCurve;
  if (Math.abs(c) < 1e-6) return g;
  return ((1 + c) - Math.sqrt((1 + c) * (1 + c) - 4 * c * g)) / (2 * c);
}

/** 구름 상태: 구름 마찰로 감속하고 회전은 속도와 일치 */
function roll(b: Ball, p: PhysicsParams, h: number): void {
  const s = Math.hypot(b.vx, b.vy);
  if (s > 0) {
    const dec = p.muRoll * G * h;
    if (s <= dec) { b.vx = 0; b.vy = 0; }
    else { const k = (s - dec) / s; b.vx *= k; b.vy *= k; }
  }
  b.wx = -b.vy / R;
  b.wy = b.vx / R;
}

/** 한 스텝 적분: 미끄럼(슬립) 구간 → 구름 구간 전환 */
function integrate(b: Ball, p: PhysicsParams, dt: number): void {
  const ux = b.vx - R * b.wy, uy = b.vy + R * b.wx;   // 천과 닿는 점의 미끄럼 속도
  const us = Math.hypot(ux, uy);
  if (us > 1e-6) {
    const a = p.muSlide * G;
    const tRoll = us / (3.5 * a);                       // 미끄럼이 멈출 때까지 남은 시간
    const h = Math.min(dt, tRoll);
    const nx = ux / us, ny = uy / us;
    b.vx -= a * nx * h; b.vy -= a * ny * h;
    b.wx -= (2.5 * a * ny / R) * h;
    b.wy += (2.5 * a * nx / R) * h;
    if (h < dt) roll(b, p, dt - h);
  } else if (b.vx !== 0 || b.vy !== 0) {
    roll(b, p, dt);
  }
  if (b.wz !== 0) {
    const d = (2.5 * p.muSpin * G / R) * dt;
    b.wz = Math.abs(b.wz) <= d ? 0 : b.wz - Math.sign(b.wz) * d;
  }
  b.x += b.vx * dt;
  b.y += b.vy * dt;
}

/**
 * 쿠션 충돌 (Mathavan et al. 2010 방식의 충격량 적분 모델).
 * 쿠션 고무가 공 중심보다 높은 곳(cushionHeight)에 닿으므로
 *  - 쿠션 접점 마찰이 좌/우 회전뿐 아니라 상하 회전에도 작용하고
 *  - 쿠션이 공을 테이블 쪽으로 눌러, 충돌 중에도 천과의 마찰이 생긴다.
 * 압축 → 복원 두 단계를 법선 충격량 P 로 잘게 나눠 적분한다.
 * (nx,ny) = 테이블 안쪽을 향하는 쿠션 법선
 */
function cushion(b: Ball, nx: number, ny: number, p: PhysicsParams): boolean {
  const vn = b.vx * nx + b.vy * ny;
  if (vn >= 0) return false;
  const sinT = Math.max(0, Math.min(0.9, (p.cushionHeight - R) / R));
  const cosT = Math.sqrt(1 - sinT * sinT);
  // 공 중심 → 쿠션 접점 단위벡터 (쿠션 쪽, 위로 θ)
  const ex = -nx * cosT, ey = -ny * cosT, ez = sinT;
  const rx = R * ex, ry = R * ey, rz = R * ez;
  const kw = 2.5 / (R * R);                       // 각속도 변화 = r × J / I (단위 질량당)
  const e = Math.max(0.5, Math.min(0.99, p.eCushion - p.eCushionDrop * -vn));
  const e2 = e * e;
  let { vx, vy, wx, wy, wz } = b;
  const dP = -vn / 400;
  let W = 0, Wc = -1;
  for (let i = 0; i < 20000; i++) {
    // 쿠션 접점 속도 = v + ω × r
    const ux = vx + wy * rz - wz * ry;
    const uy = vy + wz * rx - wx * rz;
    const uz = wx * ry - wy * rx;
    const un = ux * ex + uy * ey + uz * ez;       // > 0 이면 쿠션을 누르는 중
    if (Wc < 0 && un <= 0) Wc = W;                // 압축 끝
    if (Wc >= 0 && W <= (1 - e2) * Wc) break;    // 복원 끝 (에너지 e² 만큼 돌려받음)
    W += dP * un;
    // 쿠션 접점 미끄럼과 마찰
    const sx = ux - un * ex, sy = uy - un * ey, sz = uz - un * ez;
    const ss = Math.hypot(sx, sy, sz);
    const fI = ss > 1e-9 ? Math.min(p.muCushion * dP, ss * 2 / 7) / ss : 0;
    const Jx = -dP * ex - fI * sx, Jy = -dP * ey - fI * sy, Jz = -dP * ez - fI * sz;
    // 쿠션이 공을 누르는 만큼 천이 받쳐주고, 그 수직력으로 천 마찰이 생긴다
    const N = Math.max(0, -Jz);
    const cx = vx - R * wy, cy = vy + R * wx;
    const cs = Math.hypot(cx, cy);
    const fC = cs > 1e-9 ? Math.min(p.muSlide * N, cs * 2 / 7) / cs : 0;
    const Cx = -fC * cx, Cy = -fC * cy;
    vx += Jx + Cx; vy += Jy + Cy;
    wx += kw * (ry * Jz - rz * Jy + R * Cy);
    wy += kw * (rz * Jx - rx * Jz - R * Cx);
    wz += kw * (rx * Jy - ry * Jx);
  }
  Object.assign(b, { vx, vy, wx, wy, wz });
  return true;
}

function walls(b: Ball, p: PhysicsParams, ev: PhysEvent[], t: number): void {
  if (b.x < R) { if (cushion(b, 1, 0, p)) ev.push({ t, type: 'cushion', ball: b.id, side: 'L', x: R, y: b.y }); b.x = R; }
  else if (b.x > L - R) { if (cushion(b, -1, 0, p)) ev.push({ t, type: 'cushion', ball: b.id, side: 'R', x: L - R, y: b.y }); b.x = L - R; }
  if (b.y < R) { if (cushion(b, 0, 1, p)) ev.push({ t, type: 'cushion', ball: b.id, side: 'B', x: b.x, y: R }); b.y = R; }
  else if (b.y > W - R) { if (cushion(b, 0, -1, p)) ev.push({ t, type: 'cushion', ball: b.id, side: 'T', x: b.x, y: W - R }); b.y = W - R; }
}

/**
 * 공-공 충돌 (같은 질량).
 *  - 반발: 세게 부딪힐수록 조금 줄어든다.
 *  - 마찰(스로우): 접점이 미끄러지는 방향의 반대로 작용. 미끄러짐에는 옆 방향(자르기·좌우 회전)뿐 아니라
 *    위아래 방향(밀어치기·끌어치기 회전)도 들어가므로, 굴러가는 공은 스로가 줄고 적구에 반대 회전이 조금 옮겨 간다.
 *    마찰계수는 미끄러지는 속도가 빠를수록 작다 → 느리게·회전 없이 맞힐수록 적구가 덜 꺾인다.
 */
function collide(a: Ball, b: Ball, p: PhysicsParams, ev: PhysEvent[], t: number): void {
  const dx = b.x - a.x, dy = b.y - a.y;
  const d2 = dx * dx + dy * dy, D = 2 * R;
  if (d2 >= D * D) return;
  const d = Math.sqrt(d2) || 1e-9;
  const nx = dx / d, ny = dy / d;
  const overlap = D - d;
  a.x -= nx * overlap / 2; a.y -= ny * overlap / 2;
  b.x += nx * overlap / 2; b.y += ny * overlap / 2;
  const vrel = (a.vx - b.vx) * nx + (a.vy - b.vy) * ny;
  if (vrel <= 0) return;
  const e = Math.max(0.8, Math.min(0.99, p.eBall - p.eBallDrop * vrel));
  const Jn = (1 + e) / 2 * vrel;
  // 충돌 전 접점 미끄러짐: 수평 접선(tx,ty) 성분 st, 수직 성분 sz
  const tx = -ny, ty = nx;
  const st = (a.vx - b.vx) * tx + (a.vy - b.vy) * ty + R * (a.wz + b.wz);
  const sz = R * ((a.wx + b.wx) * ny - (a.wy + b.wy) * nx);
  a.vx -= Jn * nx; a.vy -= Jn * ny;
  b.vx += Jn * nx; b.vy += Jn * ny;
  const slip = Math.hypot(st, sz);
  if (slip > 1e-9) {
    const mu = p.muBallFast + (p.muBall - p.muBallFast) * Math.exp(-p.muBallDecay * slip);
    const J = Math.min(mu * Jn, slip / 7);           // 미끄러짐을 멈추는 것 이상은 작용하지 않음
    const jt = -J * st / slip, jz = -J * sz / slip;  // 공 a 가 받는 마찰 (접선, 수직)
    a.vx += jt * tx; a.vy += jt * ty;
    b.vx -= jt * tx; b.vy -= jt * ty;
    // 회전 변화: Δω = (5 / 2R) · n × J  (두 공 모두 같은 양) — 수직 성분은 테이블이 받아 속도는 안 바뀐다
    const k = 2.5 / R;
    a.wz += k * jt; b.wz += k * jt;
    a.wx += k * jz * ny; a.wy -= k * jz * nx;
    b.wx += k * jz * ny; b.wy -= k * jz * nx;
  }
  ev.push({ t, type: 'ball', a: a.id, b: b.id, x: a.x + nx * R, y: a.y + ny * R });
}

export function step(balls: Ball[], p: PhysicsParams, dt: number, ev: PhysEvent[], t: number, cue?: CueState | null): void {
  for (const b of balls) integrate(b, p, dt);
  for (const b of balls) walls(b, p, ev, t);
  for (let i = 0; i < balls.length; i++)
    for (let j = i + 1; j < balls.length; j++) collide(balls[i], balls[j], p, ev, t);
  if (cue) cueStep(cue, balls, dt, ev, t);
}

/** 스트로크별 회전 보정 배율 (게임용 보정, 기본 1 = 끔: 실제 물리에선 당점·속도·큐 각도만 회전을 정한다) */
export function strokeSpin(stroke: StrokeType | undefined, p: PhysicsParams): number {
  return stroke === 'punch' ? p.spinPunch : stroke === 'long' ? p.spinLong : 1;
}

/**
 * 큐로 공을 친다.
 * 큐 방향 d 로 충격량 J = V·d (단위 질량당)가 당점 r 에 가해진다.
 *  - 속도: 수평 성분 V·cosθ 만 남는다 (아래 방향 성분은 테이블이 받아냄, 점프는 무시)
 *  - 회전: ω = 5/(2R²) · (r × J)
 * 큐가 수평(θ=0)이면 상하 당점 → 밀어/끌어치기, 좌우 당점 → 수직축 회전.
 * 큐를 세우면 좌우 당점이 수평축 회전을 만들어 공이 휘어 나간다 (마세 / 찍어치기).
 */
export function applyShot(b: Ball, shot: Shot, p: PhysicsParams): CueState {
  const sk = STROKES[shot.stroke ?? 'normal'];
  const V0 = shotSpeed(shot.power, p);
  // 접촉 1.2ms 동안 손의 힘이 더하는 충격량은 큐+공에 나뉜다 → 공 속도 ±1~2%
  const V = Math.max(0.01, V0 + sk.hand * CONTACT_T / (CUE_MASS + BALL_MASS));
  const th = Math.max(0, Math.min(ELEV_MAX, shot.elev ?? 0));
  const ct = Math.cos(th), st = Math.sin(th);
  const cp = Math.cos(shot.angle), sp = Math.sin(shot.angle);
  // 큐 방향 d, 공에서 본 오른쪽 e1, 큐에 수직인 '위' e2
  const d = [ct * cp, ct * sp, -st];
  const e1 = [sp, -cp, 0];
  const e2 = [st * cp, st * sp, ct];
  const a = shot.a, h = shot.b;
  const c = Math.sqrt(Math.max(0, 1 - a * a - h * h));
  const r = [0, 1, 2].map((i) => R * (a * e1[i] + h * e2[i] - c * d[i]));
  const J = d.map((x) => V * x);
  const m = strokeSpin(shot.stroke, p) * 2.5 / (R * R);   // 스트로크 배율 × 5/(2R²)
  b.wx = m * (r[1] * J[2] - r[2] * J[1]);
  b.wy = m * (r[2] * J[0] - r[0] * J[2]);
  b.wz = m * (r[0] * J[1] - r[1] * J[0]);
  // 좌우 당점 × 내려찍는 성분 → 진행 방향 축 회전(휘는 회전). 큐를 살짝 세울 때는 이상적인 이론보다 덜 휜다
  // (팁 마찰 한계로 충격이 공 중심 쪽으로 기울고, 천이 눌리며 일부를 먹음). 많이 세울수록 이론값에 가까워진다.
  const keep = p.swerve + (1 - p.swerve) * st * st;
  const sw = m * a * R * V * st * (1 - keep);
  b.wx -= sw * cp; b.wy -= sw * sp;
  const ang = shot.angle + p.squirt * shot.a;          // 우측 당점 → 수구가 왼쪽으로 약간 밀림
  b.vx = V * ct * Math.cos(ang); b.vy = V * ct * Math.sin(ang);

  // 충돌 뒤 큐 속도: 충돌 전 큐 속도 u = V0·(M+m)/((1+e)M), 충돌 후 u·(M − e·m)/(M+m)
  const M = CUE_MASS, mb = BALL_MASS;
  const u = V0 * (M + mb) / ((1 + TIP_E) * M);
  const vCue = (u * (M - TIP_E * mb) / (M + mb) + sk.hand * CONTACT_T / (M + mb)) * ct;
  const off = Math.max(-0.95, Math.min(0.95, shot.a)) * R;
  // 팁이 공에 닿은 점: 축 방향 위치 R(h·sinθ − c·cosθ), 높이 R(1 + h·cosθ + c·sinθ)
  const s0 = R * (h * st - c * ct) - 1e-5;
  const z0 = R * (1 + h * ct + c * st);
  return {
    ball: b.id,
    lx: b.x + off * sp, ly: b.y - off * cp, z0, slope: st / Math.max(1e-6, ct),
    dx: cp, dy: sp, ex: sp, ey: -cp,
    s: s0, s0, v: vCue, acc: sk.hand / M, sMax: sk.follow * ct,
    active: sk.follow > 0, pushed: false,
  };
}

/**
 * 팔로우 스루 중인 큐를 움직이고, 수구를 따라잡으면 다시 친다 (투터치).
 * 큐를 세웠으면 팁이 앞으로 나가며 내려가다가 천에 닿으면 멈춘다 → 세워 칠수록 투터치가 줄어든다.
 */
function cueStep(cue: CueState, balls: Ball[], dt: number, ev: PhysEvent[], t: number): void {
  if (!cue.active) return;
  cue.v += cue.acc * dt;
  if (cue.v <= 0) { cue.v = 0; cue.active = false; return; }
  cue.s += cue.v * dt;
  const z = cue.z0 - (cue.s - cue.s0) * cue.slope;   // 팁 높이
  if (cue.s - cue.s0 >= cue.sMax || z <= 0.002 || t > 1) { cue.active = false; return; }
  const b = balls.find((o) => o.id === cue.ball);
  if (!b) return;
  const dz = z - R;                               // 공 중심 기준 팁 높이
  if (Math.abs(dz) >= R) return;
  const rs = Math.sqrt(R * R - dz * dz);          // 그 높이에서 공 단면 반지름
  const wx = b.x - cue.lx, wy = b.y - cue.ly;
  const along = wx * cue.dx + wy * cue.dy;
  const lat = wx * cue.ex + wy * cue.ey;          // 큐 축에서 수구 중심까지 옆 거리
  if (Math.abs(lat) >= rs) return;
  const back = Math.sqrt(rs * rs - lat * lat);
  if (cue.s < along - back) return;               // 아직 닿지 않음
  const vb = b.vx * cue.dx + b.vy * cue.dy;
  const rel = cue.v - vb;
  if (rel <= 0) return;
  const M = CUE_MASS, mb = BALL_MASS;
  const dvb = (1 + TIP_E) * M / (M + mb) * rel;    // 공의 속도 변화
  cue.v -= (1 + TIP_E) * mb / (M + mb) * rel;
  const jx = dvb * cue.dx, jy = dvb * cue.dy;
  b.vx += jx; b.vy += jy;
  // 접점 r = −lat·e + h·R·z − (나머지)·d 에 수평 충격량 → 회전
  const hz = Math.max(-0.9 * R, Math.min(0.9 * R, dz));
  const c = Math.sqrt(Math.max(0, R * R - lat * lat - hz * hz));
  const rx = -lat * cue.ex - c * cue.dx, ry = -lat * cue.ey - c * cue.dy, rz = hz;
  const k = 2.5 / (R * R);
  b.wx += k * (-rz * jy);
  b.wy += k * (rz * jx);
  b.wz += k * (rx * jy - ry * jx);
  if (!cue.pushed) {
    cue.pushed = true;
    ev.push({ t, type: 'push', ball: b.id, x: b.x - cue.dx * R, y: b.y - cue.dy * R });
  }
}

/** 큐 끝 위치 (화면 표시용) */
export function cueTip(cue: CueState): [number, number] {
  return [cue.lx + cue.dx * cue.s, cue.ly + cue.dy * cue.s];
}

/** 모든 공이 멈출 때까지 시뮬레이션 */
export function run(balls: Ball[], p: PhysicsParams, opts: RunOptions = {}): RunResult {
  const maxT = opts.maxTime ?? 25;
  const every = opts.recordEvery ?? 10;
  const rec: PathPoint[][] | null = opts.record ? balls.map((b) => [[b.x, b.y, 0]]) : null;
  const ev: PhysEvent[] = [];
  let t = 0, n = 0;
  while (t < maxT) {
    step(balls, p, DT, ev, t, opts.cue);
    t += DT; n++;
    if (rec && n % every === 0) {
      for (let i = 0; i < balls.length; i++) {
        const path = rec[i], last = path[path.length - 1], b = balls[i];
        if (Math.abs(b.x - last[0]) + Math.abs(b.y - last[1]) > 0.0008) path.push([b.x, b.y, t]);
      }
    }
    if (n % 20 === 0 && !anyMoving(balls)) break;
  }
  settle(balls);
  if (rec) balls.forEach((b, i) => rec[i].push([b.x, b.y, t]));
  return { events: ev, paths: rec, time: t };
}
