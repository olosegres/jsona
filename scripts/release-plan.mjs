#!/usr/bin/env node
// Decides what the release workflow (.github/workflows/publish.yml) releases: the version, whether package.json must be bumped,
// the notes. Pure logic in `planRelease`; `collectReleaseFacts` reads git, `readRegistry` the npm registry; the CLI ties them up.
//
// Policy (DEVELOPMENT.md § Releases):
//   - the last release is npm's `latest`; its tag `v<latest>` must be on master, else every run stops (an unfinished release);
//   - nothing in the shipped paths (shippedPaths) differs from that tag → no release (unless `force`, then a patch), whatever the
//     commits since say;
//   - the bump level comes from the Conventional Commits that touched the shipped paths: `feat` → minor, anything else → patch;
//   - a breaking change (`type!:`, also `perf-fix!:`, or a `BREAKING CHANGE:` footer) is released only by a dispatch with bump=major;
//   - package.json carrying a version npm does not have yet (bumped by hand) is released as is, when it is at least the bump the
//     commits need.
import { execFileSync } from 'node:child_process';
import { appendFileSync, readFileSync, writeFileSync } from 'node:fs';
import { pathToFileURL } from 'node:url';

export const shippedPaths = ['src/', 'package.json', 'rollup.config.js', 'tsconfig.json'];

const bumpLevels = ['auto', 'patch', 'minor', 'major'];
const levelOrder = ['patch', 'minor', 'major'];
const conventionalHeader = /^([\w-]+)(\([^)]*\))?(!)?:/;
const breakingFooter = /^BREAKING[ -]CHANGE:/m;
const commitSeparator = '\u001e';
const fieldSeparator = '\u001f';

export function classifyCommit({ subject, body = '' }) {
    const header = conventionalHeader.exec(subject);
    if (header?.[3] || breakingFooter.test(body)) {
        return 'major';
    }
    return header?.[1] === 'feat' ? 'minor' : 'patch';
}

export function incrementVersion(version, level) {
    const parts = parseVersion(version);
    if (level === 'major') return `${parts[0] + 1}.0.0`;
    if (level === 'minor') return `${parts[0]}.${parts[1] + 1}.0`;
    return `${parts[0]}.${parts[1]}.${parts[2] + 1}`;
}

function parseVersion(version) {
    const match = /^(\d+)\.(\d+)\.(\d+)$/.exec(version);
    if (!match) {
        throw new Error(`"${version}" is not a plain x.y.z version: only those are released automatically.`);
    }
    return match.slice(1).map(Number);
}

function compareVersions(left, right) {
    const leftParts = parseVersion(left);
    const rightParts = parseVersion(right);
    for (let index = 0; index < 3; index += 1) {
        if (leftParts[index] !== rightParts[index]) {
            return leftParts[index] - rightParts[index];
        }
    }
    return 0;
}

function getHighestLevel(levels) {
    return levels.reduce((highest, level) => (levelOrder.indexOf(level) > levelOrder.indexOf(highest) ? level : highest), 'patch');
}

function getRecoverySteps(latestVersion) {
    return (
        `Finish the release of ${latestVersion} first: re-run the failed jobs of its release run (the run is linked from the ` +
        `version's provenance on npmjs.com), or by hand (DEVELOPMENT.md § When a release did not finish).`
    );
}

/**
 * @param {object} input
 * @param {string} input.currentVersion package.json's version on master's head
 * @param {string} input.latestVersion npm's `latest`: the last release
 * @param {string[]} input.publishedVersions every version npm has
 * @param {{isPresent: boolean, isOnMaster: boolean}} input.latestTag the tag `v<latestVersion>`
 * @param {boolean} input.hasShippedChanges whether any shipped path differs between that tag and master's head
 * @param {{subject: string, body?: string}[]} input.commits the commits since that tag that touched a shipped path
 * @param {'auto'|'patch'|'minor'|'major'} input.bump
 * @param {boolean} input.force
 * @returns {{kind: 'release', version: string, needsBump: boolean, level: string} | {kind: 'skip', reason: string}}
 */
export function planRelease({ currentVersion, latestVersion, publishedVersions, latestTag, hasShippedChanges, commits, bump, force }) {
    if (!bumpLevels.includes(bump)) {
        throw new Error(`Unknown bump "${bump}": one of ${bumpLevels.join(', ')}.`);
    }
    if (!latestTag.isPresent || !latestTag.isOnMaster) {
        throw new Error(
            `npm's latest version ${latestVersion} has no tag v${latestVersion} on master. ${getRecoverySteps(latestVersion)}`,
        );
    }
    // No shipped file differs from the last release (a change and its revert): the commits ship nothing, their levels do not count.
    const neededLevel = hasShippedChanges ? getHighestLevel(commits.map(classifyCommit)) : 'patch';
    if (neededLevel === 'major' && bump !== 'major') {
        throw new Error('A breaking change is waiting to ship: a major version is released only by a dispatch with bump=major.');
    }

    if (currentVersion !== latestVersion) {
        if (publishedVersions.includes(currentVersion) || compareVersions(currentVersion, latestVersion) < 0) {
            throw new Error(`package.json carries ${currentVersion}, which is not newer than npm's latest ${latestVersion}.`);
        }
        const requiredLevel = bump === 'auto' ? neededLevel : bump;
        const requiredVersion = incrementVersion(latestVersion, requiredLevel);
        const isEnough = bump === 'auto' ? compareVersions(currentVersion, requiredVersion) >= 0 : currentVersion === requiredVersion;
        if (!isEnough) {
            throw new Error(
                `package.json carries ${currentVersion} (bumped by hand), but this release needs ${requiredVersion} (${requiredLevel}): ` +
                    `set it with \`npm version ${requiredVersion} --no-git-tag-version\`, commit to master and run again.`,
            );
        }
        return { kind: 'release', version: currentVersion, needsBump: false, level: 'as-is' };
    }

    let level = bump;
    if (bump === 'auto') {
        if (!hasShippedChanges && !force) {
            return { kind: 'skip', reason: `Nothing shipped changed since ${latestVersion}.` };
        }
        level = neededLevel;
    }
    const version = incrementVersion(latestVersion, level);
    if (publishedVersions.includes(version)) {
        throw new Error(`npm has ${version} already, but its latest is ${latestVersion}. ${getRecoverySteps(version)}`);
    }
    return { kind: 'release', version, needsBump: true, level };
}

function runGit(cwd, args) {
    return execFileSync('git', args, { cwd, encoding: 'utf8' }).trim();
}

function tryGit(cwd, args) {
    try {
        return { isOk: true, output: runGit(cwd, args) };
    } catch {
        return { isOk: false, output: '' };
    }
}

/** What git says about the last release `v<latestVersion>` and the changes since it, up to `headRef`. */
export function collectReleaseFacts({ cwd, latestVersion, headRef = 'HEAD', masterRef = 'origin/master' }) {
    const tag = `v${latestVersion}`;
    const tagCommit = tryGit(cwd, ['rev-parse', '--verify', '--quiet', `refs/tags/${tag}^{commit}`]);
    if (!tagCommit.isOk) {
        return { latestTag: { isPresent: false, isOnMaster: false }, hasShippedChanges: false, commits: [] };
    }
    const isOnMaster = tryGit(cwd, ['merge-base', '--is-ancestor', tagCommit.output, masterRef]).isOk;
    const range = `${tagCommit.output}..${headRef}`;
    const changedFiles = runGit(cwd, ['diff', '--name-only', tagCommit.output, headRef, '--', ...shippedPaths]);
    const log = runGit(cwd, [
        'log',
        `--format=%H${fieldSeparator}%s${fieldSeparator}%b${commitSeparator}`,
        range,
        '--',
        ...shippedPaths,
    ]);
    const commits = log
        .split(commitSeparator)
        .map((entry) => entry.trim())
        .filter(Boolean)
        .map((entry) => {
            const [hash, subject, body] = entry.split(fieldSeparator);
            return { hash, subject, body };
        });
    return { latestTag: { isPresent: true, isOnMaster }, hasShippedChanges: changedFiles !== '', commits };
}

/** npm's `latest` and every version; an unreachable registry or an unknown package fails the run. */
export async function readRegistry(name) {
    const response = await fetch(`https://registry.npmjs.org/${name}`, { signal: AbortSignal.timeout(30_000) });
    if (!response.ok) {
        throw new Error(`The npm registry answered ${response.status} for ${name}.`);
    }
    const document = await response.json();
    return { latestVersion: document['dist-tags'].latest, publishedVersions: Object.keys(document.versions) };
}

function formatNotes(latestVersion, cwd) {
    const log = runGit(cwd, ['log', '--no-merges', `--format=%h${fieldSeparator}%s`, `v${latestVersion}..HEAD`]);
    const lines = log
        .split('\n')
        .filter(Boolean)
        .map((line) => line.split(fieldSeparator))
        .filter(([, subject]) => !/^\d+\.\d+\.\d+$/.test(subject) && !subject.startsWith('chore(release):'))
        .map(([hash, subject]) => `- ${subject} (${hash})`);
    return `## What's changed since ${latestVersion}\n\n${lines.join('\n') || '- Maintenance release.'}\n`;
}

function writeOutputs(outputs) {
    const lines = Object.entries(outputs).map(([key, value]) => `${key}=${value}`);
    if (process.env.GITHUB_OUTPUT) {
        appendFileSync(process.env.GITHUB_OUTPUT, `${lines.join('\n')}\n`);
    }
    console.log(lines.join('\n'));
}

/**
 * On a re-run of the release job: whether `tag` is on GitHub already as exactly what this run pushes. As-is release: the tag is the
 * run's commit itself. Bumped release: its one parent is the run's commit and its tree is the index the caller prepared (the run's
 * commit plus `npm version` staged), so a tag that also carries any other change is refused. Either way it must be on master.
 * @returns {boolean} true = the tag is this release's (nothing to push); false = no such tag yet
 */
export function verifyExistingTag({ cwd, tag, runSha, needsBump, masterRef = 'origin/master' }) {
    const tagCommit = tryGit(cwd, ['rev-parse', '--verify', '--quiet', `refs/tags/${tag}^{commit}`]);
    if (!tagCommit.isOk) {
        return false;
    }
    const tagged = tagCommit.output;
    const fail = (reason) => {
        throw new Error(`${tag} on GitHub points at ${tagged}, which ${reason}. Finish by hand: DEVELOPMENT.md § Releases.`);
    };
    if (needsBump) {
        const parents = runGit(cwd, ['rev-list', '--parents', '-n', '1', tagged]).split(' ').slice(1);
        if (parents.length !== 1 || parents[0] !== runSha) {
            fail(`is not a single commit on the released ${runSha}`);
        }
        if (runGit(cwd, ['rev-parse', `${tagged}^{tree}`]) !== runGit(cwd, ['write-tree'])) {
            fail(`changes more than the version on the released ${runSha}`);
        }
    } else if (tagged !== runSha) {
        fail(`is not the released ${runSha}`);
    }
    if (!tryGit(cwd, ['merge-base', '--is-ancestor', tagged, masterRef]).isOk) {
        fail('is not on master');
    }
    return true;
}

function parseArgs(argv) {
    const args = { command: 'plan', bump: 'auto', force: 'false', notes: '', master: 'origin/master' };
    if (argv[0] && !argv[0].startsWith('--')) {
        args.command = argv.shift();
    }
    for (let index = 0; index < argv.length; index += 2) {
        args[argv[index].replace(/^--/, '')] = argv[index + 1] ?? '';
    }
    return args;
}

async function main() {
    const args = parseArgs(process.argv.slice(2));
    const cwd = process.cwd();
    if (args.command === 'verify-tag') {
        const isPushed = verifyExistingTag({
            cwd,
            tag: args.tag,
            runSha: args['run-sha'],
            needsBump: args['needs-bump'] === 'true',
            masterRef: args.master,
        });
        writeOutputs({ isPushed });
        return;
    }
    const { name, version: currentVersion } = JSON.parse(readFileSync('package.json', 'utf8'));
    const { latestVersion, publishedVersions } = await readRegistry(name);
    const facts = collectReleaseFacts({ cwd, latestVersion, masterRef: args.master });
    const plan = planRelease({
        currentVersion,
        latestVersion,
        publishedVersions,
        ...facts,
        bump: args.bump || 'auto',
        force: args.force === 'true',
    });
    if (plan.kind === 'skip') {
        writeOutputs({ kind: 'skip', reason: plan.reason });
        return;
    }
    if (args.notes) {
        writeFileSync(args.notes, formatNotes(latestVersion, cwd));
    }
    writeOutputs({ kind: 'release', version: plan.version, tag: `v${plan.version}`, needsBump: plan.needsBump, level: plan.level });
}

if (import.meta.url === pathToFileURL(process.argv[1] ?? '').href) {
    main().catch((error) => {
        console.error(`::error::${error.message}`);
        process.exit(1);
    });
}
