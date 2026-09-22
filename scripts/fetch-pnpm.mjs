#!/usr/bin/env node
'use strict';

/**
 * Download the pnpm standalone binary into each staged Node distribution
 * so in-app dsh plugin flows work with zero preinstalled tooling.
 *
 * Uses the system node/npm (not the cross-compiled target node) to install
 * pnpm into each target directory via --prefix.
 *
 * Usage: node scripts/fetch-pnpm.mjs
 */

import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { execFileSync } from 'node:child_process';

const desktopDir = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const runtimeRoot = path.join(desktopDir, 'resources', 'runtime');

const PNPM_VERSION = '9.15.0';
const TARGETS = [
  { dir: 'node-mac-arm64', binPath: ['bin', 'pnpm'] },
  { dir: 'node-mac-x64', binPath: ['bin', 'pnpm'] },
  { dir: 'node-win-x64', binPath: ['pnpm.cmd'] },
];

async function main() {
  for (const target of TARGETS) {
    const nodeDir = path.join(runtimeRoot, target.dir);
    if (!fs.existsSync(nodeDir)) {
      console.log('[fetch-pnpm] skipping ' + target.dir + ' (run fetch-node first)');
      continue;
    }
    const pnpmBin = path.join(nodeDir, ...target.binPath);
    if (fs.existsSync(pnpmBin)) {
      console.log('[fetch-pnpm] ' + target.dir + ' already has pnpm, skipping');
      continue;
    }

    console.log('[fetch-pnpm] installing pnpm@' + PNPM_VERSION + ' into ' + target.dir);
    // Use the system npm (not the cross-compiled target node) with --prefix
    // to install pnpm into the target directory.
    execFileSync('npm', ['install', '-g', 'pnpm@' + PNPM_VERSION, '--prefix', nodeDir], {
      stdio: 'inherit',
    });

    if (!fs.existsSync(pnpmBin)) {
      // pnpm installs to lib/node_modules/pnpm; create a wrapper script.
      const pnpmDir = path.join(nodeDir, 'lib', 'node_modules', 'pnpm');
      if (fs.existsSync(pnpmDir)) {
        const nodeExe = target.dir === 'node-win-x64' ? 'node.exe' : 'node';
        const nodePath = path.join(nodeDir, target.dir === 'node-win-x64' ? '' : 'bin', nodeExe);
        if (target.dir === 'node-win-x64') {
          fs.writeFileSync(pnpmBin, `@"${nodePath}" "${pnpmDir}\\bin\\pnpm.cjs" %*\n`);
        } else {
          fs.writeFileSync(pnpmBin, `#!/bin/sh\n"${nodePath}" "${pnpmDir}/bin/pnpm.cjs" "$@"\n`);
          fs.chmodSync(pnpmBin, 0o755);
        }
      }
    }

    if (!fs.existsSync(pnpmBin)) throw new Error('pnpm not found at ' + pnpmBin + ' after install');
    console.log('[fetch-pnpm] staged pnpm for ' + target.dir);
  }
  console.log('[fetch-pnpm] done');
}

main().catch((error) => { console.error(error); process.exit(1); });
