'use strict';

/**
 * afterPack hook: copy the staged runtime payload into the packaged app.
 * electron-builder's extraResources would silently drop node_modules trees,
 * so we copy here with explicit existence assertions.
 */

const fs = require('node:fs');
const path = require('node:path');

const stagingRoot = path.join(__dirname, '..', 'resources', 'runtime');

const ARCH_NAMES = { 0: 'ia32', 1: 'x64', 2: 'armv7l', 3: 'arm64', 4: 'universal' };
const OS_NAMES = { darwin: 'mac', win32: 'win', linux: 'linux' };

function resourcesDir(context) {
  if (context.electronPlatformName === 'darwin') {
    const productName = context.packager.appInfo.productFilename;
    return path.join(context.appOutDir, `${productName}.app`, 'Contents', 'Resources');
  }
  return path.join(context.appOutDir, 'resources');
}

function copyPayload(source, destination) {
  if (!fs.existsSync(source)) {
    throw new Error(`after-pack: staged payload is missing: ${source} (run "pnpm run prepare-runtime" first)`);
  }
  fs.rmSync(destination, { recursive: true, force: true });
  fs.cpSync(source, destination, { recursive: true, dereference: true });
}

function assertDestFile(file) {
  if (!fs.existsSync(file)) {
    throw new Error(`after-pack: packaged app is missing ${file} — the runtime payload copy is broken`);
  }
}

exports.default = async function afterPack(context) {
  const os = OS_NAMES[context.electronPlatformName];
  const cpu = ARCH_NAMES[context.arch];
  if (os === undefined || cpu === undefined) {
    throw new Error(`after-pack: unsupported target ${context.electronPlatformName}-${context.arch}`);
  }
  const root = resourcesDir(context);
  const runtimeRoot = path.join(root, 'runtime');

  copyPayload(path.join(stagingRoot, 'host'), path.join(runtimeRoot, 'host'));
  copyPayload(path.join(stagingRoot, 'profile'), path.join(runtimeRoot, 'profile'));
  copyPayload(path.join(stagingRoot, `node-${os}-${cpu}`), path.join(runtimeRoot, 'node'));
  copyPayload(path.join(stagingRoot, 'VERSION.json'), path.join(runtimeRoot, 'VERSION.json'));

  assertDestFile(path.join(runtimeRoot, 'node', os === 'win' ? 'node.exe' : path.join('bin', 'node')));
  assertDestFile(path.join(runtimeRoot, 'node', os === 'win' ? 'npm.cmd' : path.join('bin', 'npm')));
  assertDestFile(path.join(runtimeRoot, 'host', 'node_modules', '@deepseek-ai', 'dsh', 'lib', 'bin.js'));
  assertDestFile(path.join(runtimeRoot, 'profile', 'node_modules', '@huaweicloud', 'aishell-dsh-base', 'cordis.patch.yml'));
  console.log(`[after-pack] runtime payload staged (${os}-${cpu})`);
};
