/*
 * LAN 대전 접속 (브라우저 쪽). 게임을 연 주소의 서버(/lan)로 WebSocket 연결한다.
 */
import { LAN_PATH } from './protocol.ts';
import type { ClientMsg, ServerMsg } from './protocol.ts';

export interface NetHandlers {
  onMessage(m: ServerMsg): void;
  onStatus(status: 'connecting' | 'open' | 'closed', detail?: string): void;
}

export class LanClient {
  private ws: WebSocket | null = null;
  private closedByUser = false;
  private retry = 0;
  private join: { room: string; name: string } | null = null;

  constructor(private readonly h: NetHandlers) {}

  get connected(): boolean { return this.ws?.readyState === WebSocket.OPEN; }

  connect(room: string, name: string): void {
    this.join = { room, name };
    this.closedByUser = false;
    this.retry = 0;
    this.open();
  }

  private open(): void {
    this.ws?.close();
    const proto = location.protocol === 'https:' ? 'wss' : 'ws';
    const ws = new WebSocket(`${proto}://${location.host}${LAN_PATH}`);
    this.ws = ws;
    this.h.onStatus('connecting');
    ws.onopen = () => {
      this.retry = 0;
      this.h.onStatus('open');
      if (this.join) this.send({ t: 'join', ...this.join });
    };
    ws.onmessage = (e) => {
      try { this.h.onMessage(JSON.parse(String(e.data)) as ServerMsg); } catch { /* 잘못된 메시지 무시 */ }
    };
    ws.onclose = () => {
      if (this.ws !== ws) return;
      if (this.closedByUser) { this.h.onStatus('closed'); return; }
      // 와이파이가 잠깐 끊겨도 자동으로 다시 붙는다 (같은 이름이면 같은 자리)
      this.retry++;
      if (this.retry > 8) { this.h.onStatus('closed', '서버에 연결할 수 없습니다'); return; }
      this.h.onStatus('connecting', `다시 연결 중… (${this.retry})`);
      setTimeout(() => { if (!this.closedByUser && this.ws === ws) this.open(); }, Math.min(4000, 500 * this.retry));
    };
  }

  send(m: ClientMsg): void {
    if (this.connected) this.ws!.send(JSON.stringify(m));
  }

  disconnect(): void {
    this.closedByUser = true;
    this.ws?.close();
    this.ws = null;
  }
}
