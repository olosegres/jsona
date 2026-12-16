import { describe, it } from 'node:test';
import { expect } from 'chai';
import { planRelease, classifyCommit, isShippedPath } from '../scripts/release-plan.mjs';

const published = ['1.13.0', '1.14.0'];
const shipped = (subject: string, body = '') => ({ subject, body, files: ['src/Jsona.ts'] });
const notShipped = (subject: string) => ({ subject, files: ['tests/Jsona.test.ts', 'README.md'] });

describe('release plan', () => {
    it('releases a version bumped by hand as is', () => {
        const plan = planRelease({ currentVersion: '1.14.1', publishedVersions: published, commits: [], bump: 'auto', force: false });
        expect(plan).to.deep.equal({ kind: 'release', version: '1.14.1', needsBump: false, level: 'as-is' });
    });

    it('refuses an explicit bump over a version npm does not have yet', () => {
        expect(() =>
            planRelease({ currentVersion: '1.14.1', publishedVersions: published, commits: [], bump: 'minor', force: false }),
        ).to.throw('release it first');
    });

    it('skips when nothing shipped changed', () => {
        const plan = planRelease({
            currentVersion: '1.14.0',
            publishedVersions: published,
            commits: [notShipped('feat: docs only')],
            bump: 'auto',
            force: false,
        });
        expect(plan.kind).to.equal('skip');
    });

    it('releases a patch on force with nothing shipped', () => {
        const plan = planRelease({ currentVersion: '1.14.0', publishedVersions: published, commits: [], bump: 'auto', force: true });
        expect(plan).to.include({ kind: 'release', version: '1.14.1', needsBump: true });
    });

    it('bumps the patch for a fix and the minor for a feat', () => {
        const fix = planRelease({
            currentVersion: '1.14.0',
            publishedVersions: published,
            commits: [shipped('fix: x'), shipped('Bump something')],
            bump: 'auto',
            force: false,
        });
        expect(fix).to.include({ version: '1.14.1', level: 'patch' });
        const feat = planRelease({
            currentVersion: '1.14.0',
            publishedVersions: published,
            commits: [shipped('fix: x'), shipped('feat(api): y')],
            bump: 'auto',
            force: false,
        });
        expect(feat).to.include({ version: '1.15.0', level: 'minor' });
    });

    it('refuses a breaking change under auto and releases it with bump=major', () => {
        const commits = [shipped('feat!: drop old API')];
        expect(() =>
            planRelease({ currentVersion: '1.14.0', publishedVersions: published, commits, bump: 'auto', force: false }),
        ).to.throw('bump=major');
        const plan = planRelease({ currentVersion: '1.14.0', publishedVersions: published, commits, bump: 'major', force: false });
        expect(plan).to.include({ version: '2.0.0' });
    });

    it('refuses a version npm has already (an unfinished earlier release)', () => {
        expect(() =>
            planRelease({
                currentVersion: '1.13.0',
                publishedVersions: published,
                commits: [shipped('feat: z')],
                bump: 'auto',
                force: false,
            }),
        ).to.throw('did not finish');
    });

    it('classifies commits and shipped paths', () => {
        expect(classifyCommit({ subject: 'fix: a', body: 'BREAKING CHANGE: b' })).to.equal('major');
        expect(classifyCommit({ subject: 'feat: a' })).to.equal('minor');
        expect(classifyCommit({ subject: 'chore: a' })).to.equal('patch');
        expect(isShippedPath('src/builders/x.ts')).to.equal(true);
        expect(isShippedPath('package.json')).to.equal(true);
        expect(isShippedPath('package-lock.json')).to.equal(false);
        expect(isShippedPath('tests/a.test.ts')).to.equal(false);
    });
});
