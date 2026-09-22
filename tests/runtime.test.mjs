'use strict';

import { test } from 'node:test';
import assert from 'node:assert';
import path from 'node:path';
import fs from 'node:fs';
import os from 'node:os';
import {
  resolveDshHome,
  resolveRuntimePaths,
  parseTokenUrlLine,
  findFreePort,
  isPortFree,
  applyProfileSeed,
  profileAction,
  PROFILE_NAME,
  DESKTOP_PORT_BASE,
} from '../src/runtime.cjs';

test('resolveDshHome defaults to ~/.aishell', () => {
  const home = resolveDshHome({}, '/home/user');
  assert.strictEqual(home, path.join('/home/user', '.aishell'));
});

test('resolveDshHome respects DSH_HOME env', () => {
  const home = resolveDshHome({ DSH_HOME: '/custom/path' }, '/home/user');
  assert.strictEqual(home, '/custom/path');
});

test('resolveDshHome expands ~', () => {
  const home = resolveDshHome({ DSH_HOME: '~/myshell' }, '/home/user');
  assert.strictEqual(home, path.join('/home/user', 'myshell'));
});

test('resolveRuntimePaths returns correct paths', () => {
  const r = resolveRuntimePaths('/resources', 'darwin', 'arm64', true);
  assert.strictEqual(r.nodeBin, path.join('/resources', 'runtime', 'node', 'bin', 'node'));
  assert.strictEqual(r.hostBin, path.join('/resources', 'runtime', 'host', 'node_modules', '@deepseek-ai', 'dsh', 'lib', 'bin.js'));
  assert.strictEqual(r.profileSeed, path.join('/resources', 'runtime', 'profile'));
});

test('resolveRuntimePaths windows node.exe', () => {
  const r = resolveRuntimePaths('/resources', 'win32', 'x64', true);
  assert.strictEqual(r.nodeBin, path.join('/resources', 'runtime', 'node', 'node.exe'));
});

test('parseTokenUrlLine extracts URL', () => {
  assert.strictEqual(parseTokenUrlLine('dsh web: http://127.0.0.1:3090/?token=abc'), 'http://127.0.0.1:3090/?token=abc');
  assert.strictEqual(parseTokenUrlLine('dsh web: http://127.0.0.1:3090/?token=abc (LAN: 192.168.1.1:3090)'), 'http://127.0.0.1:3090/?token=abc');
  assert.strictEqual(parseTokenUrlLine('some other line'), undefined);
});

test('PROFILE_NAME is aishell', () => {
  assert.strictEqual(PROFILE_NAME, 'aishell');
});

test('DESKTOP_PORT_BASE is 3090', () => {
  assert.strictEqual(DESKTOP_PORT_BASE, 3090);
});

test('findFreePort returns a usable port', async () => {
  const port = await findFreePort();
  assert.ok(port > 0 && port < 65536);
  assert.strictEqual(await isPortFree(port), true);
});

test('applyProfileSeed reseed preserves the user root patch, recopies bundle patch', () => {
  // Build a fake seed dir with: root cordis.patch.yml + a bundle copy inside
  // node_modules/@huaweicloud/aishell-dsh-base/cordis.patch.yml + package.json.
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'aishell-seed-'));
  const seedDir = path.join(tmp, 'seed');
  const profileDir = path.join(tmp, 'profile');
  const seedBundleDir = path.join(seedDir, 'node_modules', '@huaweicloud', 'aishell-dsh-base');
  fs.mkdirSync(seedBundleDir, { recursive: true });
  fs.writeFileSync(path.join(seedDir, 'package.json'), '{}');
  fs.writeFileSync(path.join(seedDir, 'cordis.patch.yml'), '- seed root\n');
  fs.writeFileSync(path.join(seedBundleDir, 'cordis.patch.yml'), '- seed bundle\n');

  // First seed: everything copies.
  applyProfileSeed(seedDir, profileDir, 'seed', 'stamp-1', {});
  assert.strictEqual(
    fs.readFileSync(path.join(profileDir, 'cordis.patch.yml'), 'utf8'),
    '- seed root\n',
    'initial seed copies the root patch',
  );

  // User edits the root patch.
  const userPatch = '- my custom patch\n';
  fs.writeFileSync(path.join(profileDir, 'cordis.patch.yml'), userPatch);

  // Reseed with a new stamp: root patch must survive, bundle patch recopied.
  applyProfileSeed(seedDir, profileDir, 'reseed', 'stamp-2', {});
  assert.strictEqual(
    fs.readFileSync(path.join(profileDir, 'cordis.patch.yml'), 'utf8'),
    userPatch,
    'reseed must preserve the user root patch',
  );
  assert.strictEqual(
    fs.readFileSync(path.join(profileDir, 'node_modules', '@huaweicloud', 'aishell-dsh-base', 'cordis.patch.yml'), 'utf8'),
    '- seed bundle\n',
    'reseed must recopy the bundle patch (not skip it)',
  );

  fs.rmSync(tmp, { recursive: true, force: true });
});

test('profileAction returns seed/reseed/leave correctly', () => {
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'aishell-action-'));
  const profileDir = path.join(tmp, 'profile');
  const seedDir = path.join(tmp, 'seed-mock');
  fs.mkdirSync(seedDir, { recursive: true });
  fs.writeFileSync(path.join(seedDir, 'package.json'), '{}');

  // No package.json in profile → seed.
  assert.strictEqual(profileAction(profileDir, 'stamp'), 'seed');
  // Seed it, marker matches → leave.
  applyProfileSeed(seedDir, profileDir, 'seed', 'stamp-x', {});
  assert.strictEqual(profileAction(profileDir, 'stamp-x'), 'leave');
  // Stamp mismatch → reseed.
  assert.strictEqual(profileAction(profileDir, 'stamp-y'), 'reseed');
  fs.rmSync(tmp, { recursive: true, force: true });
});
