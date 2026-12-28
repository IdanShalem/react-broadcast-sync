import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { existsSync, readFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import path from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import test from 'node:test';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const pkg = JSON.parse(readFileSync(path.join(root, 'package.json'), 'utf8'));

const expectedExports = [
  'useBroadcastChannel',
  'BroadcastProvider',
  'useBroadcastProvider',
  'useSyncedState',
  'useTabPresence',
];

test('package.json declares types first in exports and points CJS to dist/index.cjs', () => {
  assert.equal(pkg.main, 'dist/index.cjs');
  assert.equal(pkg.module, 'dist/index.esm.js');
  assert.equal(pkg.types, 'dist/index.d.ts');

  const rootExport = pkg.exports?.['.'];
  assert.ok(rootExport && typeof rootExport === 'object', 'exports["."] must be defined');
  assert.equal(Object.keys(rootExport)[0], 'types', '"types" condition must come first');
  assert.equal(rootExport.types, './dist/index.d.ts');
  assert.equal(rootExport.import, './dist/index.esm.js');
  assert.equal(rootExport.require, './dist/index.cjs');

  assert.equal(existsSync(path.join(root, 'dist/index.d.ts')), true);
  assert.equal(existsSync(path.join(root, 'dist/index.esm.js')), true);
  assert.equal(existsSync(path.join(root, 'dist/index.cjs')), true);
});

test('CJS require() loads the package and exposes expected runtime exports', () => {
  const require = createRequire(import.meta.url);
  const byPackageName = require('react-broadcast-sync');
  const byFile = require(path.join(root, 'dist/index.cjs'));

  for (const name of expectedExports) {
    assert.equal(
      typeof byPackageName[name],
      'function',
      `CJS package require missing function export "${name}"`
    );
    assert.equal(
      typeof byFile[name],
      'function',
      `dist/index.cjs missing function export "${name}"`
    );
  }
});

test('ESM import() loads the package and exposes expected runtime exports', async () => {
  const byPackageName = await import('react-broadcast-sync');
  const byFile = await import(pathToFileURL(path.join(root, 'dist/index.esm.js')).href);

  for (const name of expectedExports) {
    assert.equal(
      typeof byPackageName[name],
      'function',
      `ESM package import missing function export "${name}"`
    );
    assert.equal(
      typeof byFile[name],
      'function',
      `dist/index.esm.js missing function export "${name}"`
    );
  }
});

test('ESM bundle evaluates cleanly in a process-less and require-less VM context', () => {
  const esmPath = path.join(root, 'dist/index.esm.js');
  const vmScript = `
    import { readFileSync } from 'node:fs';
    import vm from 'node:vm';
    import * as React from 'react';

    const code = readFileSync(process.env.ESM_BUNDLE_PATH, 'utf8');
    const context = vm.createContext({
      console,
      setTimeout,
      clearTimeout,
      setInterval,
      clearInterval,
    });
    if (vm.runInContext('typeof process', context) !== 'undefined') {
      throw new Error('Expected VM context to have no process global');
    }
    if (vm.runInContext('typeof require', context) !== 'undefined') {
      throw new Error('Expected VM context to have no require global');
    }

    const mod = new vm.SourceTextModule(code, { context, identifier: 'dist/index.esm.js' });
    await mod.link(async specifier => {
      if (specifier === 'react') {
        const exportNames = [...new Set(['default', ...Object.keys(React)])];
        const synthetic = new vm.SyntheticModule(
          exportNames,
          function () {
            this.setExport('default', React.default ?? React);
            for (const key of Object.keys(React)) {
              if (key !== 'default') this.setExport(key, React[key]);
            }
          },
          { context }
        );
        return synthetic;
      }
      throw new Error('Unexpected external specifier in ESM bundle: ' + specifier);
    });
    await mod.evaluate();

    for (const name of ${JSON.stringify(expectedExports)}) {
      if (typeof mod.namespace[name] !== 'function') {
        throw new Error('Missing function export after VM evaluation: ' + name);
      }
    }
  `;

  const result = spawnSync(
    process.execPath,
    ['--experimental-vm-modules', '--input-type=module', '-e', vmScript],
    {
      cwd: root,
      env: { ...process.env, ESM_BUNDLE_PATH: esmPath },
      encoding: 'utf8',
    }
  );

  assert.equal(
    result.status,
    0,
    `Process-less ESM VM evaluation failed:\nstdout: ${result.stdout}\nstderr: ${result.stderr}`
  );
});
