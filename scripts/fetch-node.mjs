#!/usr/bin/env node
'use strict';

/**
 * Download official Node.js distributions for the desktop app, one directory
 * per shipped target under resources/runtime/node-<os>-<cpu>. Each download
 * is verified against the release's SHASUMS256.txt.
 *
 * Usage: node scripts/fetch-node.mjs [v24.20.0]
 */

import { createHash } from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { execFileSync } from 'node:child_process';
import { createRequire } from 'node:module';

const require = createRequire(import.meta.url);
const { parseShasums } = require('../src/runtime.cjs');

const DEFAULT_NODE_VERSION = 'v24.20.0';
const TARGETS = [
  { os: 'mac', cpu: 'arm64', ext: 'tar.gz', distOs: 'darwin' },
  { os: 'mac', cpu: 'x64', ext: 'tar.gz', distOs: 'darwin' },
  { os: 'win', cpu: 'x64', ext: 'zip', distOs: 'win' },
];

const desktopDir = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const outRoot = path.join(desktopDir, 'resources', 'runtime');

async function download(url, dest) {
  const response = await fetch(url, { redirect: 'follow' });
  if (!response.ok) throw new Error('download failed: ' + response.status + ' ' + url);
  const buffer = Buffer.from(await response.arrayBuffer());
  fs.writeFileSync(dest, buffer);
  return buffer;
}

function sha256(buffer) {
  return createHash('sha256').update(buffer).digest('hex');
}

function extract(archive, destDir) {
  fs.rmSync(destDir, { recursive: true, force: true });
  fs.mkdirSync(destDir, { recursive: true });
  if (archive.endsWith('.zip')) {
    // zip: use unzip (available on macOS/Linux) or PowerShell on Windows
    try {
      execFileSync('unzip', ['-q', archive, '-d', destDir], { stdio: 'inherit' });
    } catch {
      // Fallback: bsdtar can read zip on some systems
      execFileSync('tar', ['-xf', archive, '-C', destDir], { stdio: 'inherit' });
    }
  } else {
    // tar.gz: preserve symlinks (npm's bin/ links must survive)
    execFileSync('tar', ['-xzf', archive, '-C', destDir], { stdio: 'inherit' });
  }
}

async function main() {
  const version = process.argv[2] ?? DEFAULT_NODE_VERSION;
  const baseUrl = `https://nodejs.org/dist/${version}`;
  console.log('[fetch-node] downloading SHASUMS for ' + version);
  const shasumsText = await (await fetch(`${baseUrl}/SHASUMS256.txt`)).text();
  const shasums = parseShasums(shasumsText);

  for (const target of TARGETS) {
    const distName = `node-${version}-${target.distOs}-${target.cpu}.${target.ext}`;
    const expectedHash = shasums.get(distName);
    if (expectedHash === undefined) throw new Error('no SHASUM entry for ' + distName);

    const archivePath = path.join(outRoot, distName);
    const destDir = path.join(outRoot, `node-${target.os}-${target.cpu}`);

    if (fs.existsSync(path.join(destDir, 'bin', 'node')) || fs.existsSync(path.join(destDir, 'node.exe'))) {
      console.log('[fetch-node] ' + target.os + '-' + target.cpu + ' already present, skipping');
      continue;
    }

    console.log('[fetch-node] downloading ' + distName);
    fs.mkdirSync(outRoot, { recursive: true });
    const buffer = await download(`${baseUrl}/${distName}`, archivePath);
    const actualHash = sha256(buffer);
    if (actualHash !== expectedHash) throw new Error('SHA256 mismatch for ' + distName);

    console.log('[fetch-node] extracting to node-' + target.os + '-' + target.cpu);
    extract(archivePath, destDir);

    // The tarball extracts to node-<version>-<distOs>-<cpu>; flatten one level.
    const inner = path.join(destDir, `node-${version}-${target.distOs}-${target.cpu}`);
    if (fs.existsSync(inner)) {
      for (const entry of fs.readdirSync(inner)) {
        fs.renameSync(path.join(inner, entry), path.join(destDir, entry));
      }
      fs.rmdirSync(inner);
    }

    fs.unlinkSync(archivePath);
    const nodeBin = target.os === 'win' ? path.join(destDir, 'node.exe') : path.join(destDir, 'bin', 'node');
    if (!fs.existsSync(nodeBin)) throw new Error('extraction failed: ' + nodeBin + ' missing');
    console.log('[fetch-node] staged ' + target.os + '-' + target.cpu);
  }
  console.log('[fetch-node] done');
}

main().catch((error) => { console.error(error); process.exit(1); });
