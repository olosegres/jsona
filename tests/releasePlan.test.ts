import { execFileSync } from 'node:child_process';
import { mkdtempSync, mkdirSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { after, describe, it } from 'node:test';
import { expect } from 'chai';
import { planRelease, classifyCommit, collectReleaseFacts, verifyExistingTag } from '../scripts/release-plan.mjs';

const publishedVersions = ['1.13.0', '1.14.0'];
const taggedOnMaster = { isPresent: true, isOnMaster: true };

const createPlan = (overrides: Record<string, unknown>) =>
    planRelease({
        currentVersion: '1.14.0',
        latestVersion: '1.14.0',
        publishedVersions,
        latestTag: taggedOnMaster,
        hasShippedChanges: true,
        commits: [],
        bump: 'auto',
        force: false,
        ...overrides,
    });

describe('release plan', () => {
    it('skips when no shipped path differs from the last release, whatever the commits say', () => {
        const plan = createPlan({ hasShippedChanges: false, commits: [{ subject: 'feat: reverted later' }] });
        expect(plan.kind).to.equal('skip');
    });

    it('releases a patch on force with nothing shipped', () => {
        expect(createPlan({ hasShippedChanges: false, force: true })).to.include({ version: '1.14.1', needsBump: true });
    });

    it('releases a patch when shipped files changed without any classified commit (a merge-only edit)', () => {
        expect(createPlan({ commits: [] })).to.include({ version: '1.14.1', level: 'patch' });
    });

    it('bumps the patch for a fix and the minor for a feat', () => {
        expect(createPlan({ commits: [{ subject: 'fix: x' }, { subject: 'Bump y' }] })).to.include({ version: '1.14.1' });
        expect(createPlan({ commits: [{ subject: 'fix: x' }, { subject: 'feat(api): y' }] })).to.include({ version: '1.15.0' });
    });

    describe('breaking changes', () => {
        const breaking = [{ subject: 'perf-fix!: drop the slow path' }];

        it('refuses auto, an explicit patch or minor and force', () => {
            for (const overrides of [{}, { bump: 'patch' }, { bump: 'minor' }, { force: true }]) {
                expect(() => createPlan({ commits: breaking, ...overrides })).to.throw('bump=major');
            }
        });

        it('refuses a version bumped by hand below the major', () => {
            expect(() => createPlan({ currentVersion: '1.14.1', commits: breaking })).to.throw('bump=major');
            expect(() => createPlan({ currentVersion: '1.14.1', commits: breaking, bump: 'major' })).to.throw('needs 2.0.0');
        });

        it('releases a major with bump=major, also bumped by hand', () => {
            expect(createPlan({ commits: breaking, bump: 'major' })).to.include({ version: '2.0.0', needsBump: true });
            expect(createPlan({ currentVersion: '2.0.0', commits: breaking, bump: 'major' })).to.include({
                version: '2.0.0',
                needsBump: false,
            });
        });
    });

    describe('a version bumped by hand', () => {
        it('is released as is when it covers the commits', () => {
            expect(createPlan({ currentVersion: '1.14.1', commits: [{ subject: '1.14.1' }] })).to.deep.equal({
                kind: 'release',
                version: '1.14.1',
                needsBump: false,
                level: 'as-is',
            });
            expect(createPlan({ currentVersion: '1.15.0', commits: [{ subject: 'fix: x' }] })).to.include({ version: '1.15.0' });
        });

        it('is refused when the commits need more', () => {
            expect(() => createPlan({ currentVersion: '1.14.1', commits: [{ subject: 'feat: x' }] })).to.throw('needs 1.15.0');
        });

        it('must match an explicit bump', () => {
            expect(() => createPlan({ currentVersion: '1.14.1', bump: 'minor' })).to.throw('needs 1.15.0');
            expect(createPlan({ currentVersion: '1.15.0', bump: 'minor' })).to.include({ version: '1.15.0' });
        });

        it('is refused when not newer than npm latest', () => {
            expect(() => createPlan({ currentVersion: '1.13.0' })).to.throw('not newer');
        });
    });

    describe('an unfinished release', () => {
        it('stops every run when the latest version has no tag on master', () => {
            for (const latestTag of [
                { isPresent: false, isOnMaster: false },
                { isPresent: true, isOnMaster: false },
            ]) {
                expect(() => createPlan({ latestTag, hasShippedChanges: false })).to.throw('no tag v1.14.0 on master');
            }
        });

        it('refuses a computed version npm already has', () => {
            expect(() =>
                createPlan({ currentVersion: '1.13.0', latestVersion: '1.13.0', commits: [{ subject: 'feat: z' }] }),
            ).to.throw('npm has 1.14.0 already');
        });
    });

    it('classifies hyphenated and footer breaking changes', () => {
        expect(classifyCommit({ subject: 'ui-fix(PROJ-1)!: x' })).to.equal('major');
        expect(classifyCommit({ subject: 'fix: a', body: 'BREAKING CHANGE: b' })).to.equal('major');
        expect(classifyCommit({ subject: 'feat: a' })).to.equal('minor');
        expect(classifyCommit({ subject: 'perf-fix: a' })).to.equal('patch');
    });
});

describe('release facts from git', () => {
    const directories: string[] = [];
    after(() => directories.forEach((directory) => rmSync(directory, { recursive: true, force: true })));

    const createRepository = () => {
        const cwd = mkdtempSync(join(tmpdir(), 'jsona-release-'));
        directories.push(cwd);
        const git = (...args: string[]) => execFileSync('git', args, { cwd, encoding: 'utf8' }).trim();
        git('init', '-q', '-b', 'master');
        git('config', 'user.name', 'Test');
        git('config', 'user.email', 'test@example.com');
        git('config', 'commit.gpgsign', 'false');
        git('config', 'tag.gpgsign', 'false');
        const commitFile = (path: string, content: string, message: string) => {
            mkdirSync(join(cwd, path, '..'), { recursive: true });
            writeFileSync(join(cwd, path), content);
            git('add', path);
            git('commit', '-q', '-m', message);
        };
        writeFileSync(join(cwd, 'package.json'), `${JSON.stringify({ name: 'fixture', version: '1.0.0' }, null, 2)}\n`);
        writeFileSync(
            join(cwd, 'package-lock.json'),
            `${JSON.stringify(
                { name: 'fixture', version: '1.0.0', lockfileVersion: 3, packages: { '': { name: 'fixture', version: '1.0.0' } } },
                null,
                2,
            )}\n`,
        );
        git('add', 'package.json', 'package-lock.json');
        commitFile('src/index.ts', 'export const a = 1;\n', 'feat: first');
        git('tag', 'v1.0.0');
        return { cwd, git, commitFile };
    };

    it('sees no shipped changes after docs only, and after a feature reverted', () => {
        const { cwd, git, commitFile } = createRepository();
        commitFile('README.md', 'docs\n', 'docs: readme');
        commitFile('src/index.ts', 'export const a = 2;\n', 'feat: two');
        git('revert', '--no-edit', 'HEAD');
        const facts = collectReleaseFacts({ cwd, latestVersion: '1.0.0', masterRef: 'master' });
        expect(facts.latestTag).to.deep.equal(taggedOnMaster);
        expect(facts.hasShippedChanges).to.equal(false);
    });

    it('collects the shipped commits since the tag, not the docs ones', () => {
        const { cwd, commitFile } = createRepository();
        commitFile('README.md', 'docs\n', 'feat: docs only');
        commitFile('src/index.ts', 'export const a = 2;\n', 'fix: two\n\nBREAKING CHANGE: a is 2');
        const facts = collectReleaseFacts({ cwd, latestVersion: '1.0.0', masterRef: 'master' });
        expect(facts.hasShippedChanges).to.equal(true);
        expect(facts.commits.map((commit: { subject: string }) => commit.subject)).to.deep.equal(['fix: two']);
        expect(classifyCommit(facts.commits[0])).to.equal('major');
    });

    it('sees a shipped edit made only in a merge resolution', () => {
        const { cwd, git, commitFile } = createRepository();
        git('checkout', '-q', '-b', 'side');
        commitFile('README.md', 'side\n', 'docs: side');
        git('checkout', '-q', 'master');
        git('merge', '-q', '--no-ff', '--no-commit', 'side');
        writeFileSync(join(cwd, 'src/index.ts'), 'export const a = 3;\n');
        git('add', 'src/index.ts');
        git('commit', '-q', '-m', 'Merge branch side');
        const facts = collectReleaseFacts({ cwd, latestVersion: '1.0.0', masterRef: 'master' });
        expect(facts.hasShippedChanges).to.equal(true);
    });

    it('reports a missing tag and a tag off master', () => {
        const { cwd, git, commitFile } = createRepository();
        expect(collectReleaseFacts({ cwd, latestVersion: '1.0.1', masterRef: 'master' }).latestTag.isPresent).to.equal(false);
        git('checkout', '-q', '-b', 'side');
        commitFile('src/index.ts', 'export const a = 5;\n', 'fix: side');
        git('tag', 'v1.0.1');
        git('checkout', '-q', 'master');
        expect(collectReleaseFacts({ cwd, latestVersion: '1.0.1', masterRef: 'master' }).latestTag).to.deep.equal({
            isPresent: true,
            isOnMaster: false,
        });
    });
    describe('a change and its full revert', () => {
        for (const subject of ['feat!: break the API', 'feat: add a thing']) {
            for (const force of [false, true]) {
                it(`${subject}, reverted, ${force ? 'forced → a patch' : 'unforced → no release'}`, () => {
                    const { cwd, git, commitFile } = createRepository();
                    commitFile('src/index.ts', 'export const a = 2;\n', subject);
                    git('revert', '--no-edit', 'HEAD');
                    const facts = collectReleaseFacts({ cwd, latestVersion: '1.0.0', masterRef: 'master' });
                    const plan = planRelease({
                        currentVersion: '1.0.0',
                        latestVersion: '1.0.0',
                        publishedVersions: ['1.0.0'],
                        ...facts,
                        bump: 'auto',
                        force,
                    });
                    expect(plan).to.deep.equal(
                        force
                            ? { kind: 'release', version: '1.0.1', needsBump: true, level: 'patch' }
                            : { kind: 'skip', reason: 'Nothing shipped changed since 1.0.0.' },
                    );
                });
            }
        }
    });

    describe('an existing release tag on a re-run', () => {
        const npmVersion = (cwd: string, version: string) =>
            execFileSync('npm', ['version', version, '--no-git-tag-version', '--ignore-scripts'], { cwd, stdio: 'ignore' });

        /** The run released `runSha`; someone (or an earlier attempt) tagged v1.0.1 on a child commit of it on master. */
        const createTaggedChild = (extraEdit: boolean) => {
            const { cwd, git } = createRepository();
            const runSha = git('rev-parse', 'HEAD');
            npmVersion(cwd, '1.0.1');
            if (extraEdit) {
                writeFileSync(join(cwd, 'src/index.ts'), 'export const a = 9;\n');
            }
            git('add', '-A');
            git('commit', '-q', '-m', 'chore(release): 1.0.1');
            git('tag', '-a', 'v1.0.1', '-m', '1.0.1');
            // What the release job does before checking: the run's commit, the version applied and staged.
            git('checkout', '-q', runSha);
            npmVersion(cwd, '1.0.1');
            git('add', 'package.json', 'package-lock.json');
            return { cwd, git, runSha };
        };
        const verify = (cwd: string, runSha: string, needsBump: boolean, tag = 'v1.0.1') =>
            verifyExistingTag({ cwd, tag, runSha, needsBump, masterRef: 'master' });

        it('accepts a version-only child of the released commit', () => {
            const { cwd, runSha } = createTaggedChild(false);
            expect(verify(cwd, runSha, true)).to.equal(true);
        });

        it('refuses a same-version child that also edits the source', () => {
            const { cwd, runSha } = createTaggedChild(true);
            expect(() => verify(cwd, runSha, true)).to.throw('changes more than the version');
        });

        it('refuses a version-only commit whose parent is not the released commit', () => {
            const { cwd, git } = createTaggedChild(false);
            const otherSha = git('commit-tree', '-m', 'other', git('write-tree'));
            expect(() => verify(cwd, otherSha, true)).to.throw('not a single commit on');
        });

        it('answers false when there is no tag, and checks the exact commit for an as-is release', () => {
            const { cwd, git } = createRepository();
            const runSha = git('rev-parse', 'HEAD');
            expect(verify(cwd, runSha, false, 'v9.9.9')).to.equal(false);
            expect(verify(cwd, runSha, false, 'v1.0.0')).to.equal(true);
            git('commit', '-q', '--allow-empty', '-m', 'later');
            expect(() => verify(cwd, git('rev-parse', 'HEAD'), false, 'v1.0.0')).to.throw('is not the released');
        });
    });
});
