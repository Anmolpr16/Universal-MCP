import http from 'node:http';
import crypto from 'node:crypto';
import { createApp } from '../../server/app';
import { openDatabase } from '../../server/db';

function percentile(values: number[], p: number): number {
  if (values.length === 0) return 0;
  const sorted = [...values].sort((a, b) => a - b);
  const idx = Math.min(sorted.length - 1, Math.max(0, Math.ceil((p / 100) * sorted.length) - 1));
  return Number(sorted[idx].toFixed(2));
}

async function main() {
  const db = openDatabase(':memory:');
  const app = createApp(db);
  const server = http.createServer(app);
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
  const addr = server.address();
  if (!addr || typeof addr === 'string') throw new Error('Bind failed');
  const baseUrl = `http://127.0.0.1:${addr.port}`;

  try {
    // Seed 2 tenants & get PAT tokens
    const patTokens: Array<{ wsId: string; pat: string }> = [];
    for (let i = 0; i < 2; i++) {
      const regRes = await fetch(`${baseUrl}/api/v1/auth/register`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', 'X-Requested-With': 'MARCO-POLIT-Web' },
        body: JSON.stringify({
          email: `bench-${i}@one.test`,
          displayName: `Bench Tenant ${i}`,
          password: 'BenchPassword#2026',
          useCase: 'developer',
          confirmAdultAge: true,
        }),
      });
      const cookie = (regRes.headers.get('set-cookie') ?? '').split(';')[0];
      const regJson = (await regRes.json()) as { activeWorkspace: { id: string } };
      const wsId = regJson.activeWorkspace.id;

      const patRes = await fetch(`${baseUrl}/api/v1/workspaces/${wsId}/api-keys`, {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          'X-Requested-With': 'MARCO-POLIT-Web',
          Cookie: cookie,
        },
        body: JSON.stringify({ name: 'Bench PAT', scopes: ['mcp:use', 'tools:execute'] }),
      });
      const patJson = (await patRes.json()) as { plaintextToken: string };
      patTokens.push({ wsId, pat: patJson.plaintextToken });
    }

    // Run 300 mixed authenticated requests across 20 concurrent workers
    const totalRequests = 300;
    const concurrency = 20;
    const latencies: number[] = [];
    let status2xx = 0;
    let status429 = 0;
    let status5xx = 0;

    const startWall = Date.now();
    let issued = 0;

    async function worker(workerId: number) {
      const tenant = patTokens[workerId % patTokens.length];
      while (true) {
        const idx = issued++;
        if (idx >= totalRequests) break;
        const t0 = performance.now();
        const res = await fetch(
          `${baseUrl}/api/v1/workspaces/${tenant.wsId}/tools/execute`,
          {
            method: 'POST',
            headers: {
              'Content-Type': 'application/json',
              Authorization: `Bearer ${tenant.pat}`,
            },
            body: JSON.stringify({
              toolName: 'docs.list',
              input: { query: `k-${crypto.randomBytes(2).toString('hex')}` },
            }),
          }
        );
        const dt = performance.now() - t0;
        latencies.push(dt);
        if (res.status >= 200 && res.status < 300) status2xx += 1;
        else if (res.status === 429) status429 += 1;
        else if (res.status >= 500) status5xx += 1;
        await res.arrayBuffer();
      }
    }

    await Promise.all(Array.from({ length: concurrency }, (_, w) => worker(w)));
    const wallMs = Date.now() - startWall;

    console.log(
      JSON.stringify(
        {
          benchmark: 'local-single-node-sqlite-smoke',
          concurrency,
          totalRequests,
          wallMs,
          throughputReqPerSec: Number(((totalRequests / wallMs) * 1000).toFixed(2)),
          status2xx,
          status429,
          status5xx,
          latencyMs: {
            p50: percentile(latencies, 50),
            p95: percentile(latencies, 95),
            p99: percentile(latencies, 99),
            max: percentile(latencies, 100),
          },
        },
        null,
        2
      )
    );
  } finally {
    await new Promise<void>((resolve) => server.close(() => resolve()));
    db.close();
  }
}

main().catch((err) => {
  console.error(err);
  process.exit(1);
});
