#!/usr/bin/env node
'use strict';

/**
 * Configure the Expo-generated Android project for a signed release build.
 *
 * `npx expo prebuild` generates a release build type that falls back to the
 * debug keystore, and a static versionCode. This script runs right after
 * prebuild in CI and rewrites the generated `android/app/build.gradle`:
 *
 *   - adds a `release` signingConfig fed from the keystore environment
 *     (ANDROID_KEYSTORE_PATH/PASSWORD, ANDROID_KEY_ALIAS/ANDROID_KEY_PASSWORD),
 *     so the release build is signed with the real key rather than the debug key;
 *   - points the `release` build type at that signingConfig;
 *   - sets `versionCode` from ANDROID_VERSION_CODE so every CI build is
 *     installable over the previous one.
 *
 * It fails closed when the generated template no longer has the expected
 * shape, so a debug-signed build can never be uploaded as the "release" APK.
 * The keystore file and passwords are only read from the environment; nothing
 * is written into the repository.
 */

const fs = require('node:fs');

const SIGNING_CONFIGS = 'signingConfigs {';
const BUILD_TYPES = 'buildTypes {';
const DEBUG_SIGNING_LINE = 'signingConfig signingConfigs.debug';
const RELEASE_SIGNING_LINE = 'signingConfig signingConfigs.release';

/** Locate a `name { ... }` block and return the indices of header, brace, and close. */
function findBlock(source, marker) {
  const start = source.indexOf(marker);
  if (start < 0) {
    throw new Error(`generated app/build.gradle is missing "${marker}"; refusing to guess`);
  }
  if (source.indexOf(marker, start + marker.length) >= 0) {
    throw new Error(`generated app/build.gradle has more than one "${marker}"; refusing to guess`);
  }
  const open = source.indexOf('{', start);
  if (open < 0) throw new Error(`malformed "${marker}" block`);
  let depth = 0;
  for (let index = open; index < source.length; index += 1) {
    if (source[index] === '{') depth += 1;
    else if (source[index] === '}') {
      depth -= 1;
      if (depth === 0) return { start, open, close: index };
    }
  }
  throw new Error(`unterminated "${marker}" block`);
}

function releaseSigningBlock() {
  return [
    '        release {',
    '            storeFile file(System.getenv("ANDROID_KEYSTORE_PATH"))',
    '            storePassword System.getenv("ANDROID_KEYSTORE_PASSWORD")',
    '            keyAlias System.getenv("ANDROID_KEY_ALIAS")',
    '            keyPassword System.getenv("ANDROID_KEY_PASSWORD")',
    '        }',
  ].join('\n');
}

/**
 * Apply the release signing/versionCode changes to build.gradle source.
 * Pure and idempotent so it can be unit-tested without an Android toolchain.
 */
function configureBuildGradle(source, options) {
  const versionCode = options && options.versionCode;
  if (!Number.isInteger(versionCode) || versionCode <= 0) {
    throw new Error('versionCode must be a positive integer');
  }

  let output = source;

  const signing = findBlock(output, SIGNING_CONFIGS);
  const signingBody = output.slice(signing.open, signing.close + 1);
  if (!/\n\s*release\s*\{/.test(signingBody)) {
    const closeLine = output.lastIndexOf('\n', signing.close);
    if (closeLine < signing.open) throw new Error('malformed signingConfigs block');
    output =
      output.slice(0, closeLine) +
      '\n\n' + releaseSigningBlock() +
      output.slice(closeLine);
  }

  const buildTypes = findBlock(output, BUILD_TYPES);
  const releaseStart = output.indexOf('release {', buildTypes.open);
  if (releaseStart < 0 || releaseStart > buildTypes.close) {
    throw new Error('generated app/build.gradle has no release build type; refusing to guess');
  }
  const releaseBlock = findBlock(output.slice(releaseStart), 'release {');
  const releaseEnd = releaseStart + releaseBlock.close;
  const releaseBody = output.slice(releaseStart, releaseEnd + 1);
  if (releaseBody.includes(RELEASE_SIGNING_LINE)) {
    // Already configured (idempotent re-run): nothing to change.
  } else if (releaseBody.includes(DEBUG_SIGNING_LINE)) {
    output =
      output.slice(0, releaseStart) +
      releaseBody.replace(DEBUG_SIGNING_LINE, RELEASE_SIGNING_LINE) +
      output.slice(releaseEnd + 1);
  } else {
    throw new Error('release build type has no signingConfig line; refusing to guess');
  }

  const versionMatches = [...output.matchAll(/(^|\n)([ \t]*versionCode[ \t]+)(\d+)/g)];
  if (versionMatches.length !== 1) {
    throw new Error('expected exactly one versionCode line in app/build.gradle');
  }
  const match = versionMatches[0];
  const replacement = `${match[1]}${match[2]}${versionCode}`;
  output = output.slice(0, match.index) + replacement + output.slice(match.index + match[0].length);

  return output;
}

function main() {
  const target = process.argv[2];
  if (!target) {
    console.error('usage: node scripts/configure-android-release.js android/app/build.gradle');
    process.exitCode = 2;
    return;
  }
  const versionCode = Number(process.env.ANDROID_VERSION_CODE);
  if (!Number.isInteger(versionCode) || versionCode <= 0) {
    console.error('ANDROID_VERSION_CODE must be a positive integer');
    process.exitCode = 2;
    return;
  }
  if (!process.env.ANDROID_KEYSTORE_PATH) {
    console.error('ANDROID_KEYSTORE_PATH must point at the decoded release keystore');
    process.exitCode = 2;
    return;
  }
  const source = fs.readFileSync(target, 'utf8');
  const updated = configureBuildGradle(source, { versionCode });
  fs.writeFileSync(target, updated);
  console.log(`configured ${target}: release signing + versionCode ${versionCode}`);
}

if (require.main === module) main();

module.exports = { configureBuildGradle };
