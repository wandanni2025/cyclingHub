/**
 * 本地开发服务器 — 包装 SCF handler 为 HTTP 服务
 *
 * 用法：npx tsx api/local-dev-server.ts
 * 或：  npm run dev:scf
 *
 * 将 api/oauth-token.ts 的腾讯云 SCF handler 暴露为本地 HTTP 接口，
 * 方便前端开发调试，无需部署到腾讯云。
 *
 * 自动加载项目根目录 .env 中的环境变量。
 */

import http from 'node:http';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

// ── 加载 .env ──────────────────────────────────────────
const __dirname = path.dirname(fileURLToPath(import.meta.url));
const envPath = path.resolve(__dirname, '..', '.env');
if (fs.existsSync(envPath)) {
  const content = fs.readFileSync(envPath, 'utf-8');
  for (const line of content.split('\n')) {
    const trimmed = line.trim();
    if (!trimmed || trimmed.startsWith('#')) continue;
    const eqIndex = trimmed.indexOf('=');
    if (eqIndex === -1) continue;
    const key = trimmed.slice(0, eqIndex).trim();
    const value = trimmed.slice(eqIndex + 1).trim();
    // 只注入 SCF 需要的服务端变量，跳过 VITE_ 前缀变量
    if (!key.startsWith('VITE_') && !process.env[key]) {
      process.env[key] = value;
    }
  }
  console.log('[local-dev] Loaded .env from', envPath);
}

// ── 动态导入 SCF handler ──────────────────────────────
// tsx 支持直接运行 TS 文件
const PORT = Number(process.env.SCF_LOCAL_PORT) || 9000;

async function main() {
  // 用 tsx 的动态 import 来加载 TS handler
  const mod = await import('./oauth-token.ts');
  const handler = mod.main_handler || mod.default?.main_handler;

  if (typeof handler !== 'function') {
    console.error('[local-dev] Error: cannot find main_handler in oauth-token.ts');
    process.exit(1);
  }

  const server = http.createServer(async (req, res) => {
    // 将 Node.js IncomingMessage → SCF APIGatewayEvent
    let body = '';
    for await (const chunk of req) {
      body += chunk;
    }

    const event = {
      httpMethod: req.method || 'GET',
      headers: Object.fromEntries(
        Object.entries(req.headers).map(([k, v]) => [k, String(v)])
      ) as Record<string, string>,
      body: body || null,
      path: req.url || '/',
    };

    try {
      const result = await handler(event, {
        requestContext: { requestId: `local-${Date.now()}` },
      });

      res.writeHead(result.statusCode, result.headers);
      res.end(result.body);
    } catch (err: any) {
      console.error('[local-dev] Handler error:', err);
      res.writeHead(500, { 'Content-Type': 'application/json' });
      res.end(JSON.stringify({ error: err.message || 'Internal error' }));
    }
  });

  server.listen(PORT, () => {
    console.log(`\n[local-dev] 🚀 SCF local dev server running at http://localhost:${PORT}`);
    console.log(`[local-dev]    POST /  →  OAuth token exchange proxy`);
    console.log(`[local-dev]    CORS headers included`);
    console.log(`[local-dev]    Press Ctrl+C to stop\n`);

    // 快速自检
    fetch(`http://localhost:${PORT}`, { method: 'OPTIONS' })
      .then((r) => {
        if (r.status === 204) {
          console.log('[local-dev] ✅ CORS preflight check passed');
        } else {
          console.warn('[local-dev] ⚠️  CORS preflight returned status', r.status);
        }
      })
      .catch(() => console.warn('[local-dev] ⚠️  Self-check failed'));
  });
}

main().catch((err) => {
  console.error('[local-dev] Fatal:', err);
  process.exit(1);
});