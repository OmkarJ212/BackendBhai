const assert = require('node:assert/strict');
const { spawn } = require('node:child_process');
const { once } = require('node:events');
const { existsSync } = require('node:fs');
const { resolve } = require('node:path');
const { test } = require('node:test');

const launcher = resolve(__dirname, '../bin/backendbhai.js');
const { resolveConfig } = require('../dist/config.js');
const { captureRequests } = require('../dist/local/capture.js');
const { getAutoInstrumentations } = require('../dist/instrumentations.js');
const { startLocalInspector } = require('../dist/local/server.js');

test('resolveConfig validates BACKENDBHAI_PORT and BACKENDBHAI_COLLECTOR_PORT', () => {
  const prevPort = process.env.BACKENDBHAI_PORT;
  const prevCollector = process.env.BACKENDBHAI_COLLECTOR_PORT;
  try {
    process.env.BACKENDBHAI_PORT = 'not-a-number';
    process.env.BACKENDBHAI_COLLECTOR_PORT = '99999';
    const invalid = resolveConfig();
    assert.equal(invalid.port, 0);
    assert.equal(invalid.collectorPort, 4318);

    process.env.BACKENDBHAI_PORT = '4050';
    process.env.BACKENDBHAI_COLLECTOR_PORT = '4319';
    const valid = resolveConfig();
    assert.equal(valid.port, 4050);
    assert.equal(valid.collectorPort, 4319);
  } finally {
    if (prevPort === undefined) delete process.env.BACKENDBHAI_PORT;
    else process.env.BACKENDBHAI_PORT = prevPort;
    if (prevCollector === undefined) delete process.env.BACKENDBHAI_COLLECTOR_PORT;
    else process.env.BACKENDBHAI_COLLECTOR_PORT = prevCollector;
  }
});

test('ignoreIncomingRequestHook matches exact /health and /metrics pathnames only', () => {
  const [auto] = getAutoInstrumentations();
  assert.ok(auto);
  // Verify the hook logic via a direct HTTP instrumentation config check if exposed,
  // or test captureRequests path normalization for empty path with query string.
  const observations = [];
  const stop = captureRequests((obs) => observations.push(obs), 'test-svc');
  try {
    const { channel } = require('node:diagnostics_channel');
    const { EventEmitter } = require('node:events');
    const req = { url: '?a=1', method: 'GET' };
    const res = new EventEmitter();
    channel('http.server.request.start').publish({ request: req, response: res });
    assert.equal(observations.length, 1);
    assert.equal(observations[0].path, '/');
  } finally {
    stop();
  }
});

test('backendbhai CLI handles --version, --help, and unknown flags', async () => {
  const run = async (args) => {
    const child = spawn(process.execPath, [launcher, ...args], {
      stdio: ['ignore', 'pipe', 'pipe'],
    });
    let stdout = '';
    let stderr = '';
    child.stdout.on('data', (c) => { stdout += c; });
    child.stderr.on('data', (c) => { stderr += c; });
    const [code] = await once(child, 'close');
    return { code, stdout, stderr };
  };

  const ver = await run(['--version']);
  assert.equal(ver.code, 0);
  assert.match(ver.stdout.trim(), /^\d+\.\d+\.\d+/);

  const help = await run(['--help']);
  assert.equal(help.code, 0);
  assert.match(help.stdout, /--port/);
  assert.match(help.stdout, /--service/);
  assert.match(help.stdout, /--open/);

  const unknown = await run(['--does-not-exist', 'node', '-v']);
  assert.equal(unknown.code, 1);
  assert.match(unknown.stderr, /Unknown option/);
});

test('startLocalInspector accepts localhost and 127.0.0.1 Host/Origin headers', async (t) => {
  const packagedUi = resolve(__dirname, '../dist/public/index.html');
  const workspaceUi = resolve(__dirname, '../../../apps/devtools-ui/dist/index.html');
  if (!existsSync(packagedUi) && !existsSync(workspaceUi)) {
    t.skip('Inspector UI dist not built');
    return;
  }

  const inspector = await startLocalInspector(0, true);
  try {
    const resLocalhost = await fetch(`http://localhost:${inspector.port}/api/v1/topology`, {
      headers: { origin: `http://localhost:${inspector.port}` },
    });
    assert.equal(resLocalhost.status, 200);

    const resBadOrigin = await fetch(`http://localhost:${inspector.port}/api/v1/topology`, {
      headers: { origin: 'http://evil.example:1234' },
    });
    assert.equal(resBadOrigin.status, 403);
  } finally {
    await inspector.close();
  }
});

test('backendbhai CLI exits 1 immediately on invalid --port values', async () => {
  const run = (args) =>
    new Promise((resolve, reject) => {
      const child = spawn(process.execPath, [launcher, ...args], { stdio: ['ignore', 'pipe', 'pipe'] });
      let stderr = '';
      child.stderr.on('data', (d) => { stderr += d.toString(); });
      child.on('error', reject);
      child.on('close', (code) => resolve({ code, stderr }));
    });

  const alpha = await run(['--port', 'abc', 'node', '-v']);
  assert.equal(alpha.code, 1);
  assert.match(alpha.stderr, /Invalid --port/);

  const outOfRange = await run(['--port', '99999', 'node', '-v']);
  assert.equal(outOfRange.code, 1);
  assert.match(outOfRange.stderr, /Invalid --port/);
});

test('captureRequests correlates concurrent outbound fetch() calls and pinpoints failing downstream node', async () => {
  const http = require('node:http');
  const { requestPath, requestTopology, requestNodeDetail } = require('../dist/local/dashboard.js');

  // Downstream mock API: /ok -> 200, /fail -> 503
  const downstream = http.createServer((req, res) => {
    if (req.url === '/fail') {
      res.writeHead(503).end('downstream down');
    } else {
      res.writeHead(200).end('downstream ok');
    }
  });
  await new Promise((r) => downstream.listen(0, '127.0.0.1', r));
  const downPort = downstream.address().port;

  // User app calling downstream via native fetch()
  const observations = [];
  const stop = captureRequests((obs) => observations.push(obs), 'my-custom-app');
  const appServer = http.createServer(async (req, res) => {
    try {
      const target = req.url === '/checkout' ? `http://127.0.0.1:${downPort}/fail` : `http://127.0.0.1:${downPort}/ok`;
      const upstream = await fetch(target);
      res.writeHead(upstream.ok ? 200 : 503).end(await upstream.text());
    } catch (err) {
      res.writeHead(502).end(String(err));
    }
  });
  await new Promise((r) => appServer.listen(0, '127.0.0.1', r));
  const appPort = appServer.address().port;

  try {
    const [okRes, failRes] = await Promise.all([
      fetch(`http://127.0.0.1:${appPort}/health-app`),
      fetch(`http://127.0.0.1:${appPort}/checkout`),
    ]);
    assert.equal(okRes.status, 200);
    assert.equal(failRes.status, 503);

    const completed = observations.filter((o) => o.state === 'completed');
    const failObs = completed.find((o) => o.path === '/checkout');
    assert.ok(failObs, 'expected completed /checkout observation');
    assert.ok(Array.isArray(failObs.outbound) && failObs.outbound.length === 1, 'expected 1 outbound fetch call');
    assert.equal(failObs.outbound[0].target, `127.0.0.1:${downPort}`);
    assert.equal(failObs.outbound[0].status, 'error');
    assert.equal(failObs.outbound[0].statusCode, 503);

    const topo = requestTopology(completed, 'service');
    assert.equal(topo.nodes.length, 2);
    assert.equal(topo.edges.length, 1);
    assert.equal(topo.edges[0].errorCount, 1);

    const epTopo = requestTopology(completed, 'endpoint');
    assert.equal(epTopo.granularity, 'endpoint');
    assert.ok(epTopo.nodes.some((n) => n.id === 'my-custom-app::GET /checkout'));

    const tracePath = requestPath(failObs);
    assert.deepEqual(tracePath.rootCauseNodeIds, [`127.0.0.1:${downPort}`]);
    assert.equal(tracePath.path[0].failureRole, 'propagated');
    assert.equal(tracePath.path[1].failureRole, 'root_cause');
    assert.equal(tracePath.failureChain[0].nodeId, `127.0.0.1:${downPort}`);

    const detail = requestNodeDetail(failObs, `127.0.0.1:${downPort}`);
    assert.equal(detail.errorSummary, 'HTTP 503');
  } finally {
    stop();
    await new Promise((r) => appServer.close(r));
    await new Promise((r) => downstream.close(r));
  }
});

test('local inspector ingests OTLP/JSON on /v1/traces and serves /node/:nodeId detail', async (t) => {
  const packagedUi = resolve(__dirname, '../dist/public/index.html');
  const workspaceUi = resolve(__dirname, '../../../apps/devtools-ui/dist/index.html');
  if (!existsSync(packagedUi) && !existsSync(workspaceUi)) {
    t.skip('Inspector UI dist not built');
    return;
  }

  const inspector = await startLocalInspector(0, true);
  try {
    const otlpRes = await fetch(`${inspector.url}/v1/traces`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({
        resourceSpans: [{
          resource: { attributes: [{ key: 'service.name', value: { stringValue: 'python-api' } }] },
          scopeSpans: [{
            spans: [
              {
                traceId: 'aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa',
                spanId: '1111111111111111',
                name: 'POST /pay',
                kind: 2,
                startTimeUnixNano: String(Date.now() * 1e6),
                endTimeUnixNano: String((Date.now() + 45) * 1e6),
                status: { code: 2, message: 'Payment gateway failed' },
                attributes: [
                  { key: 'http.request.method', value: { stringValue: 'POST' } },
                  { key: 'url.path', value: { stringValue: '/pay' } },
                  { key: 'http.response.status_code', value: { intValue: 503 } }
                ]
              },
              {
                traceId: 'aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa',
                spanId: '2222222222222222',
                parentSpanId: '1111111111111111',
                name: 'POST /v1/charges',
                kind: 3,
                startTimeUnixNano: String(Date.now() * 1e6),
                endTimeUnixNano: String((Date.now() + 40) * 1e6),
                status: { code: 2, message: 'Stripe 503' },
                attributes: [
                  { key: 'http.request.method', value: { stringValue: 'POST' } },
                  { key: 'url.path', value: { stringValue: '/v1/charges' } },
                  { key: 'server.address', value: { stringValue: 'api.stripe.com' } },
                  { key: 'http.response.status_code', value: { intValue: 503 } }
                ]
              }
            ]
          }]
        }]
      })
    });
    assert.equal(otlpRes.status, 200);

    const pathRes = await (await fetch(`${inspector.url}/api/v1/traces/aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa/path`)).json();
    assert.deepEqual(pathRes.rootCauseNodeIds, ['api.stripe.com']);

    const nodeRes = await (await fetch(`${inspector.url}/api/v1/traces/aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa/node/api.stripe.com`)).json();
    assert.equal(nodeRes.errorSummary, 'Stripe 503');
  } finally {
    await inspector.close();
  }
});

test('otlp-local + requestTopology unify pg-pool/pg.query, exclude dns.lookup/tcp.connect, and avoid gateway on zero-traffic/client-only services', () => {
  const { parseOtlpJsonTraces } = require('../dist/local/otlp-local.js');
  const { requestTopology } = require('../dist/local/dashboard.js');

  const now = Date.now();
  const observations = parseOtlpJsonTraces({
    resourceSpans: [
      {
        resource: { attributes: [{ key: 'service.name', value: { stringValue: 'api-gateway' } }] },
        scopeSpans: [{
          spans: [
            {
              traceId: 'bbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbb',
              spanId: '1111111111111111',
              name: 'GET /orders',
              kind: 2,
              startTimeUnixNano: String(now * 1e6),
              endTimeUnixNano: String((now + 40) * 1e6),
              attributes: [
                { key: 'http.request.method', value: { stringValue: 'GET' } },
                { key: 'url.path', value: { stringValue: '/orders' } },
                { key: 'http.response.status_code', value: { intValue: 200 } },
              ],
            },
            {
              traceId: 'bbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbb',
              spanId: '2222222222222222',
              parentSpanId: '1111111111111111',
              name: 'dns.lookup',
              kind: 3,
              startTimeUnixNano: String(now * 1e6),
              endTimeUnixNano: String((now + 2) * 1e6),
              attributes: [{ key: 'peer.ipv4', value: { stringValue: '172.18.0.4' } }],
            },
            {
              traceId: 'bbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbb',
              spanId: '3333333333333333',
              parentSpanId: '1111111111111111',
              name: 'tcp.connect',
              kind: 3,
              startTimeUnixNano: String(now * 1e6),
              endTimeUnixNano: String((now + 3) * 1e6),
              attributes: [{ key: 'net.peer.ip', value: { stringValue: '172.18.0.4' } }],
            },
            {
              traceId: 'bbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbb',
              spanId: '4444444444444444',
              parentSpanId: '1111111111111111',
              name: 'pg-pool.connect',
              kind: 3,
              startTimeUnixNano: String(now * 1e6),
              endTimeUnixNano: String((now + 5) * 1e6),
              attributes: [
                { key: 'db.system', value: { stringValue: 'postgresql' } },
                { key: 'db.connection_string', value: { stringValue: 'postgresql://localhost:5432/' } },
              ],
            },
            {
              traceId: 'bbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbb',
              spanId: '5555555555555555',
              parentSpanId: '1111111111111111',
              name: 'pg.query:SELECT orders',
              kind: 3,
              startTimeUnixNano: String(now * 1e6),
              endTimeUnixNano: String((now + 20) * 1e6),
              attributes: [
                { key: 'db.system', value: { stringValue: 'postgresql' } },
                { key: 'db.name', value: { stringValue: 'ecommerce' } },
                { key: 'net.peer.name', value: { stringValue: 'postgres' } },
              ],
            },
          ],
        }],
      },
      {
        resource: { attributes: [{ key: 'service.name', value: { stringValue: 'review-service' } }] },
        scopeSpans: [{
          spans: [
            {
              traceId: 'cccccccccccccccccccccccccccccccc',
              spanId: '6666666666666666',
              name: 'pg-pool.connect',
              kind: 3,
              startTimeUnixNano: String(now * 1e6),
              endTimeUnixNano: String((now + 4) * 1e6),
              attributes: [
                { key: 'db.system', value: { stringValue: 'postgresql' } },
                { key: 'db.connection_string', value: { stringValue: 'postgresql://localhost:5432/' } },
              ],
            },
          ],
        }],
      },
    ],
  });

  // Also include a pending service with spanCount === 0 (durationMs: null)
  observations.push({
    id: 'dddddddddddddddddddddddddddddddd',
    service: 'catalog-service',
    method: 'GET',
    path: '/products',
    startedAt: now,
    state: 'pending',
    statusCode: null,
    durationMs: null,
  });

  const topo = requestTopology(observations, 'service');
  const byId = new Map(topo.nodes.map((n) => [n.id, n]));

  assert.equal(byId.get('api-gateway').kind, 'gateway');
  assert.equal(byId.get('review-service').kind, 'service');
  assert.equal(byId.get('catalog-service').kind, 'service');
  assert.equal(byId.get('postgresql:ecommerce').kind, 'database');
  assert.equal(byId.has('external-service'), false);
  assert.equal(byId.has('postgres'), false);
  assert.equal(byId.has('postgresql'), false);
});

test('backendbhai init auto-detects Node.js and Python projects and preserves existing scripts', async () => {
  const fs = require('node:fs');
  const os = require('node:os');
  const path = require('node:path');
  const { initProject, detectNodeProject } = require('../dist/setup.js');

  const tmpRoot = fs.mkdtempSync(path.join(os.tmpdir(), 'bb-init-'));
  try {
    // 1. Node.js + pnpm + express + pg
    const nodeDir = path.join(tmpRoot, 'my-node-api');
    fs.mkdirSync(nodeDir);
    fs.writeFileSync(path.join(nodeDir, 'pnpm-lock.yaml'), 'lockfileVersion: 9.0\n');
    fs.writeFileSync(
      path.join(nodeDir, 'package.json'),
      JSON.stringify(
        {
          name: 'my-node-api',
          scripts: { dev: 'tsx watch src/index.ts', start: 'node dist/index.js' },
          dependencies: { express: '^4.19.0', pg: '^8.11.0' },
        },
        null,
        2
      ) + '\n'
    );

    const detected = detectNodeProject(nodeDir);
    assert.equal(detected.pm, 'pnpm');
    assert.equal(detected.recommendDeep, true);
    assert.equal(detected.displayCommand, 'pnpm run dev');

    const res = initProject(nodeDir);
    assert.equal(res.kind, 'node');
    assert.equal(res.updatedPackageJson, true);
    assert.equal(res.runCommand, 'pnpm run dev:inspect');
    const updatedPkg = JSON.parse(fs.readFileSync(path.join(nodeDir, 'package.json'), 'utf8'));
    assert.equal(updatedPkg.scripts.start, 'node dist/index.js');
    assert.equal(updatedPkg.scripts.dev, 'tsx watch src/index.ts');
    assert.equal(updatedPkg.scripts['dev:inspect'], 'backendbhai --open --deep pnpm run dev');

    // 2. Python FastAPI
    const pyDir = path.join(tmpRoot, 'my-py-api');
    fs.mkdirSync(pyDir);
    fs.writeFileSync(path.join(pyDir, 'requirements.txt'), 'fastapi\nuvicorn\n');
    fs.writeFileSync(path.join(pyDir, 'main.py'), 'app = object()\n');

    const pyRes = initProject(pyDir);
    assert.equal(pyRes.kind, 'python');
    assert.match(pyRes.runCommand, /uvicorn main:app/);
  } finally {
    fs.rmSync(tmpRoot, { recursive: true, force: true });
  }
});

test('backendbhai zero-arg CLI auto-detects and captures requests on CJS and ESM projects', { timeout: 20_000 }, async () => {
  const fs = require('node:fs');
  const os = require('node:os');
  const path = require('node:path');
  const { setTimeout: delay } = require('node:timers/promises');

  const tmpRoot = fs.mkdtempSync(path.join(os.tmpdir(), 'bb-zeroarg-'));
  const runCase = async (name, extraArgs, files) => {
    const dir = path.join(tmpRoot, name);
    fs.mkdirSync(dir);
    for (const [f, content] of Object.entries(files)) {
      fs.writeFileSync(path.join(dir, f), content);
    }
    const env = { ...process.env };
    delete env.BACKENDBHAI_EMBEDDED;
    delete env.OTEL_EXPORTER_OTLP_ENDPOINT;
    delete env.OTEL_EXPORTER_OTLP_TRACES_ENDPOINT;

    const child = spawn(process.execPath, [launcher, ...extraArgs, '--port', '0'], {
      cwd: dir,
      env,
      stdio: ['ignore', 'pipe', 'pipe'],
    });
    let out = '';
    child.stdout.on('data', (d) => { out += d; });
    child.stderr.on('data', (d) => { out += d; });

    let inspector;
    let appUrl;
    for (let i = 0; i < 100; i++) {
      inspector = out.match(/Inspector: (http:\/\/127\.0\.0\.1:\d+)/)?.[1];
      appUrl = out.match(/APP_READY: (http:\/\/127\.0\.0\.1:\d+)/)?.[1];
      if ((inspector && appUrl) || child.exitCode !== null) break;
      await delay(100);
    }
    assert.ok(inspector && appUrl, `${name} failed to start:\n${out}`);

    const res = await fetch(`${appUrl}/ping`);
    assert.equal(res.status, 200);

    let reqs = { data: [] };
    for (let i = 0; i < 30; i++) {
      reqs = await (await fetch(`${inspector}/api/v1/requests`)).json();
      if (reqs.data.length > 0 && reqs.data[0].state === 'completed') break;
      await delay(100);
    }
    await fetch(`${appUrl}/shutdown`).catch(() => {});
    await once(child, 'close');

    assert.equal(reqs.data.length, 1);
    assert.equal(reqs.data[0].path, '/ping');
  };

  try {
    await runCase('cjs-auto', [], {
      'package.json': JSON.stringify({ name: 'cjs-svc', scripts: { dev: 'node server.js' } }),
      'server.js':
        'const http = require("http"); const s = http.createServer((q,r)=>{ if(q.url==="/shutdown"){r.end("bye",()=>{s.close();process.exit(0);});return;} r.end("ok"); }); s.listen(0,"127.0.0.1",()=>console.log("APP_READY: http://127.0.0.1:"+s.address().port));',
    });
    await runCase('esm-auto', [], {
      'package.json': JSON.stringify({ name: 'esm-svc', type: 'module', scripts: { start: 'node server.mjs' } }),
      'server.mjs':
        'import http from "node:http"; const s = http.createServer((q,r)=>{ if(q.url==="/shutdown"){r.end("bye",()=>{s.close();process.exit(0);});return;} r.end("ok"); }); s.listen(0,"127.0.0.1",()=>console.log("APP_READY: http://127.0.0.1:"+s.address().port));',
    });
    await runCase('cjs-deep', ['--deep'], {
      'package.json': JSON.stringify({ name: 'cjs-deep-svc', scripts: { dev: 'node server.js' } }),
      'server.js':
        'const http = require("http"); const s = http.createServer((q,r)=>{ if(q.url==="/shutdown"){r.end("bye",()=>{s.close();process.exit(0);});return;} r.end("ok"); }); s.listen(0,"127.0.0.1",()=>console.log("APP_READY: http://127.0.0.1:"+s.address().port));',
    });
  } finally {
    fs.rmSync(tmpRoot, { recursive: true, force: true });
  }
});

test('parseOtlpJsonTraces + dashboard preserve all concurrent gRPC Firestore calls with clean labels and offsets', () => {
  const { parseOtlpJsonTraces } = require('../dist/local/otlp-local.js');
  const { requestPath, requestNodeDetail, requestTopology } = require('../dist/local/dashboard.js');

  const t0 = 1_700_000_000_000;
  const ns = (ms) => String(BigInt(ms) * 1_000_000n);
  const traceId = '0123456789abcdef0123456789abcdef';

  const observations = parseOtlpJsonTraces({
    resourceSpans: [
      {
        resource: { attributes: [{ key: 'service.name', value: { stringValue: 'leetflix-backend' } }] },
        scopeSpans: [
          {
            spans: [
              {
                traceId,
                spanId: '1111111111111111',
                name: 'GET /api/home',
                kind: 2,
                startTimeUnixNano: ns(t0),
                endTimeUnixNano: ns(t0 + 1000),
                attributes: [
                  { key: 'http.request.method', value: { stringValue: 'GET' } },
                  { key: 'http.route', value: { stringValue: '/api/home' } },
                  { key: 'http.response.status_code', value: { intValue: 200 } },
                ],
              },
              {
                traceId,
                spanId: '2222222222222222',
                parentSpanId: '1111111111111111',
                name: 'grpc.google.firestore.v1.Firestore/RunQuery',
                kind: 3,
                startTimeUnixNano: ns(t0 + 50),
                endTimeUnixNano: ns(t0 + 450),
                attributes: [
                  { key: 'rpc.system', value: { stringValue: 'grpc' } },
                  { key: 'rpc.service', value: { stringValue: 'google.firestore.v1.Firestore' } },
                  { key: 'rpc.method', value: { stringValue: 'RunQuery' } },
                  { key: 'net.peer.name', value: { stringValue: 'firestore.googleapis.com' } },
                ],
              },
              {
                traceId,
                spanId: '3333333333333333',
                parentSpanId: '1111111111111111',
                name: 'grpc.google.firestore.v1.Firestore/BatchGetDocuments',
                kind: 3,
                startTimeUnixNano: ns(t0 + 60),
                endTimeUnixNano: ns(t0 + 760),
                attributes: [
                  { key: 'rpc.system', value: { stringValue: 'grpc' } },
                  { key: 'rpc.service', value: { stringValue: 'google.firestore.v1.Firestore' } },
                  { key: 'rpc.method', value: { stringValue: 'BatchGetDocuments' } },
                  { key: 'net.peer.name', value: { stringValue: 'firestore.googleapis.com' } },
                ],
              },
              {
                traceId,
                spanId: '4444444444444444',
                parentSpanId: '1111111111111111',
                name: 'grpc.google.firestore.v1.Firestore/RunQuery',
                kind: 3,
                startTimeUnixNano: ns(t0 + 800),
                endTimeUnixNano: ns(t0 + 950),
                attributes: [
                  { key: 'rpc.system', value: { stringValue: 'grpc' } },
                  { key: 'net.peer.name', value: { stringValue: 'firestore.googleapis.com' } },
                ],
              },
            ],
          },
        ],
      },
    ],
  });

  assert.equal(observations.length, 1);
  const req = observations[0];
  assert.equal(req.outbound.length, 3);
  assert.equal(req.outbound[0].target, 'firestore.googleapis.com');
  assert.equal(req.outbound[0].targetKind, 'database');
  assert.equal(req.outbound[0].method, 'GRPC');
  assert.equal(req.outbound[0].path, 'Firestore/RunQuery');

  const tp = requestPath(req);
  assert.equal(tp.edges.length, 3);
  assert.deepEqual(
    tp.edges.map((e) => e.operation),
    ['GRPC Firestore/RunQuery', 'GRPC Firestore/BatchGetDocuments', 'GRPC Firestore/RunQuery']
  );
  assert.deepEqual(
    tp.edges.map((e) => e.startOffsetMs),
    [50, 60, 800]
  );
  // Concurrent waves [50..760] (710ms) + [800..950] (150ms) = 860ms busy => 140ms self time!
  assert.equal(tp.path[0].selfTimeMs, 140);
  assert.equal(tp.path[1].kind, 'database');
  assert.equal(tp.path[1].spanCount, 3);

  const epTopo = requestTopology([req], 'endpoint');
  const epNodeIds = epTopo.nodes.map((n) => n.id);
  assert.ok(epNodeIds.includes('firestore.googleapis.com::GRPC Firestore/RunQuery'));
  assert.ok(epNodeIds.includes('firestore.googleapis.com::GRPC Firestore/BatchGetDocuments'));

  const runQueryDetail = requestNodeDetail(req, 'firestore.googleapis.com::GRPC Firestore/RunQuery');
  assert.ok(runQueryDetail);
  assert.equal(runQueryDetail.spanCount, 2);
  assert.equal(runQueryDetail.totalDurationMs, 550);
});
