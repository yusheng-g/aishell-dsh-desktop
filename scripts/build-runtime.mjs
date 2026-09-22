#!/usr/bin/env node
'use strict';

/**
 * Install the runtime payload (dsh host + preinstalled profile) with pinned
 * versions, then stage into resources/runtime/ for electron-builder's afterPack.
 *
 * Usage: node scripts/build-runtime.mjs
 */

import { spawnSync } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const desktopDir = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const runtimeSrc = path.join(desktopDir, 'runtime');
const stagingRoot = path.join(desktopDir, 'resources', 'runtime');

const PART_FILES = {
  host: ['package.json', 'pnpm-workspace.yaml', 'node_modules'],
  profile: ['package.json', 'pnpm-workspace.yaml', 'cordis.patch.yml', 'node_modules'],
};

function readPinnedVersion(part, packageName) {
  const manifest = JSON.parse(fs.readFileSync(path.join(runtimeSrc, part, 'package.json'), 'utf8'));
  const version = manifest.dependencies?.[packageName];
  if (version === undefined) throw new Error(part + '/package.json does not pin ' + packageName);
  return version;
}

function pnpmInstall(part) {
  console.log('[build-runtime] pnpm install in runtime/' + part);
  const spawnOptions = {
    cwd: path.join(runtimeSrc, part),
    env: { ...process.env },
    encoding: 'utf8',
    maxBuffer: 64 * 1024 * 1024,
    shell: process.platform === 'win32',
  };
  for (let attempt = 1; attempt <= 3; attempt++) {
    const result = spawnSync('pnpm', ['install', '--no-frozen-lockfile'], spawnOptions);
    if (result.status === 0) {
      console.log(String(result.stdout).split('\n').slice(-6).join('\n'));
      return;
    }
    console.log('[build-runtime] pnpm install failed (attempt ' + attempt + '/3), status=' + result.status);
    if (result.stderr) console.log(String(result.stderr).split('\n').slice(-15).join('\n'));
    if (attempt < 3) {
      Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, 15000);
    } else if (result.error) console.log(result.error);
  }
  throw new Error('pnpm install kept failing in runtime/' + part + ' after 3 attempts');
}

function removeBinDirs(root) {
  for (const entry of fs.readdirSync(root, { withFileTypes: true })) {
    if (!entry.isDirectory()) continue;
    const full = path.join(root, entry.name);
    if (entry.name === '.bin') fs.rmSync(full, { recursive: true, force: true });
    else removeBinDirs(full);
  }
}

/**
 * Resolve all symlinks into real files by repeated pass: cpSync's
 * dereference:true does not follow symlinks inside the copied target,
 * so each pass peels one layer. Repeat until no symlinks remain.
 */
function dereferenceSymlinks(root) {
  for (;;) {
    let found = false;
    const walk = (dir) => {
      const entries = fs.readdirSync(dir, { withFileTypes: true });
      for (const entry of entries) {
        const full = path.join(dir, entry.name);
        if (entry.isSymbolicLink()) {
          const target = fs.realpathSync(full);
          fs.rmSync(full);
          fs.cpSync(target, full, { recursive: true, dereference: true });
          found = true;
        } else if (entry.isDirectory()) {
          walk(full);
        }
      }
    };
    walk(root);
    if (!found) break;
  }
}

function assertNoSymlinks(root) {
  const offenders = [];
  const walk = (dir) => {
    for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
      const full = path.join(dir, entry.name);
      if (entry.isSymbolicLink()) offenders.push(path.relative(root, full));
      else if (entry.isDirectory()) walk(full);
    }
  };
  walk(root);
  if (offenders.length > 0) {
    throw new Error('staged payload contains symlinks: ' + offenders.slice(0, 5).join(', '));
  }
}

function stage(part) {
  const dest = path.join(stagingRoot, part);
  fs.rmSync(dest, { recursive: true, force: true });
  fs.mkdirSync(dest, { recursive: true });
  for (const name of PART_FILES[part]) {
    const source = path.join(runtimeSrc, part, name);
    if (!fs.existsSync(source)) {
      throw new Error('expected ' + path.join('runtime', part, name) + ' after pnpm install');
    }
    fs.cpSync(source, path.join(dest, name), { recursive: true, dereference: true });
  }
  removeBinDirs(path.join(dest, 'node_modules'));
  dereferenceSymlinks(path.join(dest, 'node_modules'));
  assertNoSymlinks(path.join(dest, 'node_modules'));
  console.log('[build-runtime] staged ' + part);
}

function assertRuntimeEntrypoints() {
  const hostBin = path.join(stagingRoot, 'host', 'node_modules', '@deepseek-ai', 'dsh', 'lib', 'bin.js');
  if (!fs.existsSync(hostBin)) throw new Error('staged host is missing ' + path.relative(desktopDir, hostBin));
  const bundlePatch = path.join(stagingRoot, 'profile', 'node_modules', '@huaweicloud', 'aishell-dsh-base', 'cordis.patch.yml');
  if (!fs.existsSync(bundlePatch)) throw new Error('staged profile is missing aishell-dsh-base bundle patch');
  const nodePayloads = [
    ['node-mac-arm64', [['bin', 'node'], ['bin', 'npm']]],
    ['node-mac-x64', [['bin', 'node'], ['bin', 'npm']]],
    ['node-win-x64', [['node.exe'], ['npm.cmd']]],
  ];
  for (const [dir, required] of nodePayloads) {
    for (const segments of required) {
      const bin = path.join(stagingRoot, dir, ...segments);
      if (!fs.existsSync(bin)) throw new Error('staged payload is missing ' + path.relative(desktopDir, bin));
    }
  }
}

function main() {
  const hostVersion = readPinnedVersion('host', '@deepseek-ai/dsh');
  const profileVersion = readPinnedVersion('profile', '@huaweicloud/aishell-dsh-base');

  pnpmInstall('host');
  pnpmInstall('profile');
  stage('host');
  stage('profile');
  assertRuntimeEntrypoints();

  const stamp = {
    host: '@deepseek-ai/dsh@' + hostVersion,
    profile: '@huaweicloud/aishell-dsh-base@' + profileVersion,
    builtAt: new Date().toISOString(),
  };
  fs.mkdirSync(stagingRoot, { recursive: true });
  fs.writeFileSync(path.join(stagingRoot, 'VERSION.json'), JSON.stringify(stamp, null, 2) + '\n');
  console.log('[build-runtime] runtime payload ready: ' + stamp.host + ' + ' + stamp.profile);
}

main();
