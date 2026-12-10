#!/usr/bin/env node
const path = require('node:path');
const spawn = require('cross-spawn');
const { constants } = require('node:os');
const { pathToFileURL } = require('node:url');

const NON_NODE_COMMANDS = new Set([
  'python',
  'python3',
  'uvicorn',
  'gunicorn',
  'flask',
  'django-admin',
  'opentelemetry-instrument',
  'go',
  'java',
  'mvn',
  'gradle',
  'gradlew',
  'dotnet',
  'cargo',
  'ruby',
  'rails',
]);

function isNonNodeCommand(cmd) {
  const base = path.basename(String(cmd || '')).toLowerCase().replace(/\.(exe|cmd|bat)$/, '');
  return NON_NODE_COMMANDS.has(base);
}

function printHelp() {
  console.log('Usage: backendbhai [options] <command> [args...]');
  console.log('       backendbhai init [options]');
  console.log('       backendbhai [options]   (auto-detects Node.js dev/start script)');
  console.log('');
  console.log('Commands:');
  console.log('  init, setup             Auto-detect project and add a "dev:inspect" script');
  console.log('');
  console.log('Options:');
  console.log('  -p, --port <port>       Port for the local inspector');
  console.log('  -s, --service <name>    Override detected service name');
  console.log('  --deep                  Enable full OpenTelemetry + DB/Prisma capture into local inspector');
  console.log('  --lite                  Use lightweight HTTP-only capture when auto-detecting');
  console.log('  --connect <url>         Stream traces to an existing inspector URL (e.g. http://127.0.0.1:4005)');
  console.log('  --open                  Open the local inspector in your browser');
  console.log('  -v, --version           Print version');
  console.log('  -h, --help              Show this help message');
  console.log('');
  console.log('Examples:');
  console.log('  backendbhai init');
  console.log('  backendbhai --open');
  console.log('  backendbhai --port 4000 node server.js');
}

function parseCliArgs(argv) {
  let help = false;
  let version = false;
  let open = false;
  let deep = false;
  let lite = false;
  let connect;
  let port;
  let service;
  let command;
  let args = [];

  for (let i = 0; i < argv.length; i++) {
    const arg = argv[i];
    if (arg === '--') {
      command = argv[i + 1];
      args = argv.slice(i + 2);
      break;
    }
    if (!arg.startsWith('-')) {
      command = arg;
      args = argv.slice(i + 1);
      break;
    }
    if (arg === '--help' || arg === '-h') {
      help = true;
    } else if (arg === '--version' || arg === '-v') {
      version = true;
    } else if (arg === '--open') {
      open = true;
    } else if (arg === '--deep') {
      deep = true;
    } else if (arg === '--lite') {
      lite = true;
    } else if (arg === '--connect') {
      if (i + 1 >= argv.length) {
        throw new Error(`Missing value for ${arg}`);
      }
      connect = argv[++i];
    } else if (arg.startsWith('--connect=')) {
      connect = arg.slice('--connect='.length);
    } else if (arg === '--port' || arg === '-p') {
      if (i + 1 >= argv.length) {
        throw new Error(`Missing value for ${arg}`);
      }
      port = argv[++i];
    } else if (arg.startsWith('--port=')) {
      port = arg.slice('--port='.length);
    } else if (arg === '--service' || arg === '-s') {
      if (i + 1 >= argv.length) {
        throw new Error(`Missing value for ${arg}`);
      }
      service = argv[++i];
    } else if (arg.startsWith('--service=')) {
      service = arg.slice('--service='.length);
    } else {
      throw new Error(`Unknown option: ${arg}`);
    }
  }

  return { help, version, open, deep, lite, connect, port, service, command, args };
}

function openBrowser(url) {
  let cmd;
  let cmdArgs;
  if (process.platform === 'win32') {
    cmd = 'cmd';
    cmdArgs = ['/c', 'start', '', url];
  } else if (process.platform === 'darwin') {
    cmd = 'open';
    cmdArgs = [url];
  } else {
    cmd = 'xdg-open';
    cmdArgs = [url];
  }
  const opener = spawn(cmd, cmdArgs, { stdio: 'ignore', detached: true });
  opener.on('error', () => {});
  opener.unref();
}

async function main() {
  let parsed;
  try {
    parsed = parseCliArgs(process.argv.slice(2));
  } catch (err) {
    console.error('[BackendBhai] ' + err.message);
    printHelp();
    process.exitCode = 1;
    return;
  }

  if (parsed.version) {
    const pkg = require('../package.json');
    console.log(pkg.version);
    process.exitCode = 0;
    return;
  }

  if (parsed.help) {
    printHelp();
    process.exitCode = 0;
    return;
  }

  if (parsed.port !== undefined) {
    const portNum = Number(parsed.port);
    if (!Number.isInteger(portNum) || portNum < 0 || portNum > 65535) {
      console.error(`[BackendBhai] Invalid --port "${parsed.port}". Expected an integer between 0 and 65535.`);
      process.exitCode = 1;
      return;
    }
    process.env.BACKENDBHAI_PORT = String(portNum);
  }
  if (parsed.service !== undefined) {
    process.env.BACKENDBHAI_SERVICE_NAME = parsed.service;
  }

  if (parsed.command === 'init' || parsed.command === 'setup') {
    const major = Number(process.versions.node.split('.')[0]);
    if (major < 20) {
      console.error(`[BackendBhai] Node.js >= 20 is required (found ${process.version}).`);
      process.exitCode = 1;
      return;
    }
    const { initProject } = require('../dist/setup.js');
    const result = initProject(process.cwd(), {
      deep: parsed.deep,
      lite: parsed.lite,
      open: parsed.open ? true : undefined,
      port: parsed.port !== undefined ? Number(parsed.port) : undefined,
      service: parsed.service,
    });
    console.log(`[BackendBhai] Detected project type: ${result.kind}`);
    if (result.updatedPackageJson) {
      console.log(`[BackendBhai] Added "dev:inspect" to package.json -> "${result.scriptCommand}"`);
    } else if (result.scriptCommand) {
      console.log(`[BackendBhai] "dev:inspect" already configured -> "${result.scriptCommand}"`);
    }
    if (result.installHint) {
      console.log(`[BackendBhai] Install: ${result.installHint}`);
    }
    console.log(`[BackendBhai] Run:     ${result.runCommand}`);
    for (const note of result.notes) {
      console.log(`[BackendBhai] ${note}`);
    }
    process.exitCode = 0;
    return;
  }

  let autoDeep = false;
  if (!parsed.command) {
    const { detectNodeProject } = require('../dist/setup.js');
    const detected = detectNodeProject(process.cwd());
    if (!detected) {
      printHelp();
      process.exitCode = 1;
      return;
    }
    parsed.command = detected.command;
    parsed.args = detected.args;
    if (!parsed.lite && detected.recommendDeep) {
      autoDeep = true;
    }
    console.log(`[BackendBhai] Auto-detected: ${detected.displayCommand}${autoDeep ? ' (--deep)' : ''}`);
  }

  const { resolveConfig } = require('../dist/config.js');
  const config = resolveConfig();
  const env = { ...process.env, BACKENDBHAI_CLI: '1' };
  const deepMode = !parsed.lite && (parsed.deep || autoDeep || process.env.BACKENDBHAI_DEEP === 'true');
  const explicitDisableEmbedded = process.env.BACKENDBHAI_EMBEDDED === 'false';
  const useEmbedded = !parsed.connect && (config.embedded || !explicitDisableEmbedded);
  const nonNode = isNonNodeCommand(parsed.command);
  let inspector;
  let preload;
  let useOtelPreload = false;

  if (parsed.connect) {
    const targetUrl = parsed.connect.replace(/\/$/, '');
    env.BACKENDBHAI_EMBEDDED = 'false';
    env.OTEL_EXPORTER_OTLP_TRACES_ENDPOINT = targetUrl.endsWith('/v1/traces') ? targetUrl : `${targetUrl}/v1/traces`;
    if (!nonNode) {
      preload = require.resolve('../dist/index.js');
      useOtelPreload = true;
    } else {
      env.OTEL_EXPORTER_OTLP_ENDPOINT = targetUrl.replace(/\/v1\/traces$/, '');
      env.OTEL_EXPORTER_OTLP_PROTOCOL = env.OTEL_EXPORTER_OTLP_PROTOCOL || 'http/json';
    }
    console.log('[BackendBhai] Streaming OTLP traces to: ' + env.OTEL_EXPORTER_OTLP_TRACES_ENDPOINT);
  } else if (useEmbedded) {
    try {
      const { startLocalInspector } = require('../dist/local/server.js');
      inspector = await startLocalInspector(config.port);
      console.log('[BackendBhai] Inspector: ' + inspector.url);
      console.log('[BackendBhai] OTLP HTTP: ' + inspector.url + '/v1/traces');
      if (nonNode) {
        env.OTEL_EXPORTER_OTLP_ENDPOINT = inspector.url;
        env.OTEL_EXPORTER_OTLP_TRACES_ENDPOINT = inspector.url + '/v1/traces';
        env.OTEL_EXPORTER_OTLP_PROTOCOL = 'http/json';
        if (parsed.service) env.OTEL_SERVICE_NAME = parsed.service;
      } else if (deepMode) {
        env.BACKENDBHAI_EMBEDDED = 'false';
        env.BACKENDBHAI_INSPECTOR_PORT = String(inspector.port);
        env.OTEL_EXPORTER_OTLP_TRACES_ENDPOINT = inspector.url + '/v1/traces';
        env.OTEL_BSP_SCHEDULE_DELAY = env.OTEL_BSP_SCHEDULE_DELAY || '250';
        preload = require.resolve('../dist/index.js');
        useOtelPreload = true;
      } else {
        env.BACKENDBHAI_EMBEDDED = 'true';
        preload = require.resolve('../dist/local/preload.js');
        env.BACKENDBHAI_INSPECTOR_INGEST = inspector.url + '/api/local/ingest';
        env.BACKENDBHAI_INSPECTOR_TOKEN = inspector.token;
      }
      if (parsed.open) {
        openBrowser(inspector.url);
      }
    } catch (err) {
      preload = undefined;
      console.warn('[BackendBhai] Local inspector unavailable: ' + err.message);
    }
  } else if (!nonNode) {
    preload = require.resolve('../dist/index.js');
    useOtelPreload = true;
  }

  if (preload) {
    const normalized = process.platform === 'win32' ? preload.replace(/\\/g, '/') : preload;
    const quoted = normalized.replace(/[\\"]/g, '\\$&');
    let nodeOptions = ((env.NODE_OPTIONS || '') + ' --require "' + quoted + '"').trim();
    if (useOtelPreload) {
      const importUrl = pathToFileURL(preload).href;
      nodeOptions += ' --import "' + importUrl + '"';
    }
    env.NODE_OPTIONS = nodeOptions;
  }

  const useDetachedGroup = process.platform !== 'win32';
  const child = spawn(parsed.command, parsed.args, {
    stdio: 'inherit',
    env,
    detached: useDetachedGroup
  });
  let stopTimeout;
  const terminateTree = (signal, force = false) => {
    if (process.platform === 'win32' && child.pid) {
      const taskkillArgs = force ? ['/PID', String(child.pid), '/T', '/F'] : ['/PID', String(child.pid), '/T'];
      const killer = spawn('taskkill', taskkillArgs, { stdio: 'ignore' });
      killer.on('error', () => {
        try { child.kill(signal); } catch {}
      });
      return;
    }
    if (useDetachedGroup && child.pid) {
      try {
        process.kill(-child.pid, signal);
        return;
      } catch {}
    }
    try { child.kill(signal); } catch {}
  };
  const forwardSignal = signal => {
    if (stopTimeout) return;
    terminateTree(signal, false);
    stopTimeout = setTimeout(() => terminateTree('SIGKILL', true), 5000);
    stopTimeout.unref();
  };
  const interrupt = () => forwardSignal('SIGINT');
  const terminate = () => forwardSignal('SIGTERM');
  process.once('SIGINT', interrupt);
  process.once('SIGTERM', terminate);

  let spawnFailed = false;
  child.on('error', err => {
    spawnFailed = true;
    console.error('[BackendBhai] Failed to start subprocess: ' + err.message);
  });
  const exitCode = await new Promise(resolve => {
    child.once('close', (code, signal) => resolve(code ?? (128 + (constants.signals[signal] || 0))));
  });
  clearTimeout(stopTimeout);
  process.off('SIGINT', interrupt);
  process.off('SIGTERM', terminate);
  await inspector?.close();
  process.exitCode = spawnFailed ? 1 : exitCode;
}

main().catch(err => {
  console.error(err);
  process.exitCode = 1;
});
