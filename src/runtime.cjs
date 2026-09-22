'use strict';

/**
 * Pure helpers for the desktop main process. No electron import so this
 * module can be unit-tested with plain node --test.
 *
 * The desktop app manages its own DSH home at ~/.aishell (overridable via
 * DSH_HOME), separate from any ~/.dsh the user's own dsh CLI manages. The
 * bundled host runs on a dedicated loopback port range (3090+) that never
 * collides with the dsh CLI defaults (3080/3081).
 */

const fs = require('node:fs');
const http = require('node:http');
const net = require('node:net');
const path = require('node:path');

/** Loopback ports the plain dsh CLI owns (its defaults). Never taken. */
const RESERVED_PORTS = new Set([3080, 3081]);

/** Preferred loopback range for the desktop host. */
const DESKTOP_PORT_BASE = 3090;
const DESKTOP_PORT_SPAN = 100;

/** Marker file written into a profile directory this app seeded itself. */
const SEED_MARKER = '.aishell-desktop-seed.json';

/** Version stamp file produced by scripts/build-runtime.mjs. */
const RUNTIME_STAMP = 'VERSION.json';

/** Profile directory name under $DSH_HOME/profiles/. */
const PROFILE_NAME = 'aishell';

/**
 * Resolve the on-disk locations of the bundled runtime payload.
 * @param {string} resourcesRoot - process.resourcesPath when packaged.
 * @param {string} platform - process.platform.
 * @param {string} arch - process.arch.
 * @param {boolean} [packaged=true]
 */
function resolveRuntimePaths(resourcesRoot, platform, arch, packaged = true) {
  const runtimeRoot = path.join(resourcesRoot, 'runtime');
  if (!packaged) {
    // Dev mode: use the system Node (not Electron's bundled Node, which DSH
    // host rejects via its Electron version fingerprint check).
    const { execSync } = require('node:child_process');
    const systemNode = execSync('which node', { encoding: 'utf8' }).trim();
    return {
      runtimeRoot,
      nodeBin: systemNode,
      nodeHome: path.dirname(path.dirname(systemNode)),
      hostBin: path.join(runtimeRoot, 'host', 'node_modules', '@deepseek-ai', 'dsh', 'lib', 'bin.js'),
      profileSeed: path.join(runtimeRoot, 'profile'),
      stampFile: path.join(runtimeRoot, RUNTIME_STAMP),
    };
  }
  // Packaged: the per-platform Node was flattened to runtime/node by afterPack.
  const nodeRoot = path.join(runtimeRoot, 'node');
  return {
    runtimeRoot,
    nodeBin: platform === 'win32'
      ? path.join(nodeRoot, 'node.exe')
      : path.join(nodeRoot, 'bin', 'node'),
    nodeHome: nodeRoot,
    hostBin: path.join(runtimeRoot, 'host', 'node_modules', '@deepseek-ai', 'dsh', 'lib', 'bin.js'),
    profileSeed: path.join(runtimeRoot, 'profile'),
    stampFile: path.join(runtimeRoot, RUNTIME_STAMP),
  };
}

/**
 * Resolve the DSH home the desktop app manages: an explicit DSH_HOME wins,
 * otherwise ~/.aishell.
 * @param {NodeJS.ProcessEnv} env
 * @param {string} homedir
 */
function resolveDshHome(env, homedir) {
  const configured = env.DSH_HOME;
  if (configured === undefined || configured.trim() === '') return path.join(homedir, '.aishell');
  const trimmed = configured.trim();
  if (trimmed === '~') return homedir;
  if (trimmed.startsWith('~/') || trimmed.startsWith('~\\')) return path.join(homedir, trimmed.slice(2));
  return path.resolve(trimmed);
}

/**
 * Construct the environment for the spawned dsh host child. Prepends the
 * bundled Node bin to PATH and sets NODE_PATH so profile plugins resolve
 * peers without a terminal dsh run.
 * @param {string} home - resolved DSH_HOME.
 * @param {string} nodeHome - bundled node directory.
 * @param {string} [platform]
 * @param {NodeJS.ProcessEnv} [baseEnv]
 * @param {readonly string[]} [extraNodePaths]
 */
function childEnv(home, nodeHome, platform = process.platform, baseEnv = process.env, extraNodePaths = []) {
  const env = { ...baseEnv, DSH_HOME: home };
  const delimiter = platform === 'win32' ? ';' : ':';
  // In dev mode (running inside Electron) the binary is not under bin/.
  const nodeBinDir = process.versions.electron !== undefined
    ? nodeHome
    : (platform === 'win32' ? nodeHome : path.posix.join(nodeHome, 'bin'));

  // Normalize PATH (Windows exposes 'Path' sometimes).
  let existingPath = '';
  for (const key of Object.keys(env)) {
    if (key.toUpperCase() === 'PATH') {
      if (!existingPath && typeof env[key] === 'string' && env[key] !== '') existingPath = env[key];
      delete env[key];
    }
  }
  env.PATH = nodeBinDir + (existingPath ? delimiter + existingPath : '');
  delete env.ELECTRON_RUN_AS_NODE;

  // Normalize NODE_PATH.
  let existingNodePath = '';
  for (const key of Object.keys(env)) {
    if (key.toUpperCase() === 'NODE_PATH') {
      if (!existingNodePath && typeof env[key] === 'string' && env[key] !== '') existingNodePath = env[key];
      delete env[key];
    }
  }
  const nodePaths = [];
  for (const entry of extraNodePaths) {
    if (entry && !nodePaths.includes(entry)) nodePaths.push(entry);
  }
  if (existingNodePath) {
    for (const entry of existingNodePath.split(delimiter)) {
      if (entry && !nodePaths.includes(entry)) nodePaths.push(entry);
    }
  }
  if (nodePaths.length > 0) env.NODE_PATH = nodePaths.join(delimiter);

  return env;
}

/** Read a JSON stamp file; undefined when missing. */
function readStampFile(stampFile) {
  try {
    return JSON.parse(fs.readFileSync(stampFile, 'utf8'));
  } catch {
    return undefined;
  }
}

/**
 * Decide how the live profile relates to the bundled seed.
 * @returns {'seed' | 'reseed' | 'leave'}
 */
function profileAction(profileDir, stamp) {
  if (!fs.existsSync(path.join(profileDir, 'package.json'))) return 'seed';
  const marker = readStampFile(path.join(profileDir, SEED_MARKER));
  if (marker === undefined) return 'leave';
  return marker.stamp === stamp ? 'leave' : 'reseed';
}

/**
 * Copy the bundled seed profile into place. Only touches profiles this app
 * seeded; user-managed profiles are left alone. On reseed, the user's patch
 * layer survives.
 */
function applyProfileSeed(seedDir, profileDir, action, stamp, extra) {
  // On reseed the user's top-level patch layer (cordis.patch.yml at the
  // profile root) survives; everything else is replaced from the seed. The
  // filter receives the *source* path (under seedDir), so to detect the root
  // patch we compare its directory against seedDir — not profileDir, which
  // is the destination and would never match. Bundle patches at
  // node_modules/.../cordis.patch.yml live in a subdirectory of seedDir, so
  // they are copied like any other file and the host can read them.
  const isRootPatch = (source) => path.resolve(path.dirname(source)) === path.resolve(seedDir)
    && path.basename(source).startsWith('cordis.patch.yml');
  if (action === 'reseed') {
    for (const name of ['node_modules', 'package.json', 'pnpm-workspace.yaml', 'pnpm-lock.yaml']) {
      fs.rmSync(path.join(profileDir, name), { recursive: true, force: true });
    }
  }
  fs.mkdirSync(profileDir, { recursive: true });
  fs.cpSync(seedDir, profileDir, {
    recursive: true,
    dereference: true,
    filter: (source) => action !== 'reseed' || !isRootPatch(source),
  });
  const marker = { stamp, seededAt: new Date().toISOString(), ...extra };
  fs.writeFileSync(path.join(profileDir, SEED_MARKER), JSON.stringify(marker, null, 2) + '\n');
}

/** Probe whether the GUI answers at a URL. */
function probeGui(url, timeoutMs) {
  return new Promise((resolvePromise) => {
    const request = http.get(url, (response) => {
      response.resume();
      resolvePromise(response.statusCode !== undefined && response.statusCode < 500);
    });
    request.setTimeout(timeoutMs, () => { request.destroy(); resolvePromise(false); });
    request.on('error', () => resolvePromise(false));
  });
}

/** Ask the OS for a free loopback port. */
function findFreePort() {
  return new Promise((resolvePromise, rejectPromise) => {
    const server = net.createServer();
    server.once('error', rejectPromise);
    server.listen(0, '127.0.0.1', () => {
      const address = server.address();
      const port = typeof address === 'object' && address !== null ? address.port : 0;
      server.close(() => resolvePromise(port));
    });
  });
}

/** Bind-test one port. */
function isPortFree(port) {
  return new Promise((resolvePromise) => {
    const server = net.createServer();
    server.once('error', () => resolvePromise(false));
    server.listen(port, '127.0.0.1', () => server.close(() => resolvePromise(true)));
  });
}

/** Pick a loopback port: dedicated range first, then OS-assigned. */
async function findHostPort() {
  for (let port = DESKTOP_PORT_BASE; port < DESKTOP_PORT_BASE + DESKTOP_PORT_SPAN; port++) {
    if (await isPortFree(port)) return port;
  }
  for (;;) {
    const port = await findFreePort();
    if (!RESERVED_PORTS.has(port)) return port;
  }
}

/** Wait until the host serves the GUI, or fail. */
async function waitForGui(port, options) {
  const url = `http://127.0.0.1:${port}/`;
  const deadline = Date.now() + options.deadlineMs;
  for (;;) {
    if (!options.isAlive()) throw new Error('the host process exited before the GUI became ready');
    if (await probeGui(url, 1500)) return;
    if (Date.now() > deadline) throw new Error(`timed out after ${Math.round(options.deadlineMs / 1000)}s waiting for ${url}`);
    await new Promise((resolvePromise) => setTimeout(resolvePromise, 500));
  }
}

/** The host prints its tokenized GUI URL on this stdout line. */
const TOKEN_URL_PATTERN = /^dsh web: (\S+)(?: \(LAN: \S+\))?$/;

/** Extract the tokenized URL from a host stdout line. */
function parseTokenUrlLine(line) {
  const match = TOKEN_URL_PATTERN.exec(line);
  return match === null ? undefined : match[1];
}

/**
 * Ensure fallback module junctions for installed profile plugins so peer
 * dependencies resolve on boot without a terminal dsh run.
 */
function ensureProfileFallbacks(home, hostRuntimeDir) {
  const profileDir = path.join(home, 'profiles', PROFILE_NAME);
  const profilePkgFile = path.join(profileDir, 'package.json');
  if (!fs.existsSync(profilePkgFile)) return;

  let manifest;
  try { manifest = JSON.parse(fs.readFileSync(profilePkgFile, 'utf8')); } catch { return; }

  const bundles = manifest?.dsh?.profile?.bundles ?? [];
  const dependencies = Object.keys(manifest?.dependencies ?? {});
  const allPluginNames = new Set([...bundles, ...dependencies]);
  if (allPluginNames.size === 0) return;

  const candidateSourceDirs = [
    path.join(hostRuntimeDir, 'node_modules'),
    path.join(home, 'profiles', 'node_modules'),
  ];

  const profileModulesDir = path.join(profileDir, 'node_modules');
  const fallbackModulesDir = path.join(profileDir, '.dsh-module-fallback', 'node_modules');

  const ensureJunction = (target, linkPath) => {
    try {
      if (fs.existsSync(linkPath)) return;
      fs.mkdirSync(path.dirname(linkPath), { recursive: true });
      fs.symlinkSync(target, linkPath, 'junction');
    } catch { /* best-effort */ }
  };

  for (const pluginName of allPluginNames) {
    const pluginPkg = path.join(profileModulesDir, pluginName, 'package.json');
    if (!fs.existsSync(pluginPkg)) continue;
    let pkg;
    try { pkg = JSON.parse(fs.readFileSync(pluginPkg, 'utf8')); } catch { continue; }
    const peers = Object.keys(pkg.peerDependencies ?? {});
    for (const peer of peers) {
      const targetInProfile = path.join(profileModulesDir, peer);
      if (fs.existsSync(targetInProfile)) continue;
      for (const sourceRoot of candidateSourceDirs) {
        const candidate = path.join(sourceRoot, peer);
        if (fs.existsSync(candidate)) {
          const fallbackLink = path.join(fallbackModulesDir, peer);
          ensureJunction(candidate, fallbackLink);
          ensureJunction(fallbackLink, targetInProfile);
          break;
        }
      }
    }
  }
}

/**
 * Parse a Node.js SHASUMS256.txt into a name → hash map.
 * @param {string} text
 * @returns {Map<string, string>}
 */
function parseShasums(text) {
  const map = new Map();
  for (const line of text.split('\n')) {
    const match = /^([0-9a-f]{64})\s+(\S+)$/.exec(line.trim());
    if (match !== null) map.set(match[2], match[1]);
  }
  return map;
}

module.exports = {
  RESERVED_PORTS,
  DESKTOP_PORT_BASE,
  DESKTOP_PORT_SPAN,
  SEED_MARKER,
  RUNTIME_STAMP,
  PROFILE_NAME,
  resolveRuntimePaths,
  resolveDshHome,
  childEnv,
  readStampFile,
  profileAction,
  applyProfileSeed,
  probeGui,
  findFreePort,
  isPortFree,
  findHostPort,
  waitForGui,
  parseTokenUrlLine,
  parseShasums,
  ensureProfileFallbacks,
};
