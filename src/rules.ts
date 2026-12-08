/*
 * 게임 규칙: 3쿠션 / 3구 / 4구
 * 물리 이벤트 목록과 수구를 받아 득점·파울을 판정한다 (DOM 의존 없음).
 */
import type { BallId, PhysEvent, TableId } from './physics.ts';

export type GameType = '3c' | '3b' | '4b';

/** 실패 원인 분류 (몬테카를로 집계용) */
export type ResultKind = 'score' | 'noHit' | 'oneHit' | 'fewCush' | 'foul';

export interface Evaluation {
  scored: boolean;
  foul: boolean;
  kind: ResultKind;
  hits: BallId[];          // 수구가 맞힌 순서 (중복 제외)
  firstBall: BallId | null;
  cushions: number;        // 3쿠션: 2적구 전 쿠션 수
  totalCushions: number;
  reason: string;
}

export interface GameSpec {
  label: string;
  short: string;
  table: TableId;            // 기본 테이블
  balls: BallId[];           // 테이블 위 공
  cueBalls: [BallId, BallId]; // 플레이어 1, 2 의 수구
  foulPenalty: number;       // 파울 시 감점
  rule: string;              // 화면 표시용 규칙 요약
}

export const GAMES: Record<GameType, GameSpec> = {
  '3c': {
    label: '3쿠션', short: '3쿠션', table: 'large',
    balls: ['white', 'yellow', 'red'], cueBalls: ['white', 'yellow'], foulPenalty: 0,
    rule: '2적구에 맞기 전까지 수구가 쿠션 3번 이상',
  },
  '3b': {
    label: '3구', short: '3구', table: 'medium',
    balls: ['white', 'yellow', 'red'], cueBalls: ['white', 'yellow'], foulPenalty: 0,
    rule: '수구로 나머지 두 공을 모두 맞히면 득점 (쿠션 조건 없음)',
  },
  '4b': {
    label: '4구', short: '4구', table: 'medium',
    balls: ['white', 'yellow', 'red', 'red2'], cueBalls: ['white', 'yellow'], foulPenalty: 1,
    rule: '빨간공 2개를 모두 맞히면 득점 · 상대 수구를 맞히면 파울(−1점)',
  },
};

export const NAMES: Record<BallId, string> = { white: '흰공', yellow: '노란공', red: '빨간공', red2: '빨간공2' };

/** 수구가 맞힌 공 순서와 각 시점까지의 쿠션 수 */
function trace(events: readonly PhysEvent[], cueId: BallId) {
  const hits: BallId[] = [];
  const cushionsBefore: number[] = [];
  let cushions = 0;
  for (const e of events) {
    if (e.type === 'cushion') {
      if (e.ball === cueId) cushions++;
    } else if (e.type === 'ball' && (e.a === cueId || e.b === cueId)) {
      const other = e.a === cueId ? e.b : e.a;
      if (!hits.includes(other)) { hits.push(other); cushionsBefore.push(cushions); }
    }
  }
  return { hits, cushionsBefore, total: cushions };
}

/**
 * finish = 4구 마무리 쓰리쿠션 중 (다마수를 다 친 뒤):
 * 빨간공 2개를 맞히되 두 번째 빨간공 전에 수구가 쿠션 3번 이상. 상대 공을 맞히면 실패(파울).
 */
export function evaluate(game: GameType, events: readonly PhysEvent[], cueId: BallId, finish = false): Evaluation {
  const { hits, cushionsBefore, total } = trace(events, cueId);
  const base = { hits, firstBall: hits[0] ?? null, totalCushions: total, foul: false };

  // 큐가 수구에 두 번 닿으면 (투터치·푸시) 모든 게임에서 파울
  if (events.some((e) => e.type === 'push' && e.ball === cueId))
    return { ...base, scored: false, foul: true, kind: 'foul', cushions: total, reason: '파울: 투터치 (큐가 수구에 두 번 닿음)' };

  if (game === '4b') {
    const opp = GAMES['4b'].cueBalls.find((id) => id !== cueId)!;
    const reds = hits.filter((id) => id === 'red' || id === 'red2').length;
    const cushions = cushionsBefore[hits.length - 1] ?? total;
    if (hits.includes(opp))
      return { ...base, scored: false, foul: true, kind: 'foul', cushions, reason: `파울: 상대 공(${NAMES[opp]}) 맞음` };
    if (finish) {
      if (reds < 2)
        return { ...base, scored: false, kind: reds ? 'oneHit' : 'noHit', cushions, reason: `쓰리쿠션 실패 (빨간공 ${reds ? '1개만' : '못'} 맞힘)` };
      const at = cushionsBefore[1];   // 상대 공이 없으니 hits 는 빨간공뿐 → [1] = 두 번째 빨간공
      return at >= 3
        ? { ...base, scored: true, kind: 'score', cushions: at, reason: `쓰리쿠션 성공 (쿠션 ${at})` }
        : { ...base, scored: false, kind: 'fewCush', cushions: at, reason: `쓰리쿠션 실패 (두 번째 빨간공 전 쿠션 ${at})` };
    }
    if (reds === 2) return { ...base, scored: true, kind: 'score', cushions, reason: '득점 (빨간공 2개)' };
    if (reds === 0) return { ...base, scored: false, kind: 'noHit', cushions, reason: '빨간공을 하나도 맞히지 못함' };
    return { ...base, scored: false, kind: 'oneHit', cushions, reason: '빨간공 1개만 맞음' };
  }

  if (hits.length === 0)
    return { ...base, scored: false, kind: 'noHit', cushions: total, reason: '적구를 하나도 맞히지 못함' };
  if (hits.length === 1)
    return { ...base, scored: false, kind: 'oneHit', cushions: total, reason: `2적구 미스 (쿠션 ${total})` };

  const atSecond = cushionsBefore[1];
  if (game === '3b')
    return { ...base, scored: true, kind: 'score', cushions: atSecond, reason: '득점 (두 공 모두 맞음)' };
  if (atSecond >= 3)
    return { ...base, scored: true, kind: 'score', cushions: atSecond, reason: `득점 (2적구 전 쿠션 ${atSecond})` };
  return { ...base, scored: false, kind: 'fewCush', cushions: atSecond, reason: `쿠션 부족 (2적구 전 쿠션 ${atSecond})` };
}

/** 몬테카를로 실패 원인 표시 이름 (게임별로 의미 있는 것만) */
export function kindLabels(game: GameType): [ResultKind, string][] {
  if (game === '4b') return [['noHit', '빨간공 둘 다 미스'], ['oneHit', '빨간공 1개만'], ['foul', '파울 (상대 공·투터치)']];
  if (game === '3b') return [['noHit', '적구 둘 다 미스'], ['oneHit', '2적구 미스'], ['foul', '파울 (투터치)']];
  return [['noHit', '적구 둘 다 미스'], ['oneHit', '2적구 미스'], ['fewCush', '쿠션 부족'], ['foul', '파울 (투터치)']];
}
