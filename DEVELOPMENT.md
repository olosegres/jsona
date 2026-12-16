# Development

## Releases

Releases to npm are automated by GitHub Actions ([publish.yml](.github/workflows/publish.yml)), from `master` only; the rules live in [scripts/release-plan.mjs](scripts/release-plan.mjs).

- **Daily** (05:37 UTC) the workflow compares what ships (`src/`, `package.json`, `rollup.config.js`, `tsconfig.json`) with the last release's tag: no difference → no release. Otherwise the commits that touched those files pick the version: a `feat` → minor, anything else → patch. A breaking change is released only by hand with `bump=major`.
- **By hand**: Actions → *Release to npm* → *Run workflow* (`bump`, `force`, `dryRun`). `force` releases a patch even when nothing shipped changed (e.g. to publish a README change to the npm page).

### When a release did not finish

npm's `latest` then has no `vX.Y.Z` tag on `master`, and every later run stops. Re-run the failed jobs of that run (works for 7 days). Otherwise finish by hand from the commit the run released (its SHA is on the run page and in npm's provenance), then create the GitHub Release:

- **`package.json` already carried X.Y.Z** (an as-is release): tag that commit itself — `git tag -a vX.Y.Z <sha> -m X.Y.Z && git push origin vX.Y.Z`.
- **The run bumped the version**: `git checkout <sha>`, `npm version X.Y.Z --no-git-tag-version --ignore-scripts`, commit only `package.json` and `package-lock.json` as `chore(release): X.Y.Z`, tag that commit `vX.Y.Z`, merge it into `master` and `git push origin master vX.Y.Z`.

A `vX.Y.Z` tag on the wrong commit also stops the run: delete it on GitHub (`git push origin :refs/tags/vX.Y.Z`) first.
