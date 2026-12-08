/*
 * 2인 대전 진행 (점수·차례·초크). DOM 의존 없음.
 * 브라우저(로컬 2인)와 LAN 서버(온라인 대전)가 같은 코드로 점수를 매긴다.
 */
import * as Phys from './physics.ts';
import * as Exec from './execution.ts';
import * as Rules from './rules.ts';
import type { Ball, BallId, Shot, PhysicsParams, TableId } from './physics.ts';
import type { ExecConfig } from './execution.ts';
import type { Evaluation, GameType } from './rules.ts';

export interface MatchPlayer {
  name: string;
  ball: BallId;
  score: number;
  run: number;
  high: number;
  chalk: number;
  target: number;    // 다마수 (이 점수를 먼저 내면 승리) — 사람마다 다를 수 있음
  ready: boolean;    // 시작 전 준비 완료
  picked: boolean;   // 가위바위보를 냈는지 (무엇을 냈는지는 둘 다 낼 때까지 비밀)
  fin: number;       // 4구 마무리 쓰리쿠션 성공 수
}

export type Rps = 'rock' | 'paper' | 'scissors';
export const RPS_LABEL: Record<Rps, string> = { rock: '바위', paper: '보', scissors: '가위' };
export const RPS_ICON: Record<Rps, string> = { rock: '✊', paper: '🖐', scissors: '✌' };
export const isRps = (v: unknown): v is Rps => v === 'rock' || v === 'paper' || v === 'scissors';

/** 'ready' = 시작 전 다마수 선택·준비, 'play' = 경기 중 */
export type Phase = 'ready' | 'play';

/** 점수 계산에 필요한 최소 상태 (로컬 게임 상태 S 도 이 모양을 만족한다) */
export interface Scoreboard {
  game: GameType;
  players: MatchPlayer[];
  turn: number;
  inning: number;
  target: number;     // 기본 다마수
  gameOver: boolean;
  phase: Phase;
  first: number;      // 가위바위보로 정한 선 (−1 = 아직)
  finish: number;     // 4구: 다마수를 다 친 뒤 성공해야 하는 쓰리쿠션 수 (0 = 없음)
}

export interface MatchState extends Scoreboard {
  table: TableId;
  balls: Ball[];
  shotNo: number;
  rpsLast: [Rps, Rps] | null;   // 마지막 가위바위보 (둘 다 낸 뒤 공개)
}

export interface Notice { text: string; cls: 'good' | 'bad' | ''; ms: number }

/** 서버가 처리한 샷 결과 (모든 클라이언트에 그대로 전달된다) */
export interface ShotOutcome {
  no: number;
  seat: number;
  cue: BallId;
  pre: Ball[];
  planned: Shot;
  executed: Shot;
  miscue: boolean;
  chalkBefore: number;
  result: Evaluation;
  notice: Notice;
  time: number;      // 시뮬레이션 시간 (s)
}

/** 초구 배치. 호출 전에 Phys.setTable 로 테이블이 맞춰져 있어야 한다 */
export function initialBalls(game: GameType): Ball[] {
  const { L, W } = Phys;
  if (game === '4b') {
    // 4구 초구 배치(근사): 빨간공 = 헤드/풋 스팟, 상대 공 = 풋 스팟 뒤, 내 공 = 헤드 스팟 옆
    return [
      Phys.ball('white', L * 0.25, W / 2 - 0.16),
      Phys.ball('yellow', L * 0.875, W / 2),
      Phys.ball('red', L * 0.75, W / 2),
      Phys.ball('red2', L * 0.25, W / 2),
    ];
  }
  // 3쿠션/3구 초구 배치: 빨간공 = 풋 스팟, 상대 공 = 헤드 스팟, 내 공 = 헤드 스팟 옆
  return [
    Phys.ball('white', L * 0.25, W / 2 - (game === '3c' ? 0.182 : 0.16)),
    Phys.ball('yellow', L * 0.25, W / 2),
    Phys.ball('red', L * 0.75, W / 2),
  ];
}

export function newPlayers(names: [string, string], targets: [number, number]): MatchPlayer[] {
  return names.map((name, i) => ({
    name, ball: i === 0 ? 'white' : 'yellow', score: 0, run: 0, high: 0, chalk: 1, target: targets[i], ready: false,
    picked: false, fin: 0,
  } as MatchPlayer));
}

export const clampFinish = (v: unknown): number =>
  Math.round(Math.max(0, Math.min(5, typeof v === 'number' && Number.isFinite(v) ? v : 1)));

/**
 * 대전에서 쓰는 실행 설정: 조준·힘·당점 오차는 없다 (길을 얼마나 아는지로 승부).
 * 미스큐(당점이 너무 바깥이거나 초크가 닳았을 때)는 남긴다. 각자 화면의 설정은 쓰지 않는다.
 * 자동 초크칠은 초크칠 버튼을 대신 눌러 주는 것뿐이라 허용.
 */
export function matchCfg(autoChalk = false): ExecConfig {
  return { ...Exec.DEFAULTS, errMult: 0, miscueSens: 1, chalkWear: 1, noError: false, autoChalk };
}

/** 새 경기 (준비 단계에서 시작). target 하나면 두 사람 같은 다마수 */
export function newMatch(game: GameType, table: TableId, target: number | [number, number], names: [string, string], finish = 1): MatchState {
  Phys.setTable(Phys.TABLES[table]);
  const targets: [number, number] = typeof target === 'number' ? [target, target] : target;
  return {
    game, table, target: targets[0], balls: initialBalls(game), players: newPlayers(names, targets),
    turn: 0, inning: 1, gameOver: false, shotNo: 0, phase: 'ready', first: -1, finish: clampFinish(finish), rpsLast: null,
  };
}

/** 가위바위보: 0 = 첫 번째 승, 1 = 두 번째 승, −1 = 비김 */
export function rpsWinner(a: Rps, b: Rps): number {
  if (a === b) return -1;
  const beats: Record<Rps, Rps> = { rock: 'scissors', scissors: 'paper', paper: 'rock' };
  return beats[a] === b ? 0 : 1;
}

/** 가위바위보 결과 반영. 이긴 사람이 선 — 흰공(초구 자리)을 잡고 먼저 친다 */
export function applyRps(st: Scoreboard & { rpsLast: [Rps, Rps] | null }, picks: [Rps, Rps]): Notice {
  st.rpsLast = picks;
  for (const p of st.players) p.picked = false;
  const w = rpsWinner(picks[0], picks[1]);
  const shown = `${RPS_ICON[picks[0]]} ${RPS_LABEL[picks[0]]} vs ${RPS_ICON[picks[1]]} ${RPS_LABEL[picks[1]]}`;
  if (w < 0) return { text: `${shown} — 비겼습니다, 다시!`, cls: '', ms: 2200 };
  st.first = w;
  st.turn = w;
  st.players[w].ball = 'white';
  st.players[1 - w].ball = 'yellow';
  return { text: `${shown} — ${st.players[w].name} 선!`, cls: 'good', ms: 2600 };
}

/** 4구 마무리 쓰리쿠션 중인가 (지금 차례인 사람이 다마수를 다 쳤음) */
export function finishing(st: Scoreboard): boolean {
  const p = st.players[st.turn];
  return st.game === '4b' && st.finish > 0 && !!p && p.score >= p.target;
}

/** 15이닝 챌린지: 혼자 4구, 다마수 + 마무리 쓰리쿠션을 정한 이닝 안에. 이닝마다 흰공·노란공을 번갈아 친다 */
export const CHALLENGE_INNINGS = 15;
export const challengeBall = (inning: number): BallId => (inning % 2 === 1 ? 'white' : 'yellow');

/**
 * 챌린지 샷 결과 반영 (혼자 치므로 players[0], turn 0).
 * 득점은 4구와 같고, 쉬는 수구(이번 이닝에 안 치는 흰공·노란공)를 맞히면 파울 −1점.
 * 실패하면 다음 이닝으로 넘어가며 수구를 바꾼다. 마무리 쓰리쿠션까지 성공하면 챌린지 성공.
 */
export function scoreChallenge(st: Scoreboard, res: Evaluation): Notice {
  const p = st.players[0];
  const fin = finishing(st);
  if (res.scored) {
    p.run++; p.high = Math.max(p.high, p.run);
    if (fin) {
      p.fin++;
      if (p.fin >= st.finish) {
        st.gameOver = true;
        return { text: `챌린지 성공! ${st.inning}이닝 만에 ${p.target}점 + 쓰리쿠션`, cls: 'good', ms: 6000 };
      }
      return { text: `쓰리쿠션 성공! ${p.fin}/${st.finish}`, cls: 'good', ms: 2200 };
    }
    p.score++;
    if (p.score >= p.target)
      return { text: `다마 끝! 이제 마무리 쓰리쿠션 ${st.finish}개`, cls: 'good', ms: 2600 };
    return { text: `득점! ${p.score}/${p.target}`, cls: 'good', ms: 1800 };
  }
  p.run = 0;
  const penalty = res.foul && !fin ? Rules.GAMES['4b'].foulPenalty : 0;
  p.score -= penalty;   // 0점 아래로도 내려간다 (그만큼 더 쳐야 함)
  if (st.inning >= CHALLENGE_INNINGS) {
    st.gameOver = true;
    const left = p.score >= p.target ? `쓰리쿠션 ${st.finish - p.fin}개 남음` : `${p.score}/${p.target}점`;
    return { text: `챌린지 실패 — ${CHALLENGE_INNINGS}이닝 끝 (${left})`, cls: 'bad', ms: 6000 };
  }
  st.inning++;
  p.ball = challengeBall(st.inning);
  return { text: `${res.reason}${penalty ? ` (−${penalty}점)` : ''} → ${st.inning}이닝 · ${Rules.NAMES[p.ball]}`, cls: 'bad', ms: 2200 };
}

/** 다마수 범위 */
export const clampTarget = (v: unknown): number =>
  Math.round(Math.max(1, Math.min(100, typeof v === 'number' && Number.isFinite(v) ? v : 10)));

/** 테이블에 맞춘 기본 물리 파라미터 */
export function tableParams(table: TableId): PhysicsParams {
  return { ...Phys.DEFAULTS, cushionHeight: Phys.TABLES[table].cushionHeight };
}

/** 샷 결과로 점수·차례를 갱신하고 화면 알림 문구를 돌려준다 */
export function scoreShot(st: Scoreboard, res: Evaluation): Notice {
  const p = st.players[st.turn];
  const fin = finishing(st);
  if (res.scored) {
    p.run++; p.high = Math.max(p.high, p.run);
    if (fin) {
      p.fin++;
      if (p.fin >= st.finish) {
        st.gameOver = true;
        return { text: `${p.name} 승리! (쓰리쿠션 마무리)`, cls: 'good', ms: 5000 };
      }
      return { text: `쓰리쿠션 성공! ${p.name} ${p.fin}/${st.finish}`, cls: 'good', ms: 2200 };
    }
    p.score++;
    if (p.score >= p.target) {
      if (st.game === '4b' && st.finish > 0)
        return { text: `${p.name} 다마 끝! 이제 쓰리쿠션 ${st.finish}개`, cls: 'good', ms: 2600 };
      st.gameOver = true;
      return { text: `${p.name} 승리! (${p.score}점)`, cls: 'good', ms: 5000 };
    }
    return { text: `득점! ${p.name} ${p.score}점`, cls: 'good', ms: 2200 };
  }
  p.run = 0;
  // 마무리 쓰리쿠션 중 파울은 감점 없이 차례만 넘어간다
  const penalty = res.foul && !fin ? Rules.GAMES[st.game].foulPenalty : 0;
  p.score -= penalty;   // 0점 아래로도 내려간다 (그만큼 더 쳐야 함)
  st.turn = 1 - st.turn;
  if (st.turn === Math.max(0, st.first)) st.inning++;
  return { text: `${res.reason}${penalty ? ` (−${penalty}점)` : ''} → ${st.players[st.turn].name} 차례`, cls: 'bad', ms: 2200 };
}

/**
 * 현재 차례 플레이어의 샷을 끝까지 계산하고 상태를 갱신한다 (서버용).
 * 실행 오차·미스큐·초크·투터치·득점 판정까지 모두 여기서 결정된다.
 */
export function playShot(st: MatchState, shot: Shot, cfg: ExecConfig, params: PhysicsParams): ShotOutcome {
  Phys.setTable(Phys.TABLES[st.table]);
  const seat = st.turn;
  const p = st.players[seat];
  const cue = p.ball;
  const pre = Phys.cloneBalls(st.balls);
  if (cfg.autoChalk) p.chalk = 1;
  const chalkBefore = p.chalk;
  const ex = Exec.sample(shot, cfg, chalkBefore);
  p.chalk = Math.max(0, chalkBefore - Exec.chalkWear(ex.shot, ex.miscue, cfg));
  const bs = Phys.cloneBalls(pre);
  const cueState = Phys.applyShot(bs.find((b) => b.id === cue)!, ex.shot, params);
  const r = Phys.run(bs, params, { maxTime: 40, cue: cueState });
  const result = Rules.evaluate(st.game, r.events, cue, finishing(st));
  if (ex.miscue && !result.foul) { result.scored = false; result.reason = chalkBefore < 0.5 ? '미스큐 (초크 부족)' : '미스큐'; }
  st.balls = bs;
  st.shotNo++;
  const notice = scoreShot(st, result);
  return {
    no: st.shotNo, seat, cue, pre, planned: { ...shot }, executed: ex.shot,
    miscue: ex.miscue, chalkBefore, result, notice, time: r.time,
  };
}
