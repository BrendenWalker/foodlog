# Agent instructions

Follow this file for foodlog. The human guide is `CONTRIBUTING.md`. Keep them in agreement. When they disagree, this file is for agents and `CONTRIBUTING.md` is for people; update both in the same change.

## Layout

- `docs/` is the phone app. It is a static PWA. `docs/js/channel.js` exports `APP_ID`.
- `server/` is the Go sync API.
- `scripts/assemble_pages.py` builds the GitHub Pages tree.
- `.github/workflows/pages.yml` publishes the site. `.github/workflows/ghcr.yml` publishes the image.

Do not add a `plans/` directory.

## Branches

Start from `dev`:

```
git fetch origin
git checkout -b feature/short-topic origin/dev
```

Open the pull request against `dev`. One topic. The description says why.

`dev` and `main` accept changes through pull requests. Do not push commits to either branch.

A merge to `dev` publishes https://brendenwalker.github.io/foodlog/dev/. A merge that changes `server/` also publishes the image tag `dev`.

A merge to `main` does not publish the site and does not move the `latest` image. Promote `dev` to `main` with a pull request when the user asks for the stable line.

Leave `dev` in place. This repository deletes head branches after a merge, and a pull request has no opt-out. The `keep dev` ruleset blocks deletion of `dev`, including that automatic delete. Merge the release pull request without `--delete-branch`. If `dev` is missing after the merge, push the pre-merge `dev` commit back to `refs/heads/dev` before doing anything else.

## Checks

No GitHub status check is required on pull requests. Do not add Pages or the image build as a required check. Pages does not run on pull requests. The image build runs only when the pull request touches `server/` or `.github/workflows/ghcr.yml`.

Run the checks that match the change:

```
node docs/js/db.js
```

```
cd server
go test ./...
```

```
python scripts/assemble_pages.py --self-check
```

The phone-app self-checks print nothing when they pass. Run the assembler check after changes under `scripts/` or `.github/workflows/pages.yml`.

## Publish

Create a tag only when the user asks to publish. The tag must point at a commit on `main`.

A stable tag `vX.Y.Z` (no prerelease suffix) publishes the Home Screen URL, freezes `/vX.Y.Z/`, and publishes the image as that version, `X.Y`, and `latest`.

A prerelease tag `vX.Y.Z-rc.1` publishes `/vX.Y.Z-rc.1/` and that image tag. It leaves the root site and `latest` in place.

Leave `APP_ID` in `docs/js/channel.js` as `foodlog`. The publish step rewrites the dev copy to `foodlog-dev`. Stable and pinned URLs share the `foodlog` database. Dev uses `foodlog-dev`.

## Secrets

Do not commit tokens or real `FOODLOG_SYNC_SECRETS` values. Examples in the repo are placeholders.
