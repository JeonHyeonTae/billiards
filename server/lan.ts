/*
 * 같은 와이파이 1:1 대전 서버.
 *   npm run lan   → 게임을 빌드하고 이 서버를 켠다 (기본 포트 8080, PORT 환경변수로 변경)
 * dist/ 의 게임 파일을 제공하고, /lan 경로로 대전용 WebSocket 을 연다.
 */
import { createServer } from 'node:http';
import { readFile, stat } from 'node:fs/promises';
import { extname, join, normalize, resolve, sep } from 'node:path';
import { fileURLToPath } from 'node:url';
import { attachLan, lanUrls } from './rooms.ts';

const PORT = Number(process.env.PORT) || 8080;
const DIST = resolve(fileURLToPath(new URL('../dist', import.meta.url)));

const TYPES: Record<string, string> = {
  '.html': 'text/html; charset=utf-8', '.js': 'text/javascript; charset=utf-8', '.css': 'text/css; charset=utf-8',
  '.svg': 'image/svg+xml', '.png': 'image/png', '.ico': 'image/x-icon', '.json': 'application/json', '.map': 'application/json',
};

const server = createServer(async (req, res) => {
  try {
    const url = new URL(req.url ?? '/', 'http://x');
    let path = normalize(join(DIST, decodeURIComponent(url.pathname)));
    if (path !== DIST && !path.startsWith(DIST + sep)) { res.writeHead(403).end(); return; }
    const st = await stat(path).catch(() => null);
    if (!st || st.isDirectory()) path = join(DIST, 'index.html');
    const body = await readFile(path);
    res.writeHead(200, { 'Content-Type': TYPES[extname(path)] ?? 'application/octet-stream', 'Cache-Control': 'no-cache' });
    res.end(body);
  } catch {
    res.writeHead(404, { 'Content-Type': 'text/plain; charset=utf-8' }).end('dist 폴더가 없습니다. npm run lan 으로 빌드 후 실행하세요.');
  }
});

attachLan(server);

server.listen(PORT, '0.0.0.0', () => {
  console.log('\n당구 LAN 대전 서버가 켜졌습니다.');
  console.log(`  이 컴퓨터:        http://localhost:${PORT}`);
  const urls = lanUrls(PORT);
  if (urls.length) {
    console.log('  같은 와이파이 기기:');
    for (const u of urls) console.log(`                    ${u}`);
  } else {
    console.log('  (네트워크 주소를 찾지 못했습니다. 와이파이 연결을 확인하세요)');
  }
  console.log('\n두 사람 모두 위 주소로 접속한 뒤, 화면 위쪽 [온라인 대전]에서 같은 방 번호로 들어오세요.');
  console.log('끄려면 Ctrl+C\n');
});
