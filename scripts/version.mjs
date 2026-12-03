// YEAR.MONTH.N (2 = 2026: Dec 2026 = 2.12.1, Jan 2027 = 3.1.1); test zips and releases share N.
// Usage: node scripts/version.mjs zip <chrome|firefox|edge>... | release  (add a version like 2.12.7 to set it by hand)
import { execFileSync, execSync } from 'node:child_process';
import { readFileSync, writeFileSync } from 'node:fs';
import { dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

const root = resolve(dirname(fileURLToPath(import.meta.url)), '..');
const VERSION_FILES = ['package.json', 'package-lock.json'];
const [command, ...args] = process.argv.slice(2);

function fail(message) {
  console.error(message);
  process.exit(1);
}

function run(cmd) {
  try {
    execSync(cmd, { cwd: root, stdio: 'inherit' });
  } catch { /* the command already printed its error */
    fail(`Failed: ${cmd}`);
  }
}

const git = (...gitArgs) => execFileSync('git', gitArgs, { cwd: root, encoding: 'utf8' }).trim();
const readJson = (file) => JSON.parse(readFileSync(resolve(root, file), 'utf8'));
const parts = (v) => v.split('.').map(Number);
const isHigher = (a, b) => {
  const [x, y] = [parts(a), parts(b)];
  const i = x.findIndex((n, k) => n !== y[k]);
  return i >= 0 && x[i] > y[i];
};

const current = readJson('package.json').version;
const manual = args.find((a) => /^\d/.test(a));

// Stores reject a version that is not higher than the published one, so never go backwards
function nextVersion() {
  const now = new Date();
  const prefix = `${now.getFullYear() - 2024}.${now.getMonth() + 1}.`;
  const version = manual ?? (current.startsWith(prefix) ? `${prefix}${parts(current)[2] + 1}` : `${prefix}1`);
  if (!/^\d+\.\d+\.\d+$/.test(version) || !isHigher(version, current)) fail(`Version ${version} must look like 2.12.1 and be higher than ${current}.`);
  return version;
}

// Same edit npm version makes, without its commit and tag
function setVersion(version) {
  const lock = readJson('package-lock.json');
  lock.version = version;
  lock.packages[''].version = version;
  for (const [file, json] of [['package.json', { ...readJson('package.json'), version }], ['package-lock.json', lock]]) {
    writeFileSync(resolve(root, file), `${JSON.stringify(json, null, 2)}\n`);
  }
}

if (command === 'zip') {
  const browsers = args.filter((a) => ['chrome', 'firefox', 'edge'].includes(a));
  if (!browsers.length) fail('Usage: node scripts/version.mjs zip <chrome|firefox|edge>... [version]');
  const version = nextVersion();
  setVersion(version);
  for (const browser of browsers) run(browser === 'chrome' ? 'npx wxt zip' : `npx wxt zip -b ${browser}`);
} else if (command === 'release') {
  // Untracked files are ignored like npm version does: CI builds from the tag, so they never ship
  const changed = git('status', '--porcelain', '--untracked-files=no').split('\n').filter(Boolean).map((line) => line.slice(3));
  if (changed.some((file) => !VERSION_FILES.includes(file))) fail('Commit or stash your changes first: a release is built from committed code.');
  git('fetch', '--quiet', '--tags');
  // Otherwise the tag could reach GitHub while the branch push is rejected
  if (git('rev-list', '--count', 'HEAD..@{u}') !== '0') fail('This branch is behind its upstream: pull first.');
  // An untagged package.json version is the last test zip, so the build the client tested ships under its number
  const version = (manual || git('tag', '-l', `v${current}`)) ? nextVersion() : current;
  console.log(`Releasing ${version}`);
  run('npm test && npm run compile');
  setVersion(version);
  run(`git add ${VERSION_FILES.join(' ')}`);
  // Nothing to commit when the zip's version bump was already committed with the code
  if (git('diff', '--cached', '--name-only')) run(`git commit -m "Release v${version}"`);
  run(`git tag -a v${version} -m "Release v${version}"`);
  // Atomic: the tag starts the release workflow, so it must never land without its commit
  run('git push --atomic --follow-tags');
} else {
  fail('Usage: node scripts/version.mjs zip <chrome|firefox|edge>... | release [version]');
}
