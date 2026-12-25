// Refuses to check or build this app against another mediconnect-shared than the one recorded in ./shared-commit,
// the commit it was built and tested with (technical debt TD-6).
import { execFileSync } from 'node:child_process';
import { existsSync, readFileSync, realpathSync } from 'node:fs';
import { fileURLToPath } from 'node:url';

const path = (relative) => fileURLToPath(new URL(relative, import.meta.url));
const shared = path('../../shared');
const refuse = (message) => {
  console.error(`\nShared code check failed: ${message}\n`);
  process.exit(1);
};

const wanted = readFileSync(path('../shared-commit'), 'utf8').trim();
if (!/^[0-9a-f]{40}$/.test(wanted)) refuse('./shared-commit must hold one full commit hash of mediconnect-shared.');
// Without its own .git, git would answer for whatever repository lies around it.
if (!existsSync(`${shared}/.git`)) refuse(`${shared} is not a git checkout of mediconnect-shared, so its commit cannot be read.`);
const git = (...args) => execFileSync('git', ['-C', realpathSync(shared), ...args], { encoding: 'utf8' }).trim();

const found = git('rev-parse', 'HEAD');
if (found !== wanted) {
  refuse(`this app was built and tested with mediconnect-shared ${wanted}, but ../shared is at ${found}.
Either use the recorded one:  git -C ../shared checkout ${wanted} && pnpm -C ../shared build
or, once this app is built and tested with the new one, record it:  git -C ../shared rev-parse HEAD > shared-commit`);
}
const changed = git('status', '--porcelain', '--', 'packages');
if (changed) refuse(`../shared has changes that are not in commit ${wanted}:\n${changed}\nCommit them and record the new commit, or set them aside.`);
