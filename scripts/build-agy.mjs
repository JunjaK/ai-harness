#!/usr/bin/env node
// Antigravity (agy) native plugin bundle builder & installer CLI.
// Usage: node scripts/build-agy.mjs [--install | --out <dir>] [--install-path <path>] [--source <dir>]

import { realpathSync } from 'node:fs';
import { resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

import { buildAgyBundle, DEFAULT_AGY_INSTALL_DIR } from './lib/build-agy.mjs';

/**
 * Run the build-agy CLI.
 * @param {string[]} argv
 * @returns {number}
 */
export function runBuildAgyCli(argv = process.argv.slice(2)) {
  const valueOf = (/** @type {string} */ flag) => {
    const i = argv.indexOf(flag);
    return i !== -1 ? argv[i + 1] : argv.find((a) => a.startsWith(`${flag}=`))?.slice(flag.length + 1);
  };

  const outArg = valueOf('--out');
  const installPath = valueOf('--install-path');
  const sourceArg = valueOf('--source');
  const install = argv.includes('--install') || !outArg;
  const outDir = outArg ? resolve(outArg) : DEFAULT_AGY_INSTALL_DIR;

  try {
    const result = buildAgyBundle({
      ...(sourceArg ? { sourceRoot: resolve(sourceArg) } : {}),
      outDir,
      installPath,
    });
    const mode = install && !outArg ? 'Installed' : 'Built';
    console.log(`${mode} agy bundle: ${result.outDir} (${result.name} v${result.version}, ${result.skills} skills, ${result.agents} agents)`);
    return 0;
  } catch (error) {
    console.error(`✘ ${error instanceof Error ? error.message : String(error)}`);
    return 1;
  }
}

if (process.argv[1] && realpathSync.native(process.argv[1]) === realpathSync.native(fileURLToPath(import.meta.url))) {
  process.exitCode = runBuildAgyCli();
}
