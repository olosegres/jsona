#!/usr/bin/env node
// Decides what the release workflow (.github/workflows/publish.yml) releases: the version, whether package.json must be bumped,
// the commit range the notes list. Pure logic in `planRelease`; the CLI below feeds it from git and the npm registry.
//
// Policy (Conventional Commits, only commits that touch what ships — SHIPPED_PATHS):
//   - package.json carries a version npm does not have yet (a bump made by hand): release exactly that version, no new bump;
//   - `feat` → minor; any other shipped change → patch; nothing shipped → no release (unless `force`, then a patch);
//   - a breaking change (`type!:` or a `BREAKING CHANGE:` footer) is never released by `auto`: dispatch with bump=major.
import { execFileSync } from 'node:child_process';
import { appendFileSync, readFileSync, writeFileSync } from 'node:fs';
import { pathToFileURL } from 'node:url';

export const SHIPPED_PATHS = ['src/', 'package.json', 'rollup.config.js', 'tsconfig.json'];

const BUMP_LEVELS = ['auto', 'patch', 'minor', 'major'];
const CONVENTIONAL_HEADER = /^(\w+)(\([^)]*\))?(!)?:/;
const BREAKING_FOOTER = /^BREAKING[ -]CHANGE:/m;

export function isShippedPath(path) {
    return SHIPPED_PATHS.some((shipped) => (shipped.endsWith('/') ? path.startsWith(shipped) : path === shipped));
}

export function classifyCommit({ subject, body = '' }) {
    const header = CONVENTIONAL_HEADER.exec(subject);
    const isBreaking = Boolean(header?.[3]) || BREAKING_FOOTER.test(body);
    if (isBreaking) {
        return 'major';
    }
    return header?.[1] === 'feat' ? 'minor' : 'patch';
}

export function incrementVersion(version, level) {
    const match = /^(\d+)\.(\d+)\.(\d+)$/.exec(version);
    if (!match) {
        throw new Error(`Cannot bump "${version}": only plain x.y.z versions are released automatically.`);
    }
    const [major, minor, patch] = match.slice(1).map(Number);
    if (level === 'major') return `${major + 1}.0.0`;
    if (level === 'minor') return `${major}.${minor + 1}.0`;
    return `${major}.${minor}.${patch + 1}`;
}

/**
 * @param {object} input
 * @param {string} input.currentVersion package.json's version on the released commit
 * @param {string[]} input.publishedVersions every version npm has
 * @param {{subject: string, body?: string, files: string[]}[]} input.commits the commits since the current version's release
 * @param {'auto'|'patch'|'minor'|'major'} input.bump
 * @param {boolean} input.force
 * @returns {{kind: 'release', version: string, needsBump: boolean, level: string} | {kind: 'skip', reason: string}}
 */
export function planRelease({ currentVersion, publishedVersions, commits, bump, force }) {
    if (!BUMP_LEVELS.includes(bump)) {
        throw new Error(`Unknown bump "${bump}": one of ${BUMP_LEVELS.join(', ')}.`);
    }
    if (!publishedVersions.includes(currentVersion)) {
        if (bump !== 'auto') {
            throw new Error(
                `package.json carries ${currentVersion}, which npm does not have yet: release it first with bump=auto.`,
            );
        }
        return { kind: 'release', version: currentVersion, needsBump: false, level: 'as-is' };
    }

    let level = bump;
    if (bump === 'auto') {
        const levels = commits.filter((commit) => commit.files.some(isShippedPath)).map(classifyCommit);
        if (levels.includes('major')) {
            throw new Error('A breaking change is waiting to ship: a major version is released only by a dispatch with bump=major.');
        }
        if (levels.length === 0 && !force) {
            return { kind: 'skip', reason: `Nothing shipped changed since ${currentVersion}.` };
        }
        level = levels.includes('minor') ? 'minor' : 'patch';
    }

    const version = incrementVersion(currentVersion, level);
    if (publishedVersions.includes(version)) {
        throw new Error(
            `npm has ${version} already, but the repository is still at ${currentVersion}: an earlier release run published it and ` +
                'did not finish. Re-run that run\'s failed jobs (its link is in the version\'s provenance on npmjs.com).',
        );
    }
    return { kind: 'release', version, needsBump: true, level };
}

function git(...args) {
    return execFileSync('git', args, { encoding: 'utf8' }).trim();
}

/** The commit that released `version`: its tag, else the oldest commit that put the version into package.json. */
function findReleaseCommit(version) {
    try {
        return git('rev-list', '-n', '1', `v${version}`);
    } catch {
        const commits = git('log', '--reverse', '--format=%H', '-S', `"version": "${version}"`, '--', 'package.json');
        if (!commits) {
            throw new Error(`Neither the tag v${version} nor a commit setting version ${version} in package.json was found.`);
        }
        return commits.split('\n')[0];
    }
}

function readCommits(range) {
    const hashes = git('rev-list', '--no-merges', range);
    if (!hashes) {
        return [];
    }
    return hashes.split('\n').map((hash) => ({
        hash,
        subject: git('log', '-1', '--format=%s', hash),
        body: git('log', '-1', '--format=%b', hash),
        files: git('diff-tree', '--no-commit-id', '--name-only', '-r', hash).split('\n').filter(Boolean),
    }));
}

function readPublishedVersions(name) {
    const raw = execFileSync('npm', ['view', name, 'versions', '--json'], { encoding: 'utf8' });
    const parsed = JSON.parse(raw);
    return Array.isArray(parsed) ? parsed : [parsed];
}

function writeOutputs(outputs) {
    const lines = Object.entries(outputs).map(([key, value]) => `${key}=${value}`);
    if (process.env.GITHUB_OUTPUT) {
        appendFileSync(process.env.GITHUB_OUTPUT, `${lines.join('\n')}\n`);
    }
    console.log(lines.join('\n'));
}

function parseArgs(argv) {
    const args = { bump: 'auto', force: 'false', notes: '' };
    for (let index = 0; index < argv.length; index += 2) {
        args[argv[index].replace(/^--/, '')] = argv[index + 1] ?? '';
    }
    return args;
}

function main() {
    const args = parseArgs(process.argv.slice(2));
    const { name, version: currentVersion } = JSON.parse(readFileSync('package.json', 'utf8'));
    const publishedVersions = readPublishedVersions(name);
    const isPendingBump = !publishedVersions.includes(currentVersion);
    // A pending hand bump is released as is; its notes run from the newest version npm has.
    const baseVersion = isPendingBump ? publishedVersions[publishedVersions.length - 1] : currentVersion;
    const range = `${findReleaseCommit(baseVersion)}..HEAD`;
    const commits = readCommits(range);
    const plan = planRelease({
        currentVersion,
        publishedVersions,
        commits,
        bump: args.bump || 'auto',
        force: args.force === 'true',
    });
    if (plan.kind === 'skip') {
        writeOutputs({ kind: 'skip', reason: plan.reason });
        return;
    }
    if (args.notes) {
        const lines = commits
            .filter((commit) => !/^\d+\.\d+\.\d+$/.test(commit.subject) && !commit.subject.startsWith('chore(release):'))
            .map((commit) => `- ${commit.subject} (${commit.hash.slice(0, 7)})`);
        writeFileSync(args.notes, `## What's changed since ${baseVersion}\n\n${lines.join('\n') || '- Maintenance release.'}\n`);
    }
    writeOutputs({ kind: 'release', version: plan.version, tag: `v${plan.version}`, needsBump: plan.needsBump, level: plan.level });
}

if (import.meta.url === pathToFileURL(process.argv[1] ?? '').href) {
    try {
        main();
    } catch (error) {
        console.error(`::error::${error.message}`);
        process.exit(1);
    }
}
