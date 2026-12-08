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

interface StageResult {
  stage: string;
  concurrency: number;
  totalRequests: number;
  durationMs: number;
  rps: number;
  status2xx: number;
  status429: number;
  status5xx: number;
  errorRatePercent: number;
  latencyMs: {
    p50: number;
    p95: number;
    p99: number;
    max: number;
  };
  memoryRssMb: number;
  heapUsedMb: number;
}

async function runStage(
  baseUrl: string,
  tokens: Array<{ wsId: string; pat: string }>,
  stageName: string,
  concurrency: number,
  totalRequests: number
): Promise<StageResult> {
  const latencies: number[] = [];
  let status2xx = 0;
  let status429 = 0;
  let status5xx = 0;
  let issued = 0;

  const startWall = Date.now();

  async function worker(workerId: number) {
    const tenant = tokens[workerId % tokens.length];
    while (true) {
      const idx = issued++;
      if (idx >= totalRequests) break;
      const t0 = performance.now();
      const res = await fetch(`${baseUrl}/api/v1/workspaces/${tenant.wsId}/tools/execute`, {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          Authorization: `Bearer ${tenant.pat}`,
        },
        body: JSON.stringify({
          toolName: 'docs.list',
          input: { query: `load-${workerId}-${crypto.randomBytes(2).toString('hex')}` },
        }),
      });
      const dt = performance.now() - t0;
      latencies.push(dt);
      if (res.status >= 200 && res.status < 300) status2xx += 1;
      else if (res.status === 429) status429 += 1;
      else if (res.status >= 500) status5xx += 1;
      await res.arrayBuffer();
    }
  }

  await Promise.all(Array.from({ length: concurrency }, (_, w) => worker(w)));
  const durationMs = Date.now() - startWall;
  const mem = process.memoryUsage();

  return {
    stage: stageName,
    concurrency,
    totalRequests,
    durationMs,
    rps: Number(((totalRequests / durationMs) * 1000).toFixed(2)),
    status2xx,
    status429,
    status5xx,
    errorRatePercent: Number((((totalRequests - status2xx) / totalRequests) * 100).toFixed(2)),
    latencyMs: {
      p50: percentile(latencies, 50),
      p95: percentile(latencies, 95),
      p99: percentile(latencies, 99),
      max: percentile(latencies, 100),
    },
    memoryRssMb: Number((mem.rss / 1024 / 1024).toFixed(2)),
    heapUsedMb: Number((mem.heapUsed / 1024 / 1024).toFixed(2)),
  };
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
    // Seed 4 test tenants
    const tokens: Array<{ wsId: string; pat: string }> = [];
    for (let i = 0; i < 4; i++) {
      const regRes = await fetch(`${baseUrl}/api/v1/auth/register`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', 'X-Requested-With': 'MARCO-POLIT-Web' },
        body: JSON.stringify({
          email: `progressive-load-${i}@marco-polit.test`,
          displayName: `Load Tenant ${i}`,
          password: 'LoadTestPassword#2026',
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
        body: JSON.stringify({ name: `PAT-${i}`, scopes: ['mcp:use', 'tools:execute'] }),
      });
      const patJson = (await patRes.json()) as { plaintextToken: string };
      tokens.push({ wsId, pat: patJson.plaintextToken });
    }

    // Progressive stages: Stage 1 (Low: 10 conc, 100 req), Stage 2 (Med: 25 conc, 250 req), Stage 3 (High: 50 conc, 500 req)
    const stage1 = await runStage(baseUrl, tokens, 'Stage 1 — Baseline Low Load', 10, 100);
    const stage2 = await runStage(baseUrl, tokens, 'Stage 2 — Moderate Concurrency', 25, 250);
    const stage3 = await runStage(baseUrl, tokens, 'Stage 3 — Peak Concurrency Stress', 50, 500);

    const report = {
      benchmark: 'progressive-load-test',
      timestamp: new Date().toISOString(),
      nodeVersion: process.version,
      stages: [stage1, stage2, stage3],
    };

    console.log(JSON.stringify(report, null, 2));
  } finally {
    await new Promise<void>((resolve) => server.close(() => resolve()));
    db.close();
  }
}

main().catch((err) => {
  console.error(err);
  process.exit(1);
});
