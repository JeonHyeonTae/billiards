/*
 * LAN 대전 메시지 형식 (브라우저 ↔ 서버, WebSocket JSON)
 */
import type { Shot, TableId } from './physics.ts';
import type { GameType } from './rules.ts';
import type { MatchState, ShotOutcome, Rps } from './match.ts';

export const LAN_PATH = '/lan';

export interface SeatInfo { name: string; connected: boolean }

export type ClientMsg =
  | { t: 'join'; room: string; name: string }
  | { t: 'aim'; shot: Shot }
  | { t: 'shot'; shot: Shot; autoChalk: boolean }     // 대전은 오차 없음 (미스큐만 서버가 정함)
  | { t: 'chalk' }
  | { t: 'prep'; target: number; ready: boolean }    // 시작 전: 내 다마수와 준비 여부
  | { t: 'rps'; pick: Rps }                          // 시작 전: 가위바위보로 선 정하기
  | { t: 'finish'; n: number }                       // 시작 전: 4구 마무리 쓰리쿠션 개수
  | { t: 'setup'; game: GameType; table: TableId; target: number }
  | { t: 'newGame' };

export type ServerMsg =
  | { t: 'welcome'; seat: number; room: string; urls: string[] }
  | { t: 'state'; state: MatchState; seats: SeatInfo[]; note?: string }
  | { t: 'shot'; outcome: ShotOutcome; state: MatchState; seats: SeatInfo[] }
  | { t: 'aim'; seat: number; shot: Shot }
  | { t: 'error'; text: string };
