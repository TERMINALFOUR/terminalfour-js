/**
 * Smoke-tests the package as users install it, not as it sits in `src/`.
 *
 * Packs the built `dist/` with `npm pack`, installs the tarball into a temporary
 * directory outside the repository, and checks that:
 * - `import` and `require()` both load it and expose the same export names,
 *   with the key runtime exports as functions under both;
 * - a small consumer type-checks against the installed declarations under
 *   `nodenext` (ESM and CommonJS files) and `bundler` module resolution.
 *
 * Run `npm run build` first. It makes no network calls: the SDK has no runtime
 * dependencies, so the install runs with `--offline`, and the type-check uses
 * this repository's `typescript` and `@types/node`. No client is constructed.
 */
import { execFileSync } from 'node:child_process';
import { mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

const REPO_ROOT = resolve(dirname(fileURLToPath(import.meta.url)), '..');
const PACKAGE_NAME = JSON.parse(readFileSync(join(REPO_ROOT, 'package.json'), 'utf8')).name;
const REQUIRED_EXPORTS = ['T4Client', 'T4ApiError', 'ContentItem'];
const TSC = join(REPO_ROOT, 'node_modules', 'typescript', 'bin', 'tsc');
const REPO_TYPE_ROOTS = join(REPO_ROOT, 'node_modules', '@types');
/**
 * Node 22.12+ lets `require()` load an ES module, which would hide a `require` condition pointing at
 * the ESM build. The package supports Node 18, where that fails, so CommonJS checks turn it off.
 * Node 18 rejects the flag itself, which is one reason development needs Node 22.12 or later
 * (see CONTRIBUTING.md).
 */
const COMMONJS_ONLY_FLAGS = ['--input-type=commonjs', '--no-experimental-require-module'];

/** Runs a command and returns its stdout, or throws with its combined output when it fails. */
function run(command, args, cwd) {
  try {
    return execFileSync(command, args, { cwd, encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'] });
  } catch (error) {
    const output = [error.stdout, error.stderr].filter(Boolean).join('\n').trim();
    throw new Error(`\`${[command, ...args].join(' ')}\` failed in ${cwd}\n${output}`, { cause: error });
  }
}

/** Runs npm through the npm that started this script when there is one, so it works without a shell. */
function npm(args, cwd) {
  const npmCli = process.env.npm_execpath;
  return npmCli ? run(process.execPath, [npmCli, ...args], cwd) : run('npm', args, cwd);
}

/**
 * Packs the repository into the empty `destination` directory and returns the tarball path.
 * The tarball is found on disk because `npm pack` output differs between npm versions: npm 10
 * still runs `prepare` (which prints to stdout) despite `--ignore-scripts`, and `--json` prints
 * an array up to npm 11 but an object from npm 12.
 */
function packTarball(destination) {
  npm(['pack', '--ignore-scripts', '--pack-destination', destination], REPO_ROOT);
  const tarballs = readdirSync(destination).filter((file) => file.endsWith('.tgz'));
  if (tarballs.length !== 1) throw new Error(`Expected one tarball from npm pack, found ${tarballs.length}`);
  return join(destination, tarballs[0]);
}

/** Creates a throwaway consumer project in `directory` with the tarball installed from disk. */
function installConsumer(directory, tarball) {
  writeFileSync(join(directory, 'package.json'), JSON.stringify({ name: 'package-smoke-test', private: true }));
  npm(['install', tarball, '--offline', '--ignore-scripts', '--no-audit', '--no-fund', '--no-package-lock'], directory);
}

/** Labels used in error messages for each module system. */
const MODULE_SYSTEM_LABELS = { esm: 'ESM', cjs: 'CommonJS' };

/**
 * Loads the installed package as `sdk` in a fresh Node process, with `import` for `'esm'` or
 * `require()` for `'cjs'`, runs `body` (which must print one JSON value) and returns that value.
 */
function evaluateWithPackage(consumerDir, moduleSystem, body) {
  const packageName = JSON.stringify(PACKAGE_NAME);
  const [flags, load] = moduleSystem === 'esm'
    ? [['--input-type=module'], `const sdk = await import(${packageName});`]
    : [COMMONJS_ONLY_FLAGS, `const sdk = require(${packageName});`];
  return JSON.parse(run(process.execPath, [...flags, '--eval', `${load}\n${body}`], consumerDir));
}

/** Returns the package's sorted export names under the given module system. */
function exportNames(consumerDir, moduleSystem) {
  return evaluateWithPackage(consumerDir, moduleSystem, 'console.log(JSON.stringify(Object.keys(sdk)));').sort();
}

/** Returns the `typeof` each required export under the given module system. */
function requiredExportTypes(consumerDir, moduleSystem) {
  const names = JSON.stringify(REQUIRED_EXPORTS);
  return evaluateWithPackage(consumerDir, moduleSystem, `console.log(JSON.stringify(Object.fromEntries(${names}.map((name) => [name, typeof sdk[name]]))));`);
}

/** Throws when any required export isn't a function under the given module system. */
function assertRequiredExportsAreFunctions(consumerDir, moduleSystem) {
  const notFunctions = Object.entries(requiredExportTypes(consumerDir, moduleSystem)).filter(([, type]) => type !== 'function');
  if (notFunctions.length === 0) return;
  const listed = notFunctions.map(([name, type]) => `${name} (${type})`).join(', ');
  throw new Error(`Expected these ${MODULE_SYSTEM_LABELS[moduleSystem]} exports to be functions: ${listed}`);
}

function checkRuntimeExports(consumerDir) {
  const esmNames = exportNames(consumerDir, 'esm');
  const cjsNames = exportNames(consumerDir, 'cjs');
  if (esmNames.length === 0) throw new Error('The ESM entry point exports nothing');
  if (JSON.stringify(esmNames) !== JSON.stringify(cjsNames)) {
    const onlyEsm = esmNames.filter((name) => !cjsNames.includes(name));
    const onlyCjs = cjsNames.filter((name) => !esmNames.includes(name));
    throw new Error(`ESM and CommonJS exports differ. Only in ESM: [${onlyEsm.join(', ')}]. Only in CommonJS: [${onlyCjs.join(', ')}]`);
  }
  assertRequiredExportsAreFunctions(consumerDir, 'esm');
  assertRequiredExportsAreFunctions(consumerDir, 'cjs');
  return esmNames.length;
}

/** Source of a consumer file that imports the SDK's runtime values and types without calling the API. */
function consumerSource() {
  return `import { T4Client, T4ApiError, ContentItem } from ${JSON.stringify(PACKAGE_NAME)};
import type { T4ClientConfig, InstanceConfig } from ${JSON.stringify(PACKAGE_NAME)};

export const config: T4ClientConfig = { baseUrl: 'https://cms.example.invalid/terminalfour', apiToken: 'not-a-token' };
export type Client = InstanceType<typeof T4Client>;
export type ConfigReader = Client['config'];
export type Settings = InstanceConfig;
export const isApiError = (error: unknown): error is T4ApiError => error instanceof T4ApiError;
export const isContentItem = (value: unknown): value is ContentItem => value instanceof ContentItem;
`;
}

function writeTsconfig(consumerDir, name, compilerOptions, files) {
  const tsconfig = {
    compilerOptions: {
      target: 'ES2022',
      lib: ['ES2022'],
      strict: true,
      noEmit: true,
      skipLibCheck: false,
      typeRoots: [REPO_TYPE_ROOTS],
      types: ['node'],
      ...compilerOptions,
    },
    files,
  };
  writeFileSync(join(consumerDir, name), JSON.stringify(tsconfig, null, 2));
}

function checkConsumerTypes(consumerDir) {
  writeFileSync(join(consumerDir, 'esm-consumer.mts'), consumerSource());
  writeFileSync(join(consumerDir, 'cjs-consumer.cts'), consumerSource());
  writeFileSync(join(consumerDir, 'bundler-consumer.ts'), consumerSource());
  writeTsconfig(consumerDir, 'tsconfig.nodenext.json', { module: 'nodenext', moduleResolution: 'nodenext' }, ['esm-consumer.mts', 'cjs-consumer.cts']);
  writeTsconfig(consumerDir, 'tsconfig.bundler.json', { module: 'esnext', moduleResolution: 'bundler' }, ['bundler-consumer.ts']);
  run(process.execPath, [TSC, '-p', 'tsconfig.nodenext.json'], consumerDir);
  run(process.execPath, [TSC, '-p', 'tsconfig.bundler.json'], consumerDir);
}

function main() {
  const workDir = mkdtempSync(join(tmpdir(), 'terminalfour-js-pack-'));
  try {
    const tarball = packTarball(workDir);
    const consumerDir = mkdtempSync(join(workDir, 'consumer-'));
    installConsumer(consumerDir, tarball);
    const exportCount = checkRuntimeExports(consumerDir);
    console.log(`import and require() load the packed package with the same ${exportCount} exports`);
    checkConsumerTypes(consumerDir);
    console.log('A consumer type-checks against the packed package under nodenext (ESM and CommonJS) and bundler');
  } finally {
    rmSync(workDir, { recursive: true, force: true });
  }
}

try {
  main();
} catch (error) {
  console.error(`Package smoke test failed: ${error.message}`);
  process.exitCode = 1;
}
