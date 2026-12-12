# Contributing

Work lands on `dev` through a pull request. `main` is the stable line, and a semver tag on `main` is what users get on the Home Screen.

## Branches

`dev` is the integration branch. A merge there publishes [the dev site](https://brendenwalker.github.io/foodlog/dev/). A merge that changes `server/` also publishes the moving image tag `dev`.

`main` is the stable line. A merge there does not publish the site or move the `latest` image.

Start a feature branch from `dev`:

```
git fetch origin
git checkout -b feature/short-topic origin/dev
```

Open the pull request against `dev`. Keep it to one topic. Say why the change is needed.

When `dev` is ready for the stable line, open a pull request from `dev` into `main`. Leave `dev` in place. This repository deletes head branches after a merge. The `keep dev` ruleset blocks deletion of `dev`, including that automatic delete. Merge the release pull request without deleting `dev`.

`main` and `dev` both take changes through pull requests.

## Checks

No status check is required on pull requests. The Pages workflow does not run on them. The image build runs only when the pull request touches `server/` or `.github/workflows/ghcr.yml`, so it is a poor required check for every pull request.

Run the checks that match your change before you ask for review.

The phone app lives in `docs/`. Its self-checks run on import and print nothing when they pass:

```
node docs/js/db.js
```

The sync server:

```
cd server
go test ./...
```

The Pages assembler, after a change under `scripts/` or `.github/workflows/pages.yml`:

```
python scripts/assemble_pages.py --self-check
```

## Publish

Tag from `main`, on a commit that is already on `main`. A stable tag (`v1.2.3`, no prerelease suffix) publishes the [Home Screen URL](https://brendenwalker.github.io/foodlog/), freezes that release at `/v1.2.3/`, and publishes the image as that version, `X.Y`, and `latest`.

```
git checkout main
git pull origin main
git tag v1.2.3
git push origin v1.2.3
```

A prerelease tag such as `v1.2.3-rc.1` publishes `/v1.2.3-rc.1/` and that image tag. It leaves the root site and `latest` where they are.

Opening or installing a version URL pins that version. Dev uses its own on-phone database (`foodlog-dev`). Stable and pins share `foodlog`. Leave `APP_ID` in `docs/js/channel.js` as `foodlog`; the publish step rewrites the dev copy.

## Secrets

Keep tokens out of the repo. `FOODLOG_SYNC_SECRETS` in the examples is a placeholder.

## Agents

Shared instructions for coding agents live in [ai/contributing.md](ai/contributing.md). `AGENTS.md`, `CLAUDE.md`, and `.cursor/rules/contributing.mdc` point at that file.
