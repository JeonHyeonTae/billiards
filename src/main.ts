/*
 * 게임 상태, 입력 처리, 루프, 게임 진행(3쿠션/3구/4구), 몬테카를로 성공률
 */
import './style.css';
import * as Phys from './physics.ts';
import * as Exec from './execution.ts';
import * as Render from './render.ts';
import * as Rules from './rules.ts';
import * as Match from './match.ts';
import { LanClient } from './net.ts';
import { R, L, W, DT } from './physics.ts';
import type { Ball, BallId, Shot, PhysEvent, PathPoint, PhysicsParams, TableId, StrokeType } from './physics.ts';
import type { Evaluation, GameType, ResultKind } from './rules.ts';
import type { ExecConfig } from './execution.ts';
import type { MatchPlayer, MatchState, ShotOutcome, Rps } from './match.ts';
import type { SeatInfo, ServerMsg } from './protocol.ts';

type Mode = 'game' | 'online' | 'practice' | 'challenge';
type Guide = 'none' | 'line' | 'cue1' | 'full';
type Side = 'L' | 'R';

type Player = MatchPlayer;

interface RayInfo {
  hit: boolean;
  ball?: Ball;
  gx: number; gy: number;      // 고스트볼(접촉 순간 수구 중심) 또는 쿠션 지점
  dist?: number; proj?: number;
  f?: number;                  // 두께 0~1
  side?: Side;                 // 수구가 맞히는 1적구의 면
}
type RayHit = Required<RayInfo>;

interface LastShot {
  no: number;
  pre: Ball[];
  planned: Shot;
  executed: Shot;
  miscue: boolean;
  chalkBefore: number;
  cue: BallId;
  player: number;
  mode: Mode;
  ray: RayInfo;
  result?: Evaluation;
}

interface Preview { ids: BallId[]; paths: PathPoint[][]; events: PhysEvent[]; result: Evaluation }

interface MonteCarlo {
  n: number; N: number; done: boolean;
  t: Record<ResultKind | 'miscue', number>;
  samples: { ok: boolean; pts: PathPoint[] }[];
}

const $ = <T extends HTMLElement = HTMLElement>(id: string): T => {
  const e = document.getElementById(id);
  if (!e) throw new Error(`#${id} 요소가 없습니다`);
  return e as T;
};
const NAMES = Rules.NAMES;
const DOT = (id: BallId) => `<span class="dot ${id}"></span>`;
const deg = (r: number) => r * 180 / Math.PI;
const clamp = (x: number, a: number, b: number) => Math.max(a, Math.min(b, x));
const isHit = (ri: RayInfo): ri is RayHit => ri.hit;

const params: PhysicsParams = { ...Phys.DEFAULTS };
const cfg: ExecConfig = { ...Exec.DEFAULTS };
const canvas = $<HTMLCanvasElement>('table');
const view = new Render.View(canvas);

const initialBalls = (game: GameType): Ball[] => Match.initialBalls(game);

const S = {
  mode: 'game' as Mode,
  game: '3c' as GameType,
  table: 'large' as TableId,
  balls: initialBalls('3c'),
  players: [
    { name: '플레이어 1', ball: 'white', score: 0, run: 0, high: 0, chalk: 1, target: 20, ready: false, picked: false, fin: 0 },
    { name: '플레이어 2', ball: 'yellow', score: 0, run: 0, high: 0, chalk: 1, target: 20, ready: false, picked: false, fin: 0 },
  ] as Player[],
  turn: 0, inning: 1, target: 20, gameOver: false,
  first: -1,                              // 가위바위보로 정한 선
  finish: 1,                              // 4구 마무리 쓰리쿠션 개수 (0 = 없음)
  rpsLast: null as [Rps, Rps] | null,
  phase: 'ready' as Match.Phase,       // 대결: 시작 전 다마수 선택 → 경기
  practiceCue: 'white' as BallId,
  practiceChalk: 1,
  shot: { angle: 0, power: 0.35, a: 0, b: 0, stroke: 'normal', elev: 0 } as Shot,
  aimLocked: false,
  guide: 'none' as Guide, slow: 1, showGrid: false, showTrails: true,
  running: false, replaying: false, acc: 0, simTime: 0,
  cueState: null as Phys.CueState | null,
  events: [] as PhysEvent[],
  trails: null as { id: BallId; pts: PathPoint[] }[] | null,
  lastShot: null as LastShot | null,
  replayRestore: null as Ball[] | null,
  preview: null as Preview | null, dirty: true,
  thickTarget: 'red' as BallId, thickSide: 'L' as Side,
  drag: null as { id: BallId; dx: number; dy: number } | null,
  mouseDown: null as { x: number; y: number; moved: boolean } | null,
  mc: null as MonteCarlo | null, mcRunning: false, mcToken: 0,
  shotNo: 0,
  explain: localStorage.getItem('billiards.explain') === '1',   // 설명 문구 보기
};

/** 로컬 2인 가위바위보: 둘 다 낼 때까지 여기에만 둔다 */
let localPicks: [Rps | null, Rps | null] = [null, null];

/** 대전(로컬 2인·온라인) 또는 15이닝 챌린지인가 — 길(가이드)이 안 보이고 오차 없이 친다 */
const isMatch = (): boolean => S.mode !== 'practice';
/** 같은 기기에서 진행하는 경기 (로컬 2인 또는 챌린지) */
const isLocalMatch = (): boolean => S.mode === 'game' || S.mode === 'challenge';
const cueId = (): BallId => (isMatch() ? S.players[S.turn].ball : S.practiceCue);
function ballById(id: BallId, bs: Ball[] = S.balls): Ball {
  const b = bs.find((o) => o.id === id);
  if (!b) throw new Error(`공 ${id} 없음`);
  return b;
}
const cueBall = () => ballById(cueId());

// ---------- 초크 (게임: 플레이어마다 자기 큐, 연습: 하나) ----------
const getChalk = (): number => (isMatch() ? S.players[S.turn].chalk : S.practiceChalk);
function setChalkValue(v: number): void {
  v = clamp(v, 0, 1);
  if (isMatch()) S.players[S.turn].chalk = v; else S.practiceChalk = v;
}
function applyChalk(): void {
  if (!canControl()) return;
  const was = getChalk();
  if (S.mode === 'online') NET.client?.send({ t: 'chalk' });
  setChalkValue(1);
  if (was < 0.999) banner('초크칠 완료', 'good', 900);
  markDirty();
}
const objectIds = (): BallId[] => S.balls.map((b) => b.id).filter((id) => id !== cueId());
const evaluate = (events: readonly PhysEvent[], cue: BallId): Evaluation =>
  Rules.evaluate(S.game, events, cue, isMatch() && Match.finishing(S));

function markDirty(): void {
  S.dirty = true;
  aimCache = null;
  if (S.mc) {
    S.mc = null; S.mcToken++; S.mcRunning = false;
    $('mcResult').innerHTML = '';
    $<HTMLButtonElement>('mcBtn').disabled = false;
  }
}

// ---------- 조준 / 두께 ----------
/** 조준선이 처음 맞는 공과 두께 */
function rayInfo(): RayInfo {
  const cb = cueBall();
  const dx = Math.cos(S.shot.angle), dy = Math.sin(S.shot.angle);
  let best: { ball: Ball; dist: number; cross: number; proj: number } | null = null;
  for (const o of S.balls) {
    if (o === cb) continue;
    const ox = o.x - cb.x, oy = o.y - cb.y;
    const proj = ox * dx + oy * dy;
    if (proj <= 0) continue;
    const cross = dx * oy - dy * ox;           // >0: 공이 조준선 왼쪽
    if (Math.abs(cross) >= 2 * R) continue;
    const dist = proj - Math.sqrt(4 * R * R - cross * cross);
    if (!best || dist < best.dist) best = { ball: o, dist, cross, proj };
  }
  const tx = dx > 0 ? (L - R - cb.x) / dx : dx < 0 ? (R - cb.x) / dx : Infinity;
  const ty = dy > 0 ? (W - R - cb.y) / dy : dy < 0 ? (R - cb.y) / dy : Infinity;
  const wallDist = Math.max(0, Math.min(tx, ty));
  if (best && best.dist <= wallDist) {
    return {
      hit: true, ball: best.ball,
      gx: cb.x + dx * best.dist, gy: cb.y + dy * best.dist,
      dist: best.dist, proj: best.proj,
      f: 1 - Math.abs(best.cross) / (2 * R),
      side: best.cross > 0 ? 'R' : 'L',
    };
  }
  return { hit: false, gx: cb.x + dx * wallDist, gy: cb.y + dy * wallDist };
}

/** 오차 없이 쳤을 때 수구 혼자 굴러간 길 (스쿼트·휘는 것 포함). 쿠션에 먼저 닿거나 멈추면 끝. */
function traceCue(angle: number, onStep: (c: Ball, vx: number, vy: number, s: number) => boolean): void {
  const cb = cueBall(), p = simParams();
  const c = { ...cb };
  Phys.applyShot(c, { ...S.shot, angle }, p);
  const ev: PhysEvent[] = [];
  let s = 0;
  for (let t = 0; t < 8; t += DT) {
    const vx = c.vx, vy = c.vy, x = c.x, y = c.y;
    Phys.step([c], p, DT, ev, t);
    if (ev.length || !Phys.moving(c)) return;
    s += Math.hypot(c.x - x, c.y - y);
    if (onStep(c, vx, vy, s)) return;
  }
}

/** 수구 진행 방향 기준으로 적구 중심이 왼쪽(+)/오른쪽(−)으로 떨어진 거리 */
const crossOf = (c: Ball, vx: number, vy: number, o: Ball) =>
  (vx * (o.y - c.y) - vy * (o.x - c.x)) / (Math.hypot(vx, vy) || 1);

/** 이 조준각으로 쳤을 때 처음 맞는 공 (실제로 굴러간 길 기준) */
function actualHitAt(angle: number): RayInfo | null {
  const cb = cueBall();
  const others = S.balls.filter((o) => o !== cb);
  let out: RayInfo | null = null;
  traceCue(angle, (c, vx, vy, s) => {
    for (const o of others) {
      const dx = o.x - c.x, dy = o.y - c.y;
      if (dx * dx + dy * dy > 4 * R * R) continue;
      const cross = crossOf(c, vx, vy, o);
      out = {
        hit: true, ball: o, gx: c.x, gy: c.y, dist: s, proj: s + 2 * R,
        f: clamp(1 - Math.abs(cross) / (2 * R), 0, 1), side: cross > 0 ? 'R' : 'L',
      };
      return true;
    }
    return false;
  });
  return out;
}

/** 이 조준각으로 쳤을 때 적구 o 에 가장 가까이 갈 때(또는 맞을 때)의 옆 거리. 못 가면 null */
function offsetAt(angle: number, o: Ball): number | null {
  let out: number | null = null, prev = Infinity;
  traceCue(angle, (c, vx, vy) => {
    const d2 = (o.x - c.x) ** 2 + (o.y - c.y) ** 2;
    if (d2 <= 4 * R * R || d2 > prev) { out = crossOf(c, vx, vy, o); return true; }
    prev = d2;
    return false;
  });
  return out;
}

/** 좌우 당점이 있으면 공이 밀리거나 휘므로 실제로 굴러간 길로, 없으면 조준선으로 */
const needsTrace = () => Math.abs(S.shot.a) >= 0.03;
let aimCache: { key: string; ri: RayInfo; miss: boolean } | null = null;

/**
 * 실제로 맞을 공·두께. 좌우 당점이 없으면 조준선 그대로.
 * miss = 조준선은 공을 맞히는데 밀리거나 휘어서 실제로는 빗나감.
 */
function aimInfo(): { ri: RayInfo; miss: boolean } {
  const ray = rayInfo();
  if (!needsTrace()) return { ri: ray, miss: false };
  const sh = S.shot;
  const key = [sh.angle, sh.a, sh.b, sh.power, sh.elev ?? 0, sh.stroke, ...S.balls.flatMap((b) => [b.x, b.y])].join(',');
  if (aimCache?.key !== key) {
    const act = actualHitAt(sh.angle);
    aimCache = { key, ri: act ?? ray, miss: !act && ray.hit };
  }
  return { ri: aimCache.ri, miss: aimCache.miss };
}

/**
 * 두께(슬라이더, 1/8 단위)와 면(L/R)으로 조준각 계산.
 * 좌우 당점으로 공이 밀리거나 휘는 만큼 조준을 옮겨서, 고른 두께가 실제로 맞게 한다.
 */
function aimAtThickness(): void {
  const cb = cueBall(), o = ballById(S.thickTarget);
  if (o === cb) return;
  const f = clamp(wantF8, 0.05, 8) / 8;
  const dx = o.x - cb.x, dy = o.y - cb.y, D = Math.hypot(dx, dy);
  const alpha = Math.asin(Math.min(1, 2 * R * (1 - f) / D));
  const geo = Math.atan2(dy, dx) + (S.thickSide === 'L' ? alpha : -alpha);
  S.shot.angle = geo;
  if (!needsTrace()) return;
  // 원하는 옆 거리: 오른쪽 면 = 적구가 진행 방향 왼쪽(+)
  const want = (S.thickSide === 'R' ? 1 : -1) * 2 * R * (1 - f);
  let a0 = geo, c0 = offsetAt(a0, o);
  if (c0 === null) return;
  let a1 = a0 + (c0 - want) / D;       // 조준을 왼쪽(+)으로 돌리면 옆 거리가 줄어든다 (기울기 ≈ −D)
  let best = { a: a0, err: Math.abs(c0 - want) };
  for (let i = 0; i < 8 && best.err > 2e-4; i++) {
    const c1 = offsetAt(a1, o);
    if (c1 === null) break;
    if (Math.abs(c1 - want) < best.err) best = { a: a1, err: Math.abs(c1 - want) };
    let slope = (c1 - c0) / (a1 - a0);
    if (!(slope < -0.05 * D)) slope = -D;             // 이상하면 직선 근사로
    const step = clamp((want - c1) / slope, -0.1, 0.1);
    a0 = a1; c0 = c1; a1 = a1 + step;
  }
  S.shot.angle = best.a;
}

/** 고른 두께 (1/8 단위). 슬라이더는 1/8 의 1/8 단위로 끊기므로 따로 기억한다 */
let wantF8 = 4;

/** 지금 조준이 1적구 두께로 정한 것인가 (false = 쿠션 먼저 등 큐 방향으로 정한 조준) */
let aimByThick = true;

/**
 * 당점·힘·기울기·스트로크가 바뀌면: 두께로 조준을 고정했으면 고른 두께가 그대로 맞도록 다시 조준,
 * 쿠션 먼저처럼 방향으로 조준했으면 방향은 그대로 두고 표시만 갱신
 */
function reaim(): void {
  if (S.aimLocked && aimByThick) aimAtThickness();
  else syncThickFromAim(false);
}

/** 조준 방향에 맞춰 두께 표시를 갱신. setMode = 이 조준이 두께 조준인지 방향 조준인지도 다시 정함 */
function syncThickFromAim(setMode = true): void {
  const { ri, miss } = aimInfo();
  if (setMode) aimByThick = isHit(ri) && !miss;
  if (isHit(ri) && !miss) {
    S.thickTarget = ri.ball.id;
    S.thickSide = ri.side;
    wantF8 = ri.f * 8;
    $<HTMLInputElement>('thick').value = wantF8.toFixed(3);
    renderTargetButtons();
  }
}

/** 조준선(큐 방향) 두께와 실제 두께가 다를 때 덧붙일 설명 */
function aimNote(ri: RayInfo, miss: boolean): string {
  if (!needsTrace()) return '';
  const why = (S.shot.elev ?? 0) > 0.5 * Math.PI / 180 ? '휘어서' : '밀려서';
  if (miss) return ` <b style="color:var(--bad)">${why} 빗나감</b>`;
  const ray = rayInfo();
  if (!S.explain || !isHit(ri)) return '';
  if (!isHit(ray)) return ` <span class="muted">(${why} 보정 · 큐 방향은 공 밖)</span>`;
  if (ray.ball === ri.ball && ray.side === ri.side && Math.abs(ray.f - ri.f) * 8 < 0.1) return '';
  return ` <span class="muted">(${why} 보정 · 큐 방향은 ${ray.ball === ri.ball ? '' : NAMES[ray.ball.id] + ' '}${ray.side === 'L' ? '왼쪽' : '오른쪽'} ${Exec.eighths(ray.f)})</span>`;
}

// ---------- 미리보기 ----------
function computePreview(): void {
  const bs = Phys.cloneBalls(S.balls);
  const cue = Phys.applyShot(ballById(cueId(), bs), S.shot, simParams());
  const res = Phys.run(bs, simParams(), { record: true, recordEvery: 8, maxTime: 15, cue });
  S.preview = {
    ids: bs.map((b) => b.id), paths: res.paths ?? [], events: res.events,
    result: evaluate(res.events, cueId()),
  };
}

// ---------- 샷 ----------
function shoot(): void {
  if (S.running || S.gameOver) return;
  if (isMatch() && S.phase !== 'play') { banner('다마수를 정하고 시작하세요', 'bad', 1400); return; }
  if (S.mode === 'online') { netShoot(); return; }
  const pre = Phys.cloneBalls(S.balls);
  const ec = shotCfg();
  if (ec.autoChalk) setChalkValue(1);
  const chalkBefore = getChalk();
  const ex = Exec.sample(S.shot, ec, chalkBefore);
  setChalkValue(chalkBefore - Exec.chalkWear(ex.shot, ex.miscue, ec));
  S.cueState = Phys.applyShot(cueBall(), ex.shot, params);
  S.shotNo++;
  S.lastShot = {
    no: S.shotNo, pre, planned: { ...S.shot }, executed: ex.shot,
    miscue: ex.miscue, chalkBefore, cue: cueId(), player: S.turn, mode: S.mode, ray: aimInfo().ri,
  };
  if (ex.miscue) banner(chalkBefore < 0.5 ? '미스큐! (초크 부족)' : '미스큐!', 'bad');
  startRun();
}

function startRun(): void {
  S.running = true; S.acc = 0; S.simTime = 0; S.events = [];
  S.trails = S.balls.map((b) => ({ id: b.id, pts: [[b.x, b.y, 0] as PathPoint] }));
  updateButtons();
}

function replay(): void {
  if (S.running || !S.lastShot) return;
  S.replayRestore = Phys.cloneBalls(S.balls);
  S.balls = Phys.cloneBalls(S.lastShot.pre);
  S.cueState = Phys.applyShot(ballById(S.lastShot.cue), S.lastShot.executed, simParams());
  S.replaying = true;
  banner('리플레이', '');
  startRun();
}

function undo(): void {
  if (S.running || !S.lastShot || S.mode !== 'practice') return;
  S.balls = Phys.cloneBalls(S.lastShot.pre);
  S.practiceChalk = S.lastShot.chalkBefore;
  S.trails = null;
  markDirty();
}

function endRun(): void {
  S.running = false;
  Phys.settle(S.balls);
  if (S.replaying) {
    S.replaying = false;
    if (S.replayRestore) S.balls = S.replayRestore;
    if (S.mode === 'online' && NET.pending) {   // 리플레이 중에 온 서버 상태 반영
      const p = NET.pending; NET.pending = null;
      applyServerState(p.state, p.seats);
    }
    markDirty(); updateButtons();
    return;
  }
  if (S.mode === 'online') { netEndRun(); return; }
  const ls = S.lastShot;
  if (!ls) return;
  const res = evaluate(S.events, ls.cue);
  if (S.mode === 'challenge') res.reason = res.reason.replace('상대 공', '쉬는 공');
  if (ls.miscue && !res.foul) { res.scored = false; res.reason = ls.chalkBefore < 0.5 ? '미스큐 (초크 부족)' : '미스큐'; }
  ls.result = res;
  logShot(ls, res);

  if (isLocalMatch()) {
    const before = S.turn, inning = S.inning;
    const n = S.mode === 'challenge' ? Match.scoreChallenge(S, res) : Match.scoreShot(S, res);
    banner(n.text, n.cls, n.ms);
    if (S.turn !== before || S.inning !== inning) S.aimLocked = false;
    if (!S.gameOver) resetShotSettings();
  } else {
    banner(res.scored ? '득점!' : res.reason, res.scored ? 'good' : 'bad');
  }
  renderScoreboard(); renderTargetButtons();
  markDirty(); updateButtons();
}

function logShot(ls: LastShot, res: Evaluation): void {
  const who = ls.mode === 'practice' ? '연습' : S.players[ls.player].name;
  const ri = ls.ray;
  const th = isHit(ri)
    ? `${NAMES[ri.ball.id]} ${ri.side === 'L' ? '왼쪽' : '오른쪽'} ${Exec.eighths(ri.f)}`
    : '쿠션 먼저';
  const dAng = deg(ls.executed.angle - ls.planned.angle);
  const dPow = (ls.executed.power / ls.planned.power - 1) * 100;
  const sign = (x: number) => (x >= 0 ? '+' : '');
  const li = document.createElement('li');
  li.innerHTML =
    `${DOT(ls.cue)} <b>${who}</b> · ${th} · 당점 ${Exec.tipShort(ls.planned.a, ls.planned.b)} · 힘 ${Math.round(ls.planned.power * 100)}%` +
    `${ls.planned.stroke && ls.planned.stroke !== 'normal' ? ' · ' + Phys.STROKES[ls.planned.stroke].label : ''}` +
    `${(ls.planned.elev ?? 0) > 0.009 ? ` · 기울기 ${Math.round(deg(ls.planned.elev ?? 0))}°` : ''}` +
    `${ls.chalkBefore < 0.6 ? ` · 초크 ${Math.round(ls.chalkBefore * 100)}%` : ''} ` +
    `→ <span class="${res.scored ? 'good' : 'bad'}">${res.reason}</span> ` +
    (Math.abs(dAng) > 1e-6 || Math.abs(dPow) > 1e-4 ? `<span class="muted explain">(실제 오차: 각도 ${sign(dAng)}${dAng.toFixed(2)}°, 힘 ${sign(dPow)}${dPow.toFixed(1)}%)</span>` : '');
  const log = $('log');
  log.prepend(li);
  while (log.children.length > 30) log.lastChild?.remove();
}

// ---------- 몬테카를로 성공률 ----------
function runMonteCarlo(N: number): void {
  if (S.running || S.mcRunning) return;
  if (isMatch()) { banner('대전·챌린지에서는 성공률 계산을 쓸 수 없습니다', 'bad', 1600); return; }
  const token = ++S.mcToken;
  S.mcRunning = true;
  $<HTMLButtonElement>('mcBtn').disabled = true;
  const base = Phys.cloneBalls(S.balls), cue = cueId(), shot = { ...S.shot };
  const ec = shotCfg();
  const chalk = ec.autoChalk ? 1 : getChalk();
  const mc: MonteCarlo = { n: 0, N, done: false, t: { score: 0, miscue: 0, noHit: 0, oneHit: 0, fewCush: 0, foul: 0 }, samples: [] };
  S.mc = mc;
  let i = 0;
  const chunk = () => {
    if (token !== S.mcToken) return;
    const t0 = performance.now();
    while (i < N && performance.now() - t0 < 25) {
      const bs = Phys.cloneBalls(base);
      const ex = Exec.sample(shot, ec, chalk);
      const cs = Phys.applyShot(ballById(cue, bs), ex.shot, simParams());
      const keep = mc.samples.length < 40;
      const r = Phys.run(bs, simParams(), { maxTime: 20, record: keep, recordEvery: 24, cue: cs });
      const ev = evaluate(r.events, cue);
      mc.t[ex.miscue && !ev.foul ? 'miscue' : ev.kind]++;
      if (keep && r.paths) mc.samples.push({ ok: !ex.miscue && ev.scored, pts: r.paths[bs.findIndex((b) => b.id === cue)] });
      i++;
    }
    mc.n = i;
    renderMC();
    if (i < N) setTimeout(chunk, 0);
    else { mc.done = true; S.mcRunning = false; $<HTMLButtonElement>('mcBtn').disabled = false; renderMC(); }
  };
  chunk();
}

function renderMC(): void {
  const m = S.mc;
  if (!m) { $('mcResult').innerHTML = ''; return; }
  const pct = (x: number) => (m.n ? (x / m.n * 100) : 0).toFixed(1) + '%';
  $('mcResult').innerHTML =
    `<div>예상 성공률 <b>${pct(m.t.score)}</b> <span class="muted small">(${m.n}/${m.N}회)</span></div>` +
    `<div class="bar"><div style="width:${m.n ? m.t.score / m.n * 100 : 0}%"></div></div>` +
    `<div class="mc-break">
       <span>미스큐</span><span>${pct(m.t.miscue)}</span>
       ${Rules.kindLabels(S.game).map(([k, lab]) => `<span>${lab}</span><span>${pct(m.t[k])}</span>`).join('')}
     </div>
     <div class="muted small">테이블 위 초록/빨강 선 = 오차가 적용된 수구 궤적 샘플</div>`;
}

// ---------- UI 표시 ----------
let bannerTimer: number | undefined;
function banner(text: string, cls: string, ms = 2200): void {
  const el = $('banner');
  el.textContent = text;
  el.className = 'banner show ' + cls;
  clearTimeout(bannerTimer);
  bannerTimer = window.setTimeout(() => { el.className = 'banner ' + cls; }, ms);
}

/** 온라인 경기가 시작되면 상단은 점수만 남긴다 ([메뉴]로 잠깐 펼침) */
function updateFocus(): void {
  const on = S.mode === 'online' && S.phase === 'play' && !S.gameOver;
  const b = document.body;
  if (b.classList.contains('focus') === on) return;
  b.classList.toggle('focus', on);
  b.classList.remove('menu-open');
  $('menuBtn').textContent = '메뉴';
  requestAnimationFrame(() => fitTable());
}

function renderScoreboard(): void {
  renderPrep();
  updateFocus();
  const sb = $('scoreboard');
  if (S.mode === 'challenge') {
    const p = S.players[0];
    const fin = p.score >= p.target && S.finish > 0;
    sb.innerHTML = `
      <div class="player current">
        ${DOT(p.ball)}
        <div><div>${NAMES[p.ball]} 차례</div><div class="sub">${fin ? `<b style="color:var(--warn)">쓰리쿠션 ${p.fin}/${S.finish}</b>` : `연속 ${p.run} · 하이런 ${p.high}`}</div></div>
        <div class="score">${p.score}<span class="sub">/${p.target}</span></div>
      </div><div class="inning">이닝 ${S.inning}/${Match.CHALLENGE_INNINGS}</div>`;
    return;
  }
  if (isMatch()) {
    const online = S.mode === 'online';
    sb.innerHTML = S.players.map((p, i) => `
      <div class="player ${i === S.turn && !S.gameOver ? 'current' : ''} ${online && NET.seats[i] && !NET.seats[i].connected ? 'offline' : ''}">
        ${DOT(p.ball)}
        <div><div>${esc(p.name)}${online && i === NET.seat ? '<span class="me">(나)</span>' : ''}${online && NET.seats[i] && !NET.seats[i].connected ? ' <span class="sub">· 없음</span>' : ''}</div><div class="sub">${S.game === '4b' && S.finish > 0 && p.score >= p.target ? `<b style="color:var(--warn)">쓰리쿠션 ${p.fin}/${S.finish}</b>` : `연속 ${p.run} · 하이런 ${p.high}`}</div></div>
        <div class="score">${p.score}<span class="sub">/${p.target}</span></div>
      </div>`).join('') + `<div class="inning">이닝 ${S.inning}</div>`;
    return;
  }
  sb.innerHTML = `<span class="muted">수구 선택</span> <div class="seg">` +
    (['white', 'yellow'] as BallId[]).map((id) =>
      `<button data-cue="${id}" class="${S.practiceCue === id ? 'active' : ''}">${DOT(id)} ${NAMES[id]}</button>`).join('') +
    `</div>`;
  sb.querySelectorAll<HTMLButtonElement>('[data-cue]').forEach((btn) => btn.addEventListener('click', () => {
    if (S.running) return;
    S.practiceCue = btn.dataset.cue as BallId;
    renderScoreboard(); renderTargetButtons(); syncThickFromAim(); markDirty();
  }));
}

function renderTargetButtons(): void {
  const ids = objectIds();
  if (!ids.includes(S.thickTarget)) S.thickTarget = ids.includes('red') ? 'red' : ids[0];
  const sel = $('targetSel');
  sel.innerHTML = ids.map((id) =>
    `<button data-target="${id}" class="${S.thickTarget === id ? 'active' : ''}">${DOT(id)} ${NAMES[id]}</button>`).join('');
  sel.querySelectorAll<HTMLButtonElement>('button').forEach((btn) => btn.addEventListener('click', () => {
    S.thickTarget = btn.dataset.target as BallId;
    renderTargetButtons();
    applyThicknessAim();
  }));
  $('sideL').classList.toggle('active', S.thickSide === 'L');
  $('sideR').classList.toggle('active', S.thickSide === 'R');
}

function applyThicknessAim(): void {
  if (!canControl()) return;
  wantF8 = parseFloat($<HTMLInputElement>('thick').value);
  aimByThick = true;
  aimAtThickness();
  S.aimLocked = true;
  markDirty();
}

function updateButtons(): void {
  $<HTMLButtonElement>('replayBtn').disabled = S.running || !S.lastShot;
  const undoBtn = $<HTMLButtonElement>('undoBtn');
  undoBtn.disabled = S.running || !S.lastShot || S.mode !== 'practice';
  undoBtn.style.display = S.mode === 'practice' ? '' : 'none';
  $('practiceGuide').style.display = S.mode === 'practice' ? '' : 'none';
  $<HTMLInputElement>('pGuideChk').checked = S.guide !== 'none';
  $('resetBtn').textContent = isMatch() ? '새 게임' : '초기 배치';
  const shootBtn = $<HTMLButtonElement>('shootBtn');
  const preparing = isMatch() && S.phase !== 'play';
  shootBtn.disabled = S.running || S.gameOver || preparing || (S.mode === 'online' && !canControl());
  shootBtn.textContent = preparing ? '시작 전' : S.mode !== 'online' || S.gameOver ? '샷! (Space)'
    : NET.waiting ? '서버 계산 중…'
    : NET.status !== 'open' || NET.seat < 0 ? (NET.seat < 0 && NET.status === 'open' ? '관전 중' : '접속 필요')
    : S.turn === NET.seat ? '샷! (Space)' : `${S.players[S.turn].name} 차례`;
  $('lockBadge').classList.toggle('show', S.aimLocked && !S.running);
}

function updateReadouts(): void {
  const sh = S.shot;
  $('tipText').innerHTML = Exec.tipLabel(sh.a, sh.b);
  $<HTMLInputElement>('power').value = String(Math.round(sh.power * 100));
  $('powerVal').textContent = Math.round(sh.power * 100) + '%';
  const V = Phys.shotSpeed(sh.power, simParams());
  const feel = sh.power < 0.25 ? '약하게' : sh.power < 0.55 ? '보통' : sh.power < 0.8 ? '세게' : '아주 세게';
  $('powerText').innerHTML = `${feel} · 초속 <b>${V.toFixed(2)} m/s</b>`;
  const st = sh.stroke ?? 'normal';
  document.querySelectorAll<HTMLButtonElement>('[data-stroke]').forEach((b) => b.classList.toggle('active', b.dataset.stroke === st));
  const spinPct = Math.round((Phys.strokeSpin(st, simParams()) - 1) * 100);
  $('strokeText').textContent = Phys.STROKES[st].desc + (spinPct ? ` (게임 보정: 회전 ${spinPct > 0 ? '+' : ''}${spinPct}%)` : '');

  const ec = shotCfg();
  const chalk = ec.autoChalk ? 1 : getChalk();
  Render.drawTip($<HTMLCanvasElement>('tip'), sh.a, sh.b, cueId(), Exec.effectiveSafe(ec, sh.elev ?? 0, chalk), Exec.MISCUE_LIMIT, Exec.TIP_MAX, chalk);
  const cbar = $('chalkBar');
  cbar.style.width = `${chalk * 100}%`;
  cbar.style.background = chalk < 0.3 ? 'var(--bad)' : chalk < 0.6 ? 'var(--warn)' : '#3a7bd5';
  $('chalkVal').textContent = `${Math.round(chalk * 100)}%`;

  const { ri, miss } = aimInfo();
  let a = deg(sh.angle) % 360; if (a < 0) a += 360;
  const sideTxt = (r: RayHit) => (r.side === 'L' ? '왼쪽' : '오른쪽');
  if (miss && isHit(ri)) {
    Render.drawThickness($<HTMLCanvasElement>('thickPic'), null);
    const why = (sh.elev ?? 0) > 0.5 * Math.PI / 180 ? '휘어서' : '밀려서';
    $('thickText').innerHTML = `<b style="color:var(--bad)">${why} 빗나감</b> <span class="muted">(큐 방향은 ${NAMES[ri.ball.id]} ${sideTxt(ri)} ${Exec.eighths(ri.f)})</span>`;
  } else if (isHit(ri)) {
    Render.drawThickness($<HTMLCanvasElement>('thickPic'), ri.f, ri.side, ri.ball.id, cueId());
    $('thickText').innerHTML = S.explain
      ? `${DOT(ri.ball.id)} <b>${NAMES[ri.ball.id]}</b> ${sideTxt(ri)} 면 · ` +
        `두께 <b>${Exec.eighths(ri.f)}</b>${aimNote(ri, miss)} · 거리 ${(ri.dist * 100).toFixed(0)}cm · 각도 ${a.toFixed(2)}°`
      : `${DOT(ri.ball.id)} ${sideTxt(ri)} <b>${Exec.eighths(ri.f)}</b>`;
  } else {
    Render.drawThickness($<HTMLCanvasElement>('thickPic'), null);
    $('thickText').innerHTML = S.explain ? `조준선이 쿠션에 먼저 닿음 · 각도 ${a.toFixed(2)}°` : '쿠션 먼저';
  }

  const el = sh.elev ?? 0, elDeg = Math.round(deg(el));
  $<HTMLInputElement>('elev').value = String(elDeg);
  $('elevVal').textContent = `${elDeg}°`;
  Render.drawElevation($<HTMLCanvasElement>('elevPic'), el, sh.a, sh.b, cueId());
  const V0 = Phys.shotSpeed(sh.power, simParams());
  $('elevText').innerHTML = elDeg < 1
    ? '수평 큐: 상하 당점 = 밀어/끌어치기, 좌우 당점 = 회전'
    : `${elDeg < 20 ? '살짝 세움' : elDeg < 45 ? '찍어치기' : '마세'} · 수평 속도 ${(V0 * Math.cos(el)).toFixed(2)} m/s` +
      (Math.abs(sh.a) > 0.05 ? ` · 공이 <b>${sh.a > 0 ? '오른쪽' : '왼쪽'}</b>으로 휘어 나감` : ' · 좌우 당점을 주면 휘어 나감');
  const sg = Exec.sigmas(sh, ec);
  const pm = Exec.miscueProb(sh.a, sh.b, sh.power, ec, el, chalk);
  const pmColor = pm > 0.15 ? 'var(--bad)' : pm > 0 ? 'var(--warn)' : 'var(--good)';
  let html = `미스큐 확률 <b style="color:${pmColor}">${(pm * 100).toFixed(1)}%</b>`;
  html += `<div class="bar miscue"><div style="width:${pm * 100}%"></div></div>`;
  const push = S.preview?.events.some((e) => e.type === 'push');
  if (!S.explain) {   // 간단 화면: 꼭 필요한 경고만
    const warn: string[] = [];
    if (chalk < 0.5 && !ec.noError) warn.push('초크 부족 (C)');
    if (push) warn.push('투터치 예상');
    if (warn.length) html += `<b style="color:var(--bad)">${warn.join(' · ')}</b>`;
    $('riskText').innerHTML = html;
    updateButtons();
    return;
  }
  if (chalk < 0.5 && !ec.noError) html += `<span style="color:var(--warn)">초크가 부족합니다 — 초크칠(C)을 하면 미스큐가 줄어듭니다</span><br>`;
  const lines: string[] = [];
  if (sg.angleDeg > 0) {
    lines.push(`조준 오차 ±${sg.angleDeg.toFixed(2)}° · 힘 오차 ±${(sg.power * 100).toFixed(1)}% · 당점 오차 ±${(sg.tip / Exec.TIP_UNIT).toFixed(2)}팁`);
    if (isHit(ri)) {
      const dThick = ri.proj * (sg.angleDeg * Math.PI / 180) / (2 * R) * 8;
      lines.push(`→ 1적구 두께 오차 약 <b>±${dThick.toFixed(2)}/8</b> <span class="muted small">(1σ, 거리 멀수록 커짐)</span>`);
    }
  }
  if (push) {
    lines.push(`<b style="color:var(--bad)">투터치 예상</b> <span class="small">— 적구가 가까워 팔로우 중인 큐가 수구에 다시 닿습니다. 끊어치기로 바꾸면 피할 수 있습니다.</span>`);
  }
  if (S.guide === 'full' && S.preview) {
    const r = S.preview.result;
    lines.push(`예측: <b style="color:${r.scored ? 'var(--good)' : 'var(--bad)'}">${r.reason}</b>`);
  }
  html += lines.join('<br>');
  $('riskText').innerHTML = html;
  updateButtons();
}

// ---------- 그리기 ----------
function drawGuides(): void {
  if (S.guide === 'none' || S.gameOver || isMatch()) return;
  const cb = cueBall(), cid = cueId();
  const color = Render.BALL[cid].line;
  const { ri: act, miss } = aimInfo();
  const ri: RayInfo = miss ? { hit: false, gx: act.gx, gy: act.gy } : act;   // 빗나가면 고스트볼을 그리지 않음
  if (S.guide === 'line') {
    Render.drawLine(view, cb.x, cb.y, ri.gx, ri.gy, '#fff', { alpha: 0.7, dash: [6, 5] });
    if (isHit(ri)) {
      Render.drawGhost(view, ri.gx, ri.gy);
      const ox = ri.ball.x - ri.gx, oy = ri.ball.y - ri.gy, ol = Math.hypot(ox, oy);
      Render.drawLine(view, ri.ball.x, ri.ball.y, ri.ball.x + ox / ol * 0.3, ri.ball.y + oy / ol * 0.3, Render.BALL[ri.ball.id].line, { alpha: 0.8 });
    }
    return;
  }
  const P = S.preview;
  if (!P) return;
  const cueIdx = P.ids.indexOf(cid);
  const touchesCue = (e: PhysEvent): e is Extract<PhysEvent, { type: 'ball' }> =>
    e.type === 'ball' && (e.a === cid || e.b === cid);

  if (S.guide === 'cue1') {
    const first = P.events.find(touchesCue);
    // 대결(로컬·온라인)에서는 1적구 맞은 직후까지만 짧게 보여준다
    const tCut = isMatch() ? (first ? first.t + 0.08 : 0.35) : (first ? first.t + 0.3 : 0.8);
    if (isHit(ri)) Render.drawGhost(view, ri.gx, ri.gy);
    P.ids.forEach((id, i) => {
      if (i !== cueIdx) Render.drawPath(view, P.paths[i], Render.BALL[id].line, { alpha: 0.7, dash: [5, 5], tmax: tCut });
    });
    Render.drawPath(view, P.paths[cueIdx], color, { alpha: 0.9, width: 2, tmax: tCut });
    for (const e of P.events) if (e.type === 'push' && e.ball === cid) Render.drawMarker(view, e.x, e.y, '!', 'rgba(220,40,40,0.95)');
    return;
  }

  // full
  P.ids.forEach((id, i) => {
    if (i !== cueIdx) Render.drawPath(view, P.paths[i], Render.BALL[id].line, { alpha: 0.6, dash: [5, 5] });
  });
  Render.drawPath(view, P.paths[cueIdx], color, { alpha: 0.95, width: 2 });
  if (isHit(ri)) Render.drawGhost(view, ri.gx, ri.gy);
  let n = 0;
  const seen: BallId[] = [];
  const opp = S.game === '4b' ? Rules.GAMES['4b'].cueBalls.find((id) => id !== cid) : undefined;
  for (const e of P.events) {
    if (touchesCue(e)) {
      const o = e.a === cid ? e.b : e.a;
      if (o === opp) { Render.drawMarker(view, e.x, e.y, '✕', 'rgba(220,40,40,0.95)'); continue; }
      if (!seen.includes(o)) {
        seen.push(o);
        Render.drawMarker(view, e.x, e.y, seen.length === 1 ? '①' : '②', '#4f8cff');
      }
    } else if (e.type === 'push' && e.ball === cid) {
      Render.drawMarker(view, e.x, e.y, '!', 'rgba(220,40,40,0.95)');
    } else if (S.game === '3c' && e.type === 'cushion' && e.ball === cid && seen.length < 2) {
      n++;
      Render.drawMarker(view, e.x, e.y, String(n), n >= 3 ? 'rgba(30,150,70,0.9)' : 'rgba(20,20,20,0.85)');
    }
  }
}

function draw(): void {
  Render.drawTable(view, S.showGrid);
  if (S.mc) {
    for (const s of S.mc.samples) Render.drawPath(view, s.pts, s.ok ? '#3ccf7a' : '#ff5d5d', { alpha: 0.35, width: 1 });
  }
  if (S.trails && (S.running || S.showTrails)) {
    for (const tr of S.trails) {
      Render.drawPath(view, tr.pts, Render.BALL[tr.id].line, { alpha: S.running ? 0.55 : 0.28, width: 1.5 });
    }
  }
  if (!S.running && !S.drag) drawGuides();
  const cid = cueId();
  for (const b of S.balls) Render.drawBall(view, b, b.id === cid && !S.running);
  if (!S.running && !S.gameOver && !S.drag) Render.drawCue(view, cueBall(), S.shot.angle, S.shot.power);
  // 샷 직후 팔로우 스루 중인 큐 (투터치가 보이도록)
  const cs = S.cueState;
  if (S.running && cs && S.simTime < 0.5) {
    const [tx, ty] = Phys.cueTip(cs);
    const fake = { ...cueBall(), x: tx + cs.dx * (R + 0.015), y: ty + cs.dy * (R + 0.015) };
    Render.drawCue(view, fake, Math.atan2(cs.dy, cs.dx), 0);
  }
}

// ---------- 루프 ----------
let lastT = performance.now();
function frame(now: number): void {
  const dtReal = Math.min(0.05, (now - lastT) / 1000);
  lastT = now;
  if (S.running) {
    S.acc += dtReal * S.slow;
    const steps = Math.floor(S.acc / DT);
    S.acc -= steps * DT;
    for (let i = 0; i < steps; i++) {
      Phys.step(S.balls, simParams(), DT, S.events, S.simTime, S.cueState);
      S.simTime += DT;
    }
    if (S.trails) {
      S.balls.forEach((b, i) => {
        const pts = S.trails![i].pts, last = pts[pts.length - 1];
        if (Math.hypot(b.x - last[0], b.y - last[1]) > 0.003) pts.push([b.x, b.y, S.simTime]);
      });
    }
    if (!Phys.anyMoving(S.balls) || S.simTime > 40) endRun();
  } else if (S.dirty) {
    S.dirty = false;
    if ((S.guide === 'cue1' || S.guide === 'full') && !isMatch()) computePreview();
    else S.preview = null;
    updateReadouts();
    netSendAim();
  }
  draw();
  requestAnimationFrame(frame);
}

// ---------- 입력 ----------
function evtPos(e: PointerEvent): [number, number] {
  const r = canvas.getBoundingClientRect();
  return view.toTable(e.clientX - r.left, e.clientY - r.top);
}

function moveBall(id: BallId, x: number, y: number): void {
  const b = ballById(id);
  x = clamp(x, R, L - R); y = clamp(y, R, W - R);
  for (const o of S.balls) {
    if (o === b) continue;
    const dx = x - o.x, dy = y - o.y, d = Math.hypot(dx, dy);
    if (d < 2 * R) {
      const k = (2 * R + 1e-4) / (d || 1e-6);
      x = o.x + (d ? dx : 1) * k; y = o.y + (d ? dy : 0) * k;
    }
  }
  b.x = clamp(x, R, L - R); b.y = clamp(y, R, W - R);
}

function aimAt(x: number, y: number): void {
  if (!canControl()) return;
  const cb = cueBall();
  S.shot.angle = Math.atan2(y - cb.y, x - cb.x);
  syncThickFromAim();
  markDirty();
}

canvas.addEventListener('pointerdown', (e) => {
  if (S.running) return;
  const [x, y] = evtPos(e);
  S.mouseDown = { x, y, moved: false };
  if (S.mode === 'practice') {
    const b = S.balls.find((o) => Math.hypot(o.x - x, o.y - y) < R * 1.6);
    if (b) {
      S.drag = { id: b.id, dx: b.x - x, dy: b.y - y };
      canvas.setPointerCapture(e.pointerId);
    }
  }
});
canvas.addEventListener('pointermove', (e) => {
  const [x, y] = evtPos(e);
  if (S.drag) {
    const md = S.mouseDown;
    if (md && Math.hypot(x - md.x, y - md.y) > R * 0.3) md.moved = true;
    if (md?.moved) { moveBall(S.drag.id, x + S.drag.dx, y + S.drag.dy); S.trails = null; markDirty(); }
    return;
  }
  if (!S.running && !S.aimLocked && !S.gameOver) aimAt(x, y);
});
canvas.addEventListener('pointerup', (e) => {
  const md = S.mouseDown;
  S.mouseDown = null;
  if (S.drag) {
    S.drag = null;
    if (md?.moved) { if (!S.aimLocked) aimAt(...evtPos(e)); return; }
  }
  if (md && canControl()) {
    S.aimLocked = !S.aimLocked;
    if (!S.aimLocked) aimAt(...evtPos(e));
    updateButtons();
  }
});
canvas.addEventListener('wheel', (e) => {
  e.preventDefault();
  setPower(S.shot.power + (e.deltaY < 0 ? 0.02 : -0.02));
}, { passive: false });

function setPower(p: number): void { if (!canControl()) return; S.shot.power = clamp(p, 0.01, 1); reaim(); markDirty(); }
function setStroke(s: StrokeType): void { if (!canControl()) return; S.shot.stroke = s; reaim(); markDirty(); }
function setElev(degrees: number): void {
  if (!canControl()) return;
  S.shot.elev = clamp(degrees, 0, 70) * Math.PI / 180;
  reaim();
  markDirty();
}
$<HTMLInputElement>('elev').addEventListener('input', (e) => setElev(Number((e.target as HTMLInputElement).value)));
document.querySelectorAll<HTMLButtonElement>('[data-elev]').forEach((btn) =>
  btn.addEventListener('click', () => setElev(Number(btn.dataset.elev))));
const STROKE_ORDER: StrokeType[] = ['punch', 'normal', 'long'];
document.querySelectorAll<HTMLButtonElement>('[data-stroke]').forEach((btn) =>
  btn.addEventListener('click', () => setStroke(btn.dataset.stroke as StrokeType)));
function setTip(a: number, b: number): void {
  if (!canControl()) return;
  const r = Math.hypot(a, b);
  if (r > Exec.TIP_MAX) { a *= Exec.TIP_MAX / r; b *= Exec.TIP_MAX / r; }
  S.shot.a = a; S.shot.b = b;
  reaim();
  markDirty();
}

// 당점 위젯
const tipCanvas = $<HTMLCanvasElement>('tip');
let tipDrag = false;
function tipFromEvent(e: PointerEvent): void {
  const r = tipCanvas.getBoundingClientRect();
  const rad = r.width * 0.42;
  setTip((e.clientX - r.left - r.width / 2) / rad, -(e.clientY - r.top - r.height / 2) / rad);
}
tipCanvas.addEventListener('pointerdown', (e) => { tipDrag = true; tipCanvas.setPointerCapture(e.pointerId); tipFromEvent(e); });
tipCanvas.addEventListener('pointermove', (e) => { if (tipDrag) tipFromEvent(e); });
tipCanvas.addEventListener('pointerup', () => { tipDrag = false; });
document.querySelectorAll<HTMLButtonElement>('[data-tip]').forEach((btn) => btn.addEventListener('click', () => {
  const [a, b] = (btn.dataset.tip ?? '0,0').split(',').map(Number);
  setTip(a, b);
}));

$<HTMLInputElement>('power').addEventListener('input', (e) => setPower(Number((e.target as HTMLInputElement).value) / 100));
$('thick').addEventListener('input', applyThicknessAim);
for (const id of ['sideL', 'sideR']) {
  $(id).addEventListener('click', () => {
    S.thickSide = $(id).dataset.side as Side;
    renderTargetButtons();
    applyThicknessAim();
  });
}
$('shootBtn').addEventListener('click', shoot);
$('chalkBtn').addEventListener('click', applyChalk);
$('replayBtn').addEventListener('click', replay);
$('undoBtn').addEventListener('click', undo);
$('mcBtn').addEventListener('click', () => runMonteCarlo(200));
/** 연습 화면의 '길 보기': 끄면 가이드 없음, 켜면 마지막에 고른 가이드 (처음엔 전체 궤적) */
let lastGuide: Guide = 'full';
function setGuide(g: Guide): void {
  if (isMatch() && g !== 'none') {
    banner('대전·챌린지에서는 길이 보이지 않습니다', 'bad', 1600);
    g = 'none';
  }
  S.guide = g;
  if (g !== 'none') lastGuide = g;
  $<HTMLSelectElement>('guide').value = g;
  $<HTMLInputElement>('pGuideChk').checked = g !== 'none';
  markDirty();
}
$<HTMLSelectElement>('guide').addEventListener('change', (e) => setGuide((e.target as HTMLSelectElement).value as Guide));
$<HTMLInputElement>('pGuideChk').addEventListener('change', (e) => setGuide((e.target as HTMLInputElement).checked ? lastGuide : 'none'));
$<HTMLSelectElement>('slow').addEventListener('change', (e) => { S.slow = parseFloat((e.target as HTMLSelectElement).value); });
$<HTMLInputElement>('grid').addEventListener('change', (e) => { S.showGrid = (e.target as HTMLInputElement).checked; });
function setExplain(on: boolean): void {
  S.explain = on;
  localStorage.setItem('billiards.explain', on ? '1' : '0');
  document.body.classList.toggle('simple', !on);
  $<HTMLInputElement>('explainChk').checked = on;
  markDirty();
  requestAnimationFrame(() => { updateReadouts(); fitTable(); });
}
$<HTMLInputElement>('explainChk').addEventListener('change', (e) => setExplain((e.target as HTMLInputElement).checked));
$<HTMLInputElement>('trails').addEventListener('change', (e) => { S.showTrails = (e.target as HTMLInputElement).checked; });
$('resetBtn').addEventListener('click', () => {
  if (S.running) return;
  if (S.mode === 'online') { NET.client?.send({ t: 'newGame' }); return; }
  S.balls = initialBalls(S.game);
  S.trails = null; S.lastShot = null;
  if (isLocalMatch()) newGame();
  resetAim();
});

document.querySelectorAll<HTMLButtonElement>('.mode-btn').forEach((btn) => btn.addEventListener('click', () => {
  setMode(btn.dataset.mode as Mode);
}));

function setMode(mode: Mode): void {
  if (S.running || S.mode === mode) return;
  document.querySelectorAll<HTMLButtonElement>('.mode-btn').forEach((b) => b.classList.toggle('active', b.dataset.mode === mode));
  if (S.mode === 'online') netLeave();
  S.mode = mode;
  // 대결(로컬·온라인)은 유도선 없이 큐대 방향과 두께 그림만 보고 친다
  S.guide = mode === 'practice' ? 'full' : 'none';
  $<HTMLSelectElement>('guide').value = S.guide;
  $('lobby').hidden = mode !== 'online';
  if (mode === 'challenge' && S.game !== '4b') {   // 챌린지는 4구로만
    S.game = '4b'; gameSel.value = '4b';
    applyTable(Rules.GAMES['4b'].table);
    showGameInfo('4b');
  }
  if (mode !== 'practice') {
    S.players.forEach((p, i) => { p.name = `플레이어 ${i + 1}`; });
    S.balls = initialBalls(S.game); S.trails = null; S.lastShot = null; newGame();
  }
  renderScoreboard(); renderTargetButtons(); resetAim();
  fitTable();
  if (mode === 'online') { updateLobby(); if ($<HTMLInputElement>('netName').value.trim()) netJoin(); else $('netName').focus(); }
}

function newGame(): void {
  S.players.forEach((p, i) => {
    p.score = 0; p.run = 0; p.high = 0; p.chalk = 1; p.fin = 0;
    p.ready = false; p.picked = false; p.ball = i === 0 ? 'white' : 'yellow';
  });
  S.turn = 0; S.inning = 1; S.gameOver = false;
  S.phase = 'ready';
  S.first = -1; S.rpsLast = null; localPicks = [null, null];
  if (S.mode === 'challenge') {   // 혼자 치므로 선은 정해져 있고, 마무리 쓰리쿠션 1개
    S.first = 0; S.finish = 1;
    S.players[0].name = '나';
    S.players[0].ball = Match.challengeBall(1);
  }
  $('log').innerHTML = '';
  renderScoreboard(); renderTargetButtons();
}

/** 대결: 샷이 끝날 때마다 당점·힘·스트로크·기울기·조준을 기본값으로 되돌린다 */
function resetShotSettings(): void {
  S.shot = { ...S.shot, power: 0.35, a: 0, b: 0, stroke: 'normal', elev: 0 };
  resetAim();
}

function resetAim(): void {
  S.thickTarget = 'red'; S.thickSide = 'L';
  $<HTMLInputElement>('thick').value = '4';
  wantF8 = 4;
  aimByThick = true;
  aimAtThickness();
  S.aimLocked = false;
  renderTargetButtons();
  markDirty();
}

window.addEventListener('keydown', (e) => {
  const t = e.target as HTMLElement | null;
  if (t instanceof HTMLSelectElement) return;
  if (t instanceof HTMLInputElement && t.type !== 'range' && t.type !== 'checkbox') return;
  const k = e.key;
  const handled = () => {
    e.preventDefault();
    const ae = document.activeElement;
    if (ae instanceof HTMLElement && ae !== document.body) ae.blur();
  };
  if (k === ' ') { handled(); shoot(); return; }
  if (S.running) return;
  if (!canControl() && k !== 'r' && k !== 'R') return;
  const big = e.shiftKey;
  switch (k) {
    case 'ArrowLeft': case 'ArrowRight':
      handled();
      S.shot.angle += (k === 'ArrowLeft' ? 1 : -1) * (big ? 0.5 : 0.05) * Math.PI / 180;
      S.aimLocked = true; syncThickFromAim(); markDirty(); break;
    case 'ArrowUp': case 'ArrowDown':
      handled(); setPower(S.shot.power + (k === 'ArrowUp' ? 1 : -1) * (big ? 0.05 : 0.01)); break;
    case 'w': case 'W': handled(); setTip(S.shot.a, S.shot.b + 0.05); break;
    case 's': case 'S': handled(); setTip(S.shot.a, S.shot.b - 0.05); break;
    case 'a': case 'A': handled(); setTip(S.shot.a - 0.05, S.shot.b); break;
    case 'd': case 'D': handled(); setTip(S.shot.a + 0.05, S.shot.b); break;
    case 'q': case 'Q': handled(); setTip(0, 0); break;
    case 'c': case 'C': handled(); applyChalk(); break;
    case 't': case 'T': handled(); setElev(Math.round(deg(S.shot.elev ?? 0)) + (big ? 10 : 1)); break;
    case 'g': case 'G': handled(); setElev(Math.round(deg(S.shot.elev ?? 0)) - (big ? 10 : 1)); break;
    case 'e': case 'E': {
      handled();
      const i = STROKE_ORDER.indexOf(S.shot.stroke ?? 'normal');
      setStroke(STROKE_ORDER[(i + 1) % STROKE_ORDER.length]); break;
    }
    case 'r': case 'R': handled(); replay(); break;
    case 'z': case 'Z': handled(); undo(); break;
  }
});

/** 머리줄 + (온라인 접속 줄) + 샷 선택 줄이 한 화면에 들어오도록 테이블 크기를 맞춘다 */
function fitTable(force = false): void {
  const h = (id: string) => (document.getElementById(id)?.offsetHeight ?? 0);
  const header = document.querySelector<HTMLElement>('.topbar')?.offsetHeight ?? 60;
  const lobby = h('lobby') ? h('lobby') + 8 : 0;
  const reserve = String(header + lobby + h('dock') + 10 + 8 + 14);
  if (reserve === canvas.dataset.reserve && !force) return;
  canvas.dataset.reserve = reserve;
  view.resize();
}
window.addEventListener('resize', () => fitTable(true));
$('menuBtn').addEventListener('click', () => {
  const open = document.body.classList.toggle('menu-open');
  $('menuBtn').textContent = open ? '접기' : '메뉴';
  fitTable();
});

// ---------- 설정 패널 ----------
function slider<T extends object>(container: HTMLElement, obj: T, key: keyof T & string, label: string,
  min: number, max: number, step: number, fmt?: (v: number) => string): { sync: () => void } {
  const rec = obj as Record<string, unknown>;
  const wrap = document.createElement('div');
  wrap.className = 'setting';
  wrap.innerHTML = `<div class="lab"><span>${label}</span><b></b></div><input type="range" min="${min}" max="${max}" step="${step}">`;
  const inp = wrap.querySelector('input') as HTMLInputElement;
  const val = wrap.querySelector('b') as HTMLElement;
  const show = () => { const v = rec[key] as number; val.textContent = fmt ? fmt(v) : String(v); };
  inp.value = String(rec[key]); show();
  inp.addEventListener('input', () => { rec[key] = parseFloat(inp.value); show(); markDirty(); });
  container.appendChild(wrap);
  return { sync: () => { inp.value = String(rec[key]); show(); } };
}

const execBox = $('execSettings');
slider(execBox, cfg, 'errMult', '실행 오차 배율 (0 = 오차 없음)', 0, 3, 0.1, (v) => v.toFixed(1) + 'x');
slider(execBox, cfg, 'skill', '실력 레벨 (오차 배율이 0보다 클 때만 · 1 초보 ~ 10 프로)', 1, 10, 1);
slider(execBox, cfg, 'miscueSens', '미스큐 민감도', 0, 3, 0.1, (v) => v.toFixed(1) + 'x');
$<HTMLInputElement>('noError').addEventListener('change', (e) => { cfg.noError = (e.target as HTMLInputElement).checked; markDirty(); });
slider(execBox, cfg, 'chalkWear', '초크 닳는 속도 (0 = 닳지 않음)', 0, 3, 0.1, (v) => v.toFixed(1) + 'x');
$<HTMLInputElement>('autoChalk').addEventListener('change', (e) => { cfg.autoChalk = (e.target as HTMLInputElement).checked; markDirty(); });

const PHYS: [keyof PhysicsParams, string, number, number, number][] = [
  ['muSlide', '미끄럼 마찰 (공-천)', 0.05, 0.4, 0.01],
  ['muRoll', '구름 마찰 (천 속도, 낮을수록 빠름)', 0.005, 0.03, 0.001],
  ['muSpin', '회전 감쇠 (좌/우)', 0.01, 0.1, 0.002],
  ['eCushion', '쿠션 반발계수 (느릴 때)', 0.5, 0.99, 0.01],
  ['muCushion', '쿠션 마찰 (회전 → 반사각)', 0, 0.4, 0.01],
  ['cushionHeight', '쿠션 접점 높이 (m)', 0.031, 0.045, 0.0005],
  ['eBall', '공-공 반발계수 (느릴 때)', 0.8, 1, 0.01],
  ['eBallDrop', '세게 부딪힐수록 공-공 반발 감소 (1 m/s 당)', 0, 0.04, 0.002],
  ['muBall', '공-공 마찰 · 천천히 미끄러질 때 (스로우)', 0, 0.2, 0.005],
  ['muBallFast', '공-공 마찰 · 빠르게 미끄러질 때', 0, 0.1, 0.005],
  ['squirt', '스쿼트 (사이드 당점 밀림)', 0, 0.06, 0.002],
  ['spinPunch', '끊어치기 회전 보정 (게임용, 1 = 끔)', 0.5, 1, 0.05],
  ['spinLong', '길게 회전 보정 (게임용, 1 = 끔)', 1, 1.5, 0.05],
  ['eCushionDrop', '세게 칠수록 쿠션 반발 감소 (1 m/s 당)', 0, 0.08, 0.005],
  ['swerve', '큐를 살짝 세울 때 휘는 정도 (1 = 이론값)', 0.2, 1, 0.05],
  ['maxSpeed', '힘 100% 속도 (m/s)', 3, 10, 0.1],
  ['powerCurve', '힘 곡선 (0 = 직선, 클수록 센 힘이 완만)', 0, 0.9, 0.01],
];
const physBox = $('physSettings');
const physSliders = PHYS.map(([k, lab, mn, mx, st]) => slider(physBox, params, k, lab, mn, mx, st));
$('physReset').addEventListener('click', () => {
  Object.assign(params, Phys.DEFAULTS);
  params.cushionHeight = Phys.TABLES[S.table].cushionHeight;
  physSliders.forEach((s) => s.sync());
  markDirty();
});

// ---------- 게임 종류 / 테이블 ----------
const gameSel = $<HTMLSelectElement>('gameSel');
const tableSel = $<HTMLSelectElement>('tableSel');
tableSel.innerHTML = (Object.keys(Phys.TABLES) as TableId[])
  .map((id) => `<option value="${id}">${Phys.TABLES[id].label}</option>`).join('');

function applyTable(id: TableId): void {
  const t = Phys.TABLES[id];
  S.table = id;
  Phys.setTable(t);
  params.cushionHeight = t.cushionHeight;
  physSliders.forEach((s) => s.sync());
  tableSel.value = id;
  fitTable(true);
}

/** 게임 종류(및 테이블)를 바꾸고 공을 초구 배치로 되돌린다 */
function showGameInfo(game: GameType): void {
  const spec = Rules.GAMES[game];
  gameSel.value = game;
  $('gameRule').textContent = spec.rule;
  document.title = `당구 시뮬레이터 · ${spec.label}`;
  $('brandSub').textContent = `${spec.label} · 당점 · 두께 · 힘`;
}

function setGame(game: GameType, table: TableId = Rules.GAMES[game].table): void {
  if (S.running) return;
  if (S.mode === 'challenge' && game !== '4b') {
    gameSel.value = S.game;
    banner('15이닝 챌린지는 4구로만 칩니다', 'bad', 1600);
    return;
  }
  if (S.mode === 'online') {   // 온라인: 서버에 요청하고, 바뀐 상태가 오면 반영
    gameSel.value = S.game; tableSel.value = S.table;
    netSetup(game, table, S.target);
    return;
  }
  S.game = game;
  applyTable(table);
  S.balls = initialBalls(game);
  S.trails = null; S.lastShot = null;
  showGameInfo(game);
  if (isLocalMatch()) newGame();
  renderScoreboard(); resetAim();
}

gameSel.addEventListener('change', () => setGame(gameSel.value as GameType));
tableSel.addEventListener('change', () => setGame(S.game, tableSel.value as TableId));

// ---------- 온라인 대전 (같은 와이파이) ----------
// 서버가 샷(오차·미스큐·물리·판정)을 계산해 두 사람에게 똑같이 보낸다.
// 화면은 서버가 준 '샷 직전 배치 + 실제 실행된 샷'으로 공 움직임을 재생하고, 끝나면 서버 결과로 맞춘다.
const NET = {
  client: null as LanClient | null,
  status: 'closed' as 'connecting' | 'open' | 'closed',
  detail: '' as string,
  seat: -1, room: '', urls: [] as string[], seats: [] as SeatInfo[],
  fresh: true,                     // 방에 막 들어옴 → 첫 상태로 화면 전체를 맞춤
  waiting: false,                  // 내 샷을 서버가 계산 중
  params: Match.tableParams('large'),
  outcome: null as ShotOutcome | null,
  pending: null as { state: MatchState; seats: SeatInfo[] } | null,
  aimSent: 0, aimTimer: 0,
};
const esc = (t: string) => t.replace(/[&<>"']/g, (c) => `&#${c.charCodeAt(0)};`);
/** 온라인에서는 모든 화면이 같은 물리값(서버 기본값)으로 재생해야 결과가 맞는다 */
/** 실행 오차 설정: 대전(2인·온라인)은 경기에서 정한 실력으로 두 사람 똑같이, 연습은 내 설정 */
function shotCfg(): ExecConfig { return isMatch() ? Match.matchCfg(cfg.autoChalk) : cfg; }
function simParams(): PhysicsParams { return S.mode === 'online' ? NET.params : params; }
const myTurnOnline = (): boolean =>
  NET.status === 'open' && NET.seat >= 0 && NET.seat === S.turn && !S.gameOver && !NET.waiting && S.phase === 'play';
/** 지금 조준·당점·힘을 바꿀 수 있는가 */
function canControl(): boolean {
  if (S.running || (isMatch() && S.phase !== 'play')) return false;
  return S.mode !== 'online' || myTurnOnline();
}

function netJoin(): void {
  const name = $<HTMLInputElement>('netName').value.trim().slice(0, 16);
  const room = $<HTMLInputElement>('netRoom').value.trim().slice(0, 20) || '1';
  if (!name) { banner('이름을 입력하세요', 'bad', 1500); $('netName').focus(); return; }
  localStorage.setItem('billiards.netName', name);
  localStorage.setItem('billiards.netRoom', room);
  NET.client ??= new LanClient({ onMessage: netMessage, onStatus: netStatus });
  NET.fresh = true; NET.waiting = false; NET.seat = -1;
  NET.client.connect(room, name);
}

function netLeave(): void {
  NET.client?.disconnect();
  NET.status = 'closed'; NET.detail = ''; NET.seat = -1; NET.seats = []; NET.waiting = false;
  NET.pending = null; NET.outcome = null;
  updateLobby(); renderScoreboard(); updateButtons();
}

function netStatus(status: 'connecting' | 'open' | 'closed', detail?: string): void {
  NET.status = status; NET.detail = detail ?? '';
  if (status !== 'open') { NET.waiting = false; }
  if (status === 'connecting' && detail) NET.fresh = true;   // 다시 붙으면 서버 상태로 새로 맞춤
  updateLobby(); updateButtons();
}

function netSetup(game: GameType, table: TableId, target: number): void {
  if (NET.status !== 'open' || NET.seat < 0) { banner('접속한 플레이어만 바꿀 수 있습니다', 'bad', 1500); return; }
  NET.client?.send({ t: 'setup', game, table, target });
}

function netShoot(): void {
  if (!canControl()) {
    if (NET.status === 'open' && NET.seat >= 0 && S.turn !== NET.seat) banner('상대 차례입니다', 'bad', 1200);
    return;
  }
  NET.waiting = true;
  clearTimeout(NET.aimTimer);
  NET.client?.send({ t: 'shot', shot: { ...S.shot }, autoChalk: cfg.autoChalk });
  updateButtons(); updateLobby();
}

/** 내 차례일 때 조준을 상대 화면에 보여준다 (초당 최대 ~12회) */
function netSendAim(): void {
  if (S.mode !== 'online' || !myTurnOnline()) return;
  const send = () => { NET.aimSent = performance.now(); NET.client?.send({ t: 'aim', shot: { ...S.shot } }); };
  clearTimeout(NET.aimTimer);
  const wait = 80 - (performance.now() - NET.aimSent);
  if (wait <= 0) send(); else NET.aimTimer = window.setTimeout(send, wait);
}

function netMessage(m: ServerMsg): void {
  if (S.mode !== 'online') return;
  switch (m.t) {
    case 'welcome':
      NET.seat = m.seat; NET.room = m.room; NET.urls = m.urls;
      break;
    case 'state':
      if (S.running) { NET.pending = { state: m.state, seats: m.seats }; NET.seats = m.seats; renderScoreboard(); }
      else applyServerState(m.state, m.seats);
      if (m.note && !S.running) banner(m.note, '', 1800);
      break;
    case 'aim':
      if (m.seat === S.turn && m.seat !== NET.seat && !S.running) {
        S.shot = { ...m.shot };
        syncThickFromAim();
        markDirty();
      }
      break;
    case 'shot':
      netPlayShot(m.outcome, m.state, m.seats);
      break;
    case 'error':
      NET.waiting = false;
      banner(m.text, 'bad', 1800);
      updateButtons(); updateLobby();
      break;
  }
  updateLobby();
}

/** 서버 상태를 화면에 반영 */
function applyServerState(st: MatchState, seats: SeatInfo[]): void {
  const setupChanged = st.game !== S.game || st.table !== S.table;
  const restarted = NET.fresh || setupChanged || st.shotNo < S.shotNo || st.phase !== S.phase || st.first !== S.first;
  NET.fresh = false;
  NET.seats = seats;
  NET.params = Match.tableParams(st.table);
  if (setupChanged) { S.game = st.game; applyTable(st.table); showGameInfo(st.game); }
  const turnChanged = st.turn !== S.turn;
  S.players = st.players.map((p) => ({ ...p }));
  S.turn = st.turn; S.inning = st.inning; S.target = st.target; S.gameOver = st.gameOver;
  S.phase = st.phase;
  S.first = st.first; S.finish = st.finish; S.rpsLast = st.rpsLast;
  S.balls = Phys.cloneBalls(st.balls);
  S.shotNo = st.shotNo;
  if (restarted) {
    S.trails = null; S.lastShot = null; S.mc = null;
    if (st.shotNo === 0) $('log').innerHTML = '';
    resetAim();
  } else if (turnChanged) {
    S.aimLocked = false;
    syncThickFromAim();
  }
  renderScoreboard(); renderTargetButtons(); markDirty(); updateButtons(); updateLobby();
}

/** 서버가 계산한 샷을 재생 */
function netPlayShot(o: ShotOutcome, st: MatchState, seats: SeatInfo[]): void {
  if (S.running) {
    if (S.replaying) { S.running = false; S.replaying = false; S.replayRestore = null; }
    else endRun();   // 앞 샷 재생이 아직 안 끝났으면 바로 마무리
  }
  NET.waiting = false;
  NET.params = Match.tableParams(st.table);
  S.turn = o.seat;
  S.balls = Phys.cloneBalls(o.pre);
  S.shot = { ...o.planned };
  const ray = aimInfo().ri;
  S.cueState = Phys.applyShot(ballById(o.cue), o.executed, simParams());
  S.lastShot = {
    no: o.no, pre: Phys.cloneBalls(o.pre), planned: { ...o.planned }, executed: o.executed,
    miscue: o.miscue, chalkBefore: o.chalkBefore, cue: o.cue, player: o.seat, mode: 'online', ray,
  };
  NET.outcome = o;
  NET.pending = { state: st, seats };
  S.mc = null; S.aimLocked = false;
  if (o.miscue) banner(o.chalkBefore < 0.5 ? '미스큐! (초크 부족)' : '미스큐!', 'bad');
  startRun();
}

/** 재생이 끝나면 서버 결과로 공 위치·점수를 맞춘다 */
function netEndRun(): void {
  const o = NET.outcome, ls = S.lastShot;
  NET.outcome = null;
  if (o && ls) {
    ls.result = o.result;
    logShot(ls, o.result);
  }
  const p = NET.pending;
  NET.pending = null;
  if (p) applyServerState(p.state, p.seats);
  if (o && !S.gameOver) resetShotSettings();   // 앞 사람이 친 설정이 남지 않게
  if (o) banner(o.notice.text, o.notice.cls, o.notice.ms);
  markDirty(); updateButtons();
}

function updateLobby(): void {
  if (S.mode !== 'online') return;
  const st = $('netStatus'), share = $('netShare');
  const join = $<HTMLButtonElement>('netJoin'), leave = $<HTMLButtonElement>('netLeave');
  leave.disabled = NET.status === 'closed';
  join.textContent = NET.status === 'closed' ? '접속' : '다시 접속';
  if (NET.status === 'closed') {
    st.innerHTML = NET.detail
      ? `<span style="color:var(--bad)">${esc(NET.detail)}</span> — 서버(npm run lan)가 켜져 있는지 확인하세요`
      : '이름과 방 번호를 넣고 접속하세요. 상대도 같은 방 번호로 들어오면 시작합니다.';
    share.innerHTML = '';
    return;
  }
  if (NET.status === 'connecting') { st.textContent = NET.detail || '접속 중…'; return; }
  const opp = NET.seat >= 0 ? NET.seats[1 - NET.seat] : undefined;
  let html = `방 <b>${esc(NET.room)}</b> · `;
  if (NET.seat < 0) {
    html += S.phase === 'play' && !S.gameOver && NET.seats.some((s) => !s.connected)
      ? '<b>관전 중</b> <span class="muted">(경기 중인 빈 자리는 원래 플레이어만 같은 이름으로 돌아올 수 있습니다)</span>'
      : '자리가 다 차서 <b>관전 중</b>';
  }
  else {
    html += `${DOT(S.players[NET.seat]?.ball ?? 'white')} ${NET.seat + 1}번 자리`;
    html += opp?.connected ? ` · 상대 <b>${esc(opp.name)}</b>` : ' · <span style="color:var(--warn)">상대를 기다리는 중…</span>';
  }
  html += '<br>';
  if (S.phase === 'ready') html += '시작 전 — 다마수를 정하고 [준비]를 누르세요';
  else if (S.gameOver) html += '게임 종료 — [새 게임]으로 다시 시작';
  else if (NET.waiting) html += '서버가 샷을 계산 중…';
  else if (S.turn === NET.seat) html += '<b style="color:var(--good)">내 차례</b>';
  else html += `${esc(S.players[S.turn]?.name ?? '')} 차례 <span class="muted">(조준이 실시간으로 보입니다)</span>`;
  st.innerHTML = html;
  const here = `${location.protocol}//${location.host}`;
  const urls = NET.urls.length ? NET.urls : [here];
  share.innerHTML = `상대 기기 주소: ${urls.map((u) => `<code>${esc(u)}</code>`).join(' 또는 ')} → [온라인 대전] → 방 <b>${esc(NET.room)}</b>`;
  fitTable();
}

$<HTMLInputElement>('netName').value = localStorage.getItem('billiards.netName') ?? '';
$<HTMLInputElement>('netRoom').value = localStorage.getItem('billiards.netRoom') ?? '1';
$('netJoin').addEventListener('click', netJoin);
$('netLeave').addEventListener('click', netLeave);
for (const id of ['netName', 'netRoom']) {
  $(id).addEventListener('keydown', (e) => { if ((e as KeyboardEvent).key === 'Enter') netJoin(); });
}

// ---------- 시작 전: 다마수 선택 · 준비 ----------
// 로컬 2인: 두 사람 다마수를 정하고 [시작]. 온라인: 각자 자기 다마수를 정하고 [준비] → 둘 다 준비되면 서버가 시작.
function renderPrep(): void {
  const box = $('prep');
  const online = S.mode === 'online';
  const show = isMatch() && S.phase === 'ready' && (!online || NET.status === 'open');
  box.hidden = !show;
  if (!show) return;
  const solo = S.mode === 'challenge';
  box.classList.toggle('solo', solo);
  $('prepGame').textContent = `${Rules.GAMES[S.game].label} · ${Phys.TABLES[S.table].label.split(' ')[0]}`;
  const decided = S.first >= 0;
  box.querySelectorAll<HTMLElement>('.prep-row').forEach((row) => {
    const i = Number(row.dataset.seat);
    const p = S.players[i];
    const mine = online && i === NET.seat;
    const canPick = !online || mine;
    (row.querySelector('.pwho .dot') as HTMLElement).className = `dot ${p.ball}`;
    (row.querySelector('.pname') as HTMLElement).innerHTML = esc(p.name) + (mine ? ' <span class="me">(나)</span>' : '');
    const inp = row.querySelector('.ptarget') as HTMLInputElement;
    if (document.activeElement !== inp) inp.value = String(p.target);
    inp.disabled = online ? !(mine && !p.ready) : false;
    // 가위바위보: 둘 다 낼 때까지 무엇을 냈는지는 안 보인다
    const rps = row.querySelector('.prps') as HTMLElement;
    rps.innerHTML = decided
      ? (S.first === i ? '<span class="first">선</span>' : '<span class="muted">후</span>')
      : p.picked ? '<span class="rps-done">냈음 ✓</span>'
      : canPick ? (['scissors', 'rock', 'paper'] as Rps[]).map((k) =>
          `<button data-rps="${k}" title="${Match.RPS_LABEL[k]}">${Match.RPS_ICON[k]}</button>`).join('')
      : '<span class="muted">고르는 중…</span>';
    const btn = row.querySelector('.pready') as HTMLButtonElement;
    btn.hidden = !mine;
    btn.textContent = p.ready ? '준비 취소' : '준비';
    btn.classList.toggle('active', p.ready);
    const st = row.querySelector('.pstate') as HTMLElement;
    st.className = 'pstate' + (p.ready ? ' ok' : '');
    st.textContent = !online ? '' : p.ready ? '준비 완료' : mine ? '' : NET.seats[i]?.connected ? '준비 중…' : '접속 기다리는 중';
  });
  const fin = $('prepFinish');
  fin.hidden = S.game !== '4b' || solo;
  const sel = $<HTMLSelectElement>('finishSel');
  if (document.activeElement !== sel) sel.value = String(S.finish);
  sel.disabled = online && NET.seat < 0;
  const r = S.rpsLast;
  $('rpsResult').innerHTML = r
    ? `${Match.RPS_ICON[r[0]]} ${Match.RPS_LABEL[r[0]]} vs ${Match.RPS_ICON[r[1]]} ${Match.RPS_LABEL[r[1]]} — ` +
      (decided ? `<span style="color:var(--good)">${esc(S.players[S.first].name)} 선</span>` : '비김, 다시!')
    : '';
  const start = $<HTMLButtonElement>('prepStart');
  start.hidden = online;
  start.disabled = !decided;
  $('prepNote').textContent = solo
    ? `다마수를 정하고 시작하세요 — ${Match.CHALLENGE_INNINGS}이닝 안에 다마수 + 마무리 쓰리쿠션 1개 · 이닝마다 흰공·노란공을 번갈아 칩니다`
    : !decided
    ? (online && NET.seat < 0 ? '두 플레이어가 가위바위보로 선을 정하는 중입니다 (관전)' : '가위바위보로 선을 정하세요 — 이긴 사람이 흰공으로 먼저 칩니다')
    : !online ? '다마수를 정하고 시작하세요'
    : NET.seat < 0 ? '두 플레이어가 준비 중입니다 (관전)'
    : '두 사람이 모두 [준비]를 누르면 시작합니다';
}

/** 가위바위보 버튼 (로컬: 두 사람이 한 화면에서 차례로, 온라인: 내 것만 서버로) */
$('prep').addEventListener('click', (e) => {
  const b = (e.target as HTMLElement).closest<HTMLButtonElement>('[data-rps]');
  if (!b || S.phase !== 'ready' || S.first >= 0) return;
  const pick = b.dataset.rps as Rps;
  const i = Number(b.closest<HTMLElement>('.prep-row')!.dataset.seat);
  if (S.mode === 'online') { if (i === NET.seat) NET.client?.send({ t: 'rps', pick }); return; }
  localPicks[i] = pick;
  S.players[i].picked = true;
  const [a, c] = localPicks;
  if (a && c) {
    localPicks = [null, null];
    const n = Match.applyRps(S, [a, c]);
    banner(n.text, n.cls, n.ms);
    resetAim();
  }
  renderScoreboard(); updateButtons();
});
$<HTMLSelectElement>('finishSel').addEventListener('change', (e) => {
  const n = Match.clampFinish(Number((e.target as HTMLSelectElement).value));
  if (S.mode === 'online') { NET.client?.send({ t: 'finish', n }); return; }
  S.finish = n;
  renderScoreboard();
});

function prepTargetOf(row: Element): number {
  return Match.clampTarget(parseInt((row.querySelector('.ptarget') as HTMLInputElement).value, 10));
}
$('prep').querySelectorAll<HTMLElement>('.prep-row').forEach((row) => {
  const i = Number(row.dataset.seat);
  const inp = row.querySelector('.ptarget') as HTMLInputElement;
  inp.addEventListener('change', () => {
    const v = prepTargetOf(row);
    inp.value = String(v);
    if (S.mode === 'online') { NET.client?.send({ t: 'prep', target: v, ready: false }); return; }
    S.players[i].target = v;
    renderScoreboard();
  });
  inp.addEventListener('keydown', (e) => { if (e.key === 'Enter') inp.blur(); });
  (row.querySelector('.pready') as HTMLButtonElement).addEventListener('click', () => {
    if (S.mode !== 'online' || i !== NET.seat) return;
    NET.client?.send({ t: 'prep', target: prepTargetOf(row), ready: !S.players[i].ready });
  });
});
$('prepStart').addEventListener('click', () => {
  if (!isLocalMatch() || S.phase !== 'ready') return;
  if (S.first < 0) { banner('가위바위보로 선을 정하세요', 'bad', 1400); return; }
  $('prep').querySelectorAll('.prep-row').forEach((row, i) => { S.players[i].target = prepTargetOf(row); });
  S.phase = 'play';
  if (S.mode === 'challenge') {
    banner(`챌린지 시작! ${S.players[0].target}점 + 쓰리쿠션 1개 · ${Match.CHALLENGE_INNINGS}이닝`, 'good', 2000);
    renderScoreboard(); markDirty(); updateButtons();
    return;
  }
  banner(`게임 시작! ${S.players[S.first].name} 선 · ${S.players[0].target}점 vs ${S.players[1].target}점`, 'good', 1800);
  renderScoreboard(); markDirty(); updateButtons();
});

// ---------- 시작 ----------
$<HTMLSelectElement>('guide').value = S.guide;
setExplain(S.explain);
setGame('3c');
updateButtons();
updateReadouts();
fitTable();
// 주소에 #online 이 붙어 있으면 바로 온라인 대전 화면으로
if (location.hash === '#online') setMode('online');
requestAnimationFrame(frame);

// 디버그/테스트용 (개발 모드에서만)
if (import.meta.env.DEV) {
  (window as unknown as { __billiards: unknown }).__billiards = { S, NET, params, cfg, shoot, runMonteCarlo, setGame, setMode, Phys, Rules };
}
