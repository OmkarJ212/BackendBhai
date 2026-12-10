import fs from 'node:fs';
import path from 'node:path';

export type PackageManager = 'pnpm' | 'yarn' | 'bun' | 'npm';

export interface DetectedNodeProject {
  hasPackageJson: boolean;
  pkgName: string;
  pm: PackageManager;
  scriptName: string | null;
  entryFile: string | null;
  command: string;
  args: string[];
  displayCommand: string;
  recommendDeep: boolean;
  hasBackendBhaiDep: boolean;
}

export interface InitProjectOptions {
  deep?: boolean;
  lite?: boolean;
  open?: boolean;
  port?: number;
  service?: string;
}

export interface InitProjectResult {
  kind: 'node' | 'python' | 'go' | 'java' | 'docker' | 'unknown';
  pm?: PackageManager;
  updatedPackageJson?: boolean;
  hasBackendBhaiDep?: boolean;
  scriptCommand?: string;
  runCommand: string;
  installHint?: string;
  notes: string[];
}

const DEEP_TRIGGER_DEPS = new Set([
  'express',
  'fastify',
  'koa',
  'hono',
  '@nestjs/core',
  'next',
  'pg',
  'mysql',
  'mysql2',
  'mongodb',
  'mongoose',
  'redis',
  'ioredis',
  '@prisma/client',
  'prisma',
  'typeorm',
  'sequelize',
  'knex',
  'drizzle-orm',
  'amqplib',
  'kafkajs',
  'bullmq',
]);

const SCRIPT_PRIORITY = ['dev', 'start:dev', 'develop', 'serve', 'start', 'start:local', 'dev:server', 'server'];
const ENTRY_CANDIDATES = [
  'server.js',
  'index.js',
  'app.js',
  'server.mjs',
  'index.mjs',
  'app.mjs',
  'src/server.js',
  'src/index.js',
  'src/server.mjs',
  'src/index.mjs',
  'dist/index.js',
];

export function detectPackageManager(cwd: string): PackageManager {
  let dir = path.resolve(cwd);
  const root = path.parse(dir).root;
  while (true) {
    if (fs.existsSync(path.join(dir, 'pnpm-lock.yaml')) || fs.existsSync(path.join(dir, 'pnpm-workspace.yaml'))) {
      return 'pnpm';
    }
    if (fs.existsSync(path.join(dir, 'yarn.lock'))) return 'yarn';
    if (fs.existsSync(path.join(dir, 'bun.lockb')) || fs.existsSync(path.join(dir, 'bun.lock'))) return 'bun';
    if (fs.existsSync(path.join(dir, 'package-lock.json'))) return 'npm';
    if (dir === root) break;
    dir = path.dirname(dir);
  }
  return 'npm';
}

function readPackageJsonRaw(cwd: string): { raw: string; pkg: Record<string, any> } | null {
  const pkgPath = path.join(cwd, 'package.json');
  if (!fs.existsSync(pkgPath)) return null;
  try {
    const raw = fs.readFileSync(pkgPath, 'utf8');
    const pkg = JSON.parse(raw);
    if (!pkg || typeof pkg !== 'object') return null;
    return { raw, pkg };
  } catch {
    return null;
  }
}

function detectIndent(raw: string): string {
  const match = raw.match(/^[ \t]+(?=")/m);
  return match ? match[0] : '  ';
}

function runScriptTokens(pm: PackageManager, scriptName: string): { command: string; args: string[]; display: string } {
  if (pm === 'npm') {
    return { command: 'npm', args: ['run', scriptName], display: `npm run ${scriptName}` };
  }
  return { command: pm, args: ['run', scriptName], display: `${pm} run ${scriptName}` };
}

export function detectNodeProject(cwd: string): DetectedNodeProject | null {
  const parsed = readPackageJsonRaw(cwd);
  if (!parsed) return null;

  const { pkg } = parsed;
  const pkgName = typeof pkg.name === 'string' && pkg.name.trim() ? pkg.name.trim() : path.basename(cwd);
  const pm = detectPackageManager(cwd);
  const scripts = pkg.scripts && typeof pkg.scripts === 'object' ? pkg.scripts : {};
  const allDeps = {
    ...(pkg.dependencies && typeof pkg.dependencies === 'object' ? pkg.dependencies : {}),
    ...(pkg.devDependencies && typeof pkg.devDependencies === 'object' ? pkg.devDependencies : {}),
  };

  const hasBackendBhaiDep = Boolean(allDeps['@backendbhai/instrument']);
  const recommendDeep = Object.keys(allDeps).some((dep) => DEEP_TRIGGER_DEPS.has(dep));

  // Avoid auto-launching the BackendBhai monorepo root itself with zero args.
  const isMonorepoRoot = pkgName === 'backendbhai' && fs.existsSync(path.join(cwd, 'pnpm-workspace.yaml'));

  let scriptName: string | null = null;
  if (!isMonorepoRoot) {
    for (const candidate of SCRIPT_PRIORITY) {
      const cmd = scripts[candidate];
      if (typeof cmd !== 'string' || !cmd.trim()) continue;
      if (/^\s*(npx\s+)?backendbhai\b/i.test(cmd)) continue;
      scriptName = candidate;
      break;
    }
  }

  if (scriptName) {
    const tokens = runScriptTokens(pm, scriptName);
    return {
      hasPackageJson: true,
      pkgName,
      pm,
      scriptName,
      entryFile: null,
      command: tokens.command,
      args: tokens.args,
      displayCommand: tokens.display,
      recommendDeep,
      hasBackendBhaiDep,
    };
  }

  let entryFile: string | null = null;
  if (!isMonorepoRoot) {
    const mainCandidate = typeof pkg.main === 'string' && pkg.main.trim() ? pkg.main.trim() : null;
    if (mainCandidate && fs.existsSync(path.join(cwd, mainCandidate)) && /\.(c|m)?js$/i.test(mainCandidate)) {
      entryFile = mainCandidate;
    } else {
      for (const candidate of ENTRY_CANDIDATES) {
        if (fs.existsSync(path.join(cwd, candidate))) {
          entryFile = candidate;
          break;
        }
      }
    }
  }

  if (!entryFile) return null;

  return {
    hasPackageJson: true,
    pkgName,
    pm,
    scriptName: null,
    entryFile,
    command: 'node',
    args: [entryFile],
    displayCommand: `node ${entryFile}`,
    recommendDeep,
    hasBackendBhaiDep,
  };
}

function detectPythonCommand(cwd: string): string | null {
  const files = new Set(fs.readdirSync(cwd));
  const hasPy =
    files.has('pyproject.toml') ||
    files.has('requirements.txt') ||
    files.has('Pipfile') ||
    files.has('manage.py') ||
    files.has('main.py') ||
    files.has('app.py');
  if (!hasPy) return null;

  const reqs = ['pyproject.toml', 'requirements.txt']
    .filter((f) => files.has(f))
    .map((f) => fs.readFileSync(path.join(cwd, f), 'utf8').toLowerCase())
    .join('\n');

  if (files.has('manage.py')) return 'python manage.py runserver';
  if (reqs.includes('fastapi') || reqs.includes('uvicorn')) {
    const entry = files.has('app.py') ? 'app:app' : 'main:app';
    return `uvicorn ${entry} --port 8000`;
  }
  if (reqs.includes('flask')) return 'flask run --port 5000';
  if (files.has('app.py')) return 'python app.py';
  if (files.has('main.py')) return 'python main.py';
  return 'python app.py';
}

export function initProject(cwd: string, options: InitProjectOptions = {}): InitProjectResult {
  const resolvedCwd = path.resolve(cwd);
  const pkgData = readPackageJsonRaw(resolvedCwd);

  if (pkgData) {
    const pm = detectPackageManager(resolvedCwd);
    const detected = detectNodeProject(resolvedCwd);
    const useDeep = options.lite ? false : Boolean(options.deep || detected?.recommendDeep || true);
    const targetCmd = detected?.displayCommand || `${pm} run dev`;

    const flags: string[] = [];
    if (options.open !== false) flags.push('--open');
    if (useDeep) flags.push('--deep');
    if (options.port !== undefined) flags.push('--port', String(options.port));
    if (options.service) flags.push('--service', options.service);

    const inspectScript = `backendbhai ${flags.join(' ')} ${targetCmd}`.replace(/\s+/g, ' ').trim();

    const pkgPath = path.join(resolvedCwd, 'package.json');
    const pkg = pkgData.pkg;
    if (!pkg.scripts || typeof pkg.scripts !== 'object') {
      pkg.scripts = {};
    }

    let updated = false;
    if (pkg.scripts['dev:inspect'] !== inspectScript) {
      pkg.scripts['dev:inspect'] = inspectScript;
      const indent = detectIndent(pkgData.raw);
      const trailingNewline = pkgData.raw.endsWith('\n') ? '\n' : '';
      fs.writeFileSync(pkgPath, JSON.stringify(pkg, null, indent) + trailingNewline, 'utf8');
      updated = true;
    }

    const hasDep = Boolean(
      (pkg.dependencies && pkg.dependencies['@backendbhai/instrument']) ||
        (pkg.devDependencies && pkg.devDependencies['@backendbhai/instrument'])
    );
    const installCmd =
      pm === 'pnpm'
        ? 'pnpm add -D'
        : pm === 'yarn'
          ? 'yarn add -D'
          : pm === 'bun'
            ? 'bun add -d'
            : 'npm install --save-dev';

    const runCommand = pm === 'npm' ? 'npm run dev:inspect' : `${pm} run dev:inspect`;
    const notes: string[] = [];
    if (!hasDep) {
      notes.push(
        `Add @backendbhai/instrument first: ${installCmd} "https://github.com/sameer-codes-ai/BackendBhai/releases/download/maybeWorking/backendbhai-instrument-0.1.1.tgz"`
      );
    }
    notes.push(`Start inspecting with 1 command: ${runCommand}`);

    return {
      kind: 'node',
      pm,
      updatedPackageJson: updated,
      hasBackendBhaiDep: hasDep,
      scriptCommand: inspectScript,
      runCommand,
      installHint: hasDep
        ? undefined
        : `${installCmd} "https://github.com/sameer-codes-ai/BackendBhai/releases/download/maybeWorking/backendbhai-instrument-0.1.1.tgz"`,
      notes,
    };
  }

  const pyCmd = detectPythonCommand(resolvedCwd);
  if (pyCmd) {
    const port = options.port ?? 4318;
    const svc = options.service || path.basename(resolvedCwd);
    const runCommand = `npx backendbhai --open --port ${port} --service ${svc} opentelemetry-instrument ${pyCmd}`;
    return {
      kind: 'python',
      runCommand,
      installHint: 'pip install opentelemetry-distro opentelemetry-exporter-otlp && opentelemetry-bootstrap -a install',
      notes: [
        'Install OTel Python auto-instrumentation once (above), then run the 1-line inspect command.',
        'BackendBhai automatically sets OTEL_EXPORTER_OTLP_PROTOCOL=http/json and points OTLP to the local inspector.',
      ],
    };
  }

  if (fs.existsSync(path.join(resolvedCwd, 'go.mod'))) {
    const svc = options.service || path.basename(resolvedCwd);
    return {
      kind: 'go',
      runCommand: `npx backendbhai --open --service ${svc} go run .`,
      notes: [
        'Point your Go OTLP HTTP exporter to process.env / os.Getenv("OTEL_EXPORTER_OTLP_ENDPOINT") (automatically injected by backendbhai).',
      ],
    };
  }

  if (
    fs.existsSync(path.join(resolvedCwd, 'pom.xml')) ||
    fs.existsSync(path.join(resolvedCwd, 'build.gradle')) ||
    fs.existsSync(path.join(resolvedCwd, 'build.gradle.kts'))
  ) {
    const svc = options.service || path.basename(resolvedCwd);
    return {
      kind: 'java',
      runCommand: `npx backendbhai --open --service ${svc} java -javaagent:opentelemetry-javaagent.jar -jar app.jar`,
      notes: [
        'BackendBhai automatically configures OTEL_EXPORTER_OTLP_ENDPOINT and OTEL_EXPORTER_OTLP_PROTOCOL=http/json for the Java agent.',
      ],
    };
  }

  if (
    fs.existsSync(path.join(resolvedCwd, 'docker-compose.yml')) ||
    fs.existsSync(path.join(resolvedCwd, 'docker-compose.yaml')) ||
    fs.existsSync(path.join(resolvedCwd, 'compose.yml'))
  ) {
    return {
      kind: 'docker',
      runCommand: 'docker compose up -d --build',
      notes: [
        'Multi-service Docker repo detected. Export service OTLP HTTP traces to http://host.docker.internal:4318/v1/traces (standalone platform) or http://127.0.0.1:<port>/v1/traces.',
      ],
    };
  }

  return {
    kind: 'unknown',
    runCommand: 'npx backendbhai --open --deep <your-start-command>',
    notes: ['No package.json, Python, Go, or Java manifest found in current directory.'],
  };
}
