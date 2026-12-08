import { defineConfig } from 'vite';
import type { Plugin } from 'vite';
import type { Server } from 'node:http';
import { attachLan } from './server/rooms.ts';

/** 개발 서버(npm run dev / dev:lan)에도 LAN 대전 WebSocket(/lan)을 붙인다 */
function lanPlugin(): Plugin {
  return {
    name: 'billiards-lan',
    configureServer(server) {
      if (server.httpServer) attachLan(server.httpServer as Server);
    },
  };
}

export default defineConfig({
  plugins: [lanPlugin()],
});
