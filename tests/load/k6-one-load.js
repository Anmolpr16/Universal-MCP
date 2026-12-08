import http from 'k6/http';
import { check, sleep } from 'k6';

/**
 * MARCO-POLIT Platform Staged Load & Capacity Verification Script (Grafana k6)
 *
 * NOTE: Executing the 10,000 - 100,000 VU profiles requires a distributed k6 runner
 * and multi-node PostgreSQL + Redis + horizontally scaled stateless MARCO-POLIT API cluster.
 * Usage example (smoke):
 *   k6 run -e BASE_URL=https://staging.one.example -e PROFILE=smoke tests/load/k6-one-load.js
 */

const PROFILE = __ENV.PROFILE || 'smoke';
const BASE_URL = __ENV.BASE_URL || 'http://127.0.0.1:3000';

const STAGE_PROFILES = {
  smoke: [
    { duration: '30s', target: 10 },
    { duration: '30s', target: 0 },
  ],
  baseline: [
    { duration: '1m', target: 100 },
    { duration: '3m', target: 100 },
    { duration: '30s', target: 0 },
  ],
  progressive_100k: [
    { duration: '2m', target: 100 },
    { duration: '2m', target: 500 },
    { duration: '3m', target: 1000 },
    { duration: '5m', target: 10000 },
    { duration: '5m', target: 50000 },
    { duration: '10m', target: 100000 },
    { duration: '3m', target: 0 },
  ],
  spike: [
    { duration: '30s', target: 200 },
    { duration: '30s', target: 5000 },
    { duration: '2m', target: 5000 },
    { duration: '1m', target: 200 },
  ],
  soak: [
    { duration: '2m', target: 1000 },
    { duration: '2h', target: 1000 },
    { duration: '2m', target: 0 },
  ],
};

export const options = {
  stages: STAGE_PROFILES[PROFILE] || STAGE_PROFILES.smoke,
  thresholds: {
    http_req_failed: ['rate<0.01'],
    http_req_duration: ['p(95)<300', 'p(99)<600'],
  },
};

export default function () {
  const health = http.get(`${BASE_URL}/api/v1/health`);
  check(health, { 'health status 200': (r) => r.status === 200 });

  const sessionCheck = http.get(`${BASE_URL}/api/v1/auth/session`);
  check(sessionCheck, { 'session check 200': (r) => r.status === 200 });

  if (__ENV.TENANT_PAT && __ENV.TENANT_WORKSPACE_ID) {
    const tools = http.get(
      `${BASE_URL}/api/v1/workspaces/${__ENV.TENANT_WORKSPACE_ID}/tools`,
      {
        headers: { Authorization: `Bearer ${__ENV.TENANT_PAT}` },
      }
    );
    check(tools, {
      'tenant tools 200 or controlled 429': (r) => r.status === 200 || r.status === 429,
    });
  }

  sleep(0.5);
}
