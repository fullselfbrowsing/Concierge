# Releasing Concierge

Concierge publishes one fixed set of five packages at one stable
version under the npm `latest` dist-tag. Release artifacts are built without
publish credentials, independently sealed from a clean checkout, and published
byte-for-byte from a protected GitHub environment using npm trusted publishing.

The core package version selects the active policy in `.release/lines/`.
`0.4.json` applies to 0.4 patch releases. The Version Packages PR that
consumes the voice milestone's minor Changeset activates `0.5.json`. Both
policies bind the same destination, contract, and package set. Historical
Phase 09 scripts and evidence belong to the v0.1 archive.

## Fixed release set

Publish order is load-bearing:

1. `@full-self-browsing/concierge`
2. `@full-self-browsing/concierge-react`
3. `@full-self-browsing/concierge-svelte`
4. `@full-self-browsing/concierge-dom`
5. `@full-self-browsing/concierge-realtime`

Core is first because every other package has a core peer. All five manifests,
packed archives, Changesets output, release seal, registry versions, and
`latest` tags must agree. Contract v4 applies to both 0.4 and 0.5.

The set is enforced in three places and they must not drift apart:
the active policy's `packages[]`, the `fixed` group in
`.changeset/config.json`, and `node scripts/release/check.mjs all`.

## One-time registry bootstrap

This setup changes npm and GitHub configuration and must be performed by an
authorized maintainer with account-level 2FA. It is not part of an ordinary
release run.

### 1. Confirm ownership and names

Confirm that the npm `@full-self-browsing` organization or user scope exists and
the maintainer has package/settings write permission. Recheck all five names:

```sh
npm view @full-self-browsing/concierge version
npm view @full-self-browsing/concierge-react version
npm view @full-self-browsing/concierge-svelte version
npm view @full-self-browsing/concierge-dom version
npm view @full-self-browsing/concierge-realtime version
```

An `E404` means no public package record exists; it does not prove scope write
authority. Do not continue under a similarly spelled or lowercase scope.

Every release manifest must use this case-sensitive repository URL:

```text
git+https://github.com/fullselfbrowsing/Concierge.git
```

### 2. Create inert package records when they do not exist

npm requires a package to exist before a trusted-publisher relationship can be
configured. For each missing package, publish a minimal inert
`0.0.0-bootstrap.0` using interactive maintainer authentication:

```sh
bootstrap_dir="$(mktemp -d)"
cd "$bootstrap_dir"

# Repeat with each exact package name and matching packages/<directory> value.
npm init --yes
npm pkg set name='@full-self-browsing/concierge'
npm pkg set version='0.0.0-bootstrap.0'
npm pkg set description='Registry bootstrap only; install a supported release.'
npm pkg set type='module'
npm pkg set license='MIT'
npm pkg set repository.type='git'
npm pkg set repository.url='git+https://github.com/fullselfbrowsing/Concierge.git'
npm pkg set repository.directory='packages/concierge'
npm pkg set publishConfig.access='public'
npm pkg set publishConfig.tag='bootstrap'

# Replace the generated entry with a module that fails loudly if installed.
printf '%s\n' 'throw new Error("This is an inert Concierge registry bootstrap; install 0.4 or newer.");' > index.js
npm pkg set main='./index.js'
npm pkg set exports='./index.js'

npm publish --access public --tag bootstrap --otp='<current-2fa-code>'
```

Use a fresh temporary directory for each package. Confirm that `bootstrap`
points to the inert version:

```sh
npm view @full-self-browsing/concierge dist-tags --json
```

npm also points `latest` at that first version even though `--tag bootstrap`
was the only tag requested, so expect `latest` to be present rather than
absent. It is corrected when the real release publishes with `--tag latest`,
and the publisher's `[REGISTRY_TAG]` check refuses to finish until every
package's `latest` is the shared release version. A record whose only version
is the inert bootstrap is the state this step is meant to produce.

Do not publish any repository-built `0.1.0`, assign `latest`, or use an
automation token for bootstrap. Do not unpublish the inert version after
launch; registry history is immutable evidence.

### 3. Configure five trusted publishers

Use npm 11.19.0 or newer in the npm 11 line and authenticate interactively:

```sh
npm install --global npm@11.19.0
npm login

for package in \
  @full-self-browsing/concierge \
  @full-self-browsing/concierge-react \
  @full-self-browsing/concierge-svelte \
  @full-self-browsing/concierge-dom \
  @full-self-browsing/concierge-realtime
do
  npm trust github "$package" \
    --repo fullselfbrowsing/Concierge \
    --file release.yml \
    --env npm-production \
    --allow-publish \
    --yes
done
```

The workflow field is the filename `release.yml`, not its full path. All names
are case-sensitive. `--allow-publish` is required by current npm trust
configuration; pass it and nothing else. npm currently permits one trusted
publisher per package.

Verify each relationship with `npm trust list <package>`. It reports
`permissions: publish, stage publish` even when only `--allow-publish` was
passed — npm grants both, and the extra grant cannot be declined from the CLI.
Treat that output as expected rather than as a misconfigured relationship. The
workflow only ever runs `npm publish`, and the sealed publisher is the only
tool the protected environment can reach. In each package's npm settings, set publishing
access to require 2FA and disallow traditional tokens. No `NPM_TOKEN` or write
token belongs in the repository or GitHub secrets. See npm's
[trusted-publisher requirements](https://docs.npmjs.com/trusted-publishers/)
before performing this one-time external setup.

### 4. Protect the GitHub environment

Create the `npm-production` deployment environment in
`fullselfbrowsing/Concierge` with:

- required maintainer reviewers and self-review prevention;
- deployment restricted to `main`;
- no npm credential secret;
- administrators subject to the same protection where repository policy
  permits it.

The repository must remain public for npm provenance generation. The publish
job must run on a GitHub-hosted runner and receive only `id-token: write`.

## Preparing a release

### 1. Add a Changeset

A release Changeset names all five public packages at the same bump level.
They are one exact fixed group in `.changeset/config.json`.

For a patch, keep every dependent package's source core peer at
`workspace:^`. To move from 0.4.0 to 0.5.0, use the five-package minor
Changeset and set each adapter's source peer to
`workspace:^0.4.0 || ^0.5.0`. The version wrapper verifies the resulting
version and normalizes the four peers to `workspace:^` in the Version
Packages PR.

### 2. Run candidate checks

From a clean checkout on Node 24:

```sh
corepack enable
pnpm install --frozen-lockfile

node scripts/release/check.mjs source
node scripts/release/version.mjs self-test
node scripts/release/package.mjs self-test
node scripts/release/compatibility.mjs self-test
node scripts/release/seal.mjs self-test
node scripts/release/publisher.mjs self-test

pnpm build
pnpm typecheck
pnpm test
pnpm --filter @full-self-browsing/concierge-example-next-ai-sdk build
```

To reproduce archive certification locally, allocate a new empty directory
outside the repository:

```sh
archive_dir="$(mktemp -d)"
node scripts/release/package.mjs export "$archive_dir"
node scripts/release/compatibility.mjs "$archive_dir"
```

For a commit with a pending minor Changeset, prepare the candidate in a
disposable worktree before exporting its archives.

```sh
candidate_dir="$(mktemp -d)"
candidate_dir="$(cd "$candidate_dir" && pwd -P)"
git worktree add --detach "$candidate_dir/source" <candidate-source-commit>
cd "$candidate_dir/source"
pnpm install --frozen-lockfile
node scripts/release/version.mjs apply
mkdir "$candidate_dir/archives"
node scripts/release/package.mjs export "$candidate_dir/archives"
node scripts/release/compatibility.mjs "$candidate_dir/archives"
```

That networked compatibility gate installs the exact core archive with AI
6.0.0, current 6.x, 7.0.0, and current 7.x, then builds the same Next source
against current AI 6 and 7 stacks. It also installs the exact React and Svelte
archives into minimum/current framework cells, checks ESM SSR imports, strict
declarations, and one physical core. It never uses a live model credential.

`concierge-dom` and `concierge-realtime` ride the framework cells rather than
having cells of their own. Both are installed from their exact archives, and
the cell imports the DOM and Realtime roots plus the WebRTC, WebSocket, OpenAI,
and ElevenLabs entry points during server rendering. Both packages also pass
the `skipLibCheck: false` declaration gate and the physical-core topology
probe. A separate OpenAI-only consumer checks the Realtime root and OpenAI
entry with an ES2022-only TypeScript library and verifies the browser guards
on the two ElevenLabs server helpers.

To prepare the exact AI 7 example in a new path for a local browser run:

```sh
example_dir="$(dirname "$archive_dir")/concierge-release-example"
test ! -e "$example_dir"
node scripts/release/compatibility.mjs prepare-example "$archive_dir" "$example_dir"
cd "$example_dir"
CONCIERGE_RELEASE_BROWSERS=1 npm run test:e2e
```

Install Chromium, Firefox, and WebKit with Playwright first if they are not
already present. The prepared manifest points at all five exact archives; it
contains no workspace dependency.

### 3. Review the Version Packages PR

Pushing a Changeset to `main` causes `changesets/action` to open or update a
Version Packages PR through `scripts/release/version.mjs`. Review that the PR:

- consumes at least one intended Changeset;
- gives all five packages the same stable version on the approved line;
- updates all five changelogs;
- retains contract v4;
- leaves every dependent package's core peer as canonical `workspace:^`;
- contains only expected manifest, changelog, and lockfile changes.

Merge only after the source, example, compatibility, security, and migration
documentation for the release is final. Any tracked change after terminal
certification requires a new exact-SHA run.

## Automated release flow

Merging the Version Packages PR leaves no pending Changeset. The next
`release.yml` run follows five privilege-separated jobs:

| Job | Authority | Work |
| --- | --- | --- |
| `version` | Repository and PR write | Validate policy; open a Version Packages PR when Changesets remain |
| `verify` | Contents read | Install, build, typecheck, test, pack each package once, run publint/ATTW, test AI 6/7 plus React/Svelte minimum/current cells, fetch pinned npm |
| `seal` | Contents read | Clean checkout; independently validate policy, archive manifests/digests, and npm integrity; copy exact tools/archives and create `release-seal.json` |
| `browser_e2e` | Contents read | Revalidate the seal, install its exact five-package set into an isolated example, and test the signed bridge and local audio playback in Chromium, Firefox, and WebKit |
| `publish` | OIDC only, protected environment | No checkout/install/build/repack; verify sealed launcher, publish exact archives, verify registry integrity/provenance/tag |

Every artifact name binds workflow run, attempt, and source SHA. The seal binds
repository, source ref, workflow, environment, commit, package-set digest,
contract, version, dist-tag, archive SHA-256/SHA-512, and publisher tool bytes.

The publisher invokes, in fixed order:

```text
npm publish <sealed-archive> --access public --tag latest --provenance
```

For every package it then requires:

- registry `name` and `version` equal the seal;
- npm SHA-512 integrity equals the sealed archive;
- exactly one SLSA provenance statement names the package bytes;
- provenance names the public Concierge repository, `release.yml`, `main`, and
  the exact source commit on a GitHub-hosted runner;
- `dist-tags.latest` equals the shared version.

The publisher never changes a dist-tag separately. If a version exists with
foreign bytes, provenance, or tag, publication stops for maintainer review.

## Approval and publication

Before approving `npm-production`, review the completed `verify`, `seal`, and
`browser_e2e` jobs, exact source SHA, shared version, package order,
compatibility matrix, and sealed artifact name. Approval authorizes only the
already sealed bytes.

After publication, independently check:

```sh
for package in \
  @full-self-browsing/concierge \
  @full-self-browsing/concierge-react \
  @full-self-browsing/concierge-svelte \
  @full-self-browsing/concierge-dom \
  @full-self-browsing/concierge-realtime
do
  npm view "$package" version dist-tags dist.integrity dist.attestations --json
done
```

Install the set in a new Node 22.12 consumer, confirm one physical core with
`pnpm why`, import every public subpath, and run the documented quick start.

Only after all five registry records pass should a maintainer create GitHub tag
and release `v<shared-version>` at the exact sealed commit. Attach checksums or
link the workflow; do not attach repacked npm archives.

## Partial publication and resumption

npm versions are immutable, so publication is intentionally resumable. If the
publish job stops after one or more packages:

1. Do not rebuild, edit a tag, unpublish, or manually publish a remaining
   package.
2. Re-run the failed publish job so it reuses the retained sealed artifact.
   A later workflow attempt may consume an earlier seal from the same run and
   commit.
3. The publisher skips an existing package only after its integrity,
   provenance repository/workflow/commit, and `latest` tag pass.
4. It publishes the first genuinely missing package in the fixed order.

If the sealed artifact expired, run the complete workflow again from the exact
same commit. The newly certified archives must match already-published bytes or
the integrity check fails closed. A different commit requires a new version.

A nonzero `npm publish` result is treated as ambiguous even if the request may
have reached npm. Re-run the sealed publisher to query authoritative registry
state; do not guess.

## Emergency response

Published npm versions cannot be overwritten. For a code or security defect:

1. stop or reject pending environment approvals;
2. privately assess impact under [SECURITY.md](./SECURITY.md);
3. prepare and certify a synchronized patch across all five packages;
4. publish it through the same workflow;
5. deprecate the affected version with a safe generic message if needed.

Changing `latest` outside the publisher is an exceptional registry mutation. It
requires an explicitly reviewed maintainer operation with 2FA, a recorded exact
target, and follow-up verification across all five packages. Never silently
retag only part of the set.
