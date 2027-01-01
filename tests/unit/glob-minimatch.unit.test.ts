/**
 * Regression test for the Shape C minimatch/glob remediation (ISSUE-49).
 *
 * The IRISC-43 findings comment (263fa5c7) measured that a forced minimatch-11
 * override alone leaves glob 10.5.0 silently matching nothing while every jest
 * suite stays green. This suite pins the resolved package API on a synthetic
 * fixture so the same silent breakage cannot return: brace expansion, ignore
 * handling, sync/async agreement and test-exclude's collection paths are
 * asserted directly, not inferred from a green jest run.
 */
const fs = require('fs');
const os = require('os');
const path = require('path');

const glob = require('glob');
const minimatch = require('minimatch');
const testExcludeLegacy = require('test-exclude');

const FIXTURE_FILES = [
  'a/one.ts',
  'a/two.tsx',
  'a/three.js',
  'b/four.ts',
  'b/five.tsx',
  'node_modules/ignored.ts',
  'node_modules/pkg/index.js',
];

function writeFixture() {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'glob-minimatch-'));
  for (const relative of FIXTURE_FILES) {
    const absolute = path.join(root, relative);
    fs.mkdirSync(path.dirname(absolute), { recursive: true });
    fs.writeFileSync(absolute, '// fixture\n');
  }
  return root;
}

function sorted(values: string[]): string[] {
  return [...values].sort();
}

function resolveNestedTestExclude(): any {
  // test-exclude 7.0.2 is nested for the jest 30 / babel-plugin-istanbul 8
  // consumers; the hoisted root copy is the preserved 6.0.0 legacy path.
  const jestConfigDir = path.dirname(require.resolve('jest-config/package.json'));
  return require(path.join(jestConfigDir, 'node_modules', 'test-exclude'));
}

describe('minimatch/glob Shape C resolution', () => {
  let root: string;

  beforeAll(() => {
    root = writeFixture();
  });

  afterAll(() => {
    fs.rmSync(root, { recursive: true, force: true });
  });

  it('resolves the pinned glob and a non-advisory minimatch', () => {
    expect(require('glob/package.json').version).toBe('15.0.20');

    const minimatchVersion: string = require('minimatch/package.json').version;
    const [major, minor, patch] = minimatchVersion.split('.').map(Number);
    expect(major).toBe(11);
    expect(minor * 1000 + patch).toBeGreaterThanOrEqual(31);
  });

  it('keeps brace expansion working for glob and globSync', async () => {
    const pattern = 'a/**/*.{ts,tsx}';
    const asynchronous = await glob.glob(pattern, { cwd: root });
    const synchronous = glob.globSync(pattern, { cwd: root });

    expect(sorted(asynchronous)).toEqual(['a/one.ts', 'a/two.tsx']);
    expect(sorted(synchronous)).toEqual(sorted(asynchronous));
  });

  it('applies ignore patterns and keeps sync and async in agreement', async () => {
    const pattern = '**/*.{ts,tsx,js}';
    const options = { cwd: root, ignore: ['**/node_modules/**'] };
    const asynchronous = await glob.glob(pattern, options);
    const synchronous = glob.globSync(pattern, options);
    const expected = ['a/one.ts', 'a/three.js', 'a/two.tsx', 'b/five.tsx', 'b/four.ts'];

    expect(sorted(asynchronous)).toEqual(expected);
    expect(sorted(synchronous)).toEqual(expected);
    expect(asynchronous).not.toContain('node_modules/ignored.ts');
  });

  it('keeps the minimatch 11 matcher surface working', () => {
    expect(minimatch.minimatch('a/one.ts', 'a/**/*.ts')).toBe(true);
    expect(minimatch.minimatch('b/four.js', 'a/**/*.ts')).toBe(false);
  });

  it('keeps test-exclude 7.0.2 shouldInstrument and globSync on baseline', () => {
    const TestExclude = resolveNestedTestExclude();
    const exclude = new TestExclude({
      cwd: root,
      include: ['a/**/*.{ts,tsx}'],
      exclude: ['**/node_modules/**'],
    });

    expect(exclude.shouldInstrument(path.join(root, 'a/one.ts'))).toBe(true);
    expect(exclude.shouldInstrument(path.join(root, 'a/two.tsx'))).toBe(true);
    expect(exclude.shouldInstrument(path.join(root, 'node_modules/ignored.ts'))).toBe(false);
    expect(sorted(exclude.globSync())).toEqual(['a/one.ts', 'a/two.tsx']);
  });

  it('preserves the test-exclude 6.0.0 legacy path', () => {
    expect(require('test-exclude/package.json').version).toBe('6.0.0');

    const exclude = new testExcludeLegacy({
      cwd: root,
      include: ['a/**/*.{ts,tsx}'],
      exclude: ['**/node_modules/**'],
    });

    expect(exclude.shouldInstrument(path.join(root, 'a/one.ts'))).toBe(true);
    expect(exclude.shouldInstrument(path.join(root, 'node_modules/ignored.ts'))).toBe(false);
    expect(sorted(exclude.globSync())).toEqual(['a/one.ts', 'a/two.tsx']);
  });
});
