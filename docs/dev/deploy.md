# Deployment

How Skill Scope's server (`apps/web`) is deployed to the VPS: production on every merge to `main`, and one shared preview of the latest pull request deploy. Security rules for it are in [security.md](security.md) (A02, A03, A04, A07, A09).

## 1. Environments

| Environment | Trigger | Compose project | Hostname | Web alias on `vps-edge` | Server folder | Site file |
| --- | --- | --- | --- | --- | --- | --- |
| `production` | push to `main` | `skill-scope` | `skill-scope.94.72.126.118.sslip.io` | `skill-scope-web` | `/home/deploy/skill-scope/production/` | `/home/deploy/edge/sites/skill-scope.caddy` |
| `preview` | same-repo PR opened, pushed to or reopened | `skill-scope-preview` | `preview.skill-scope.94.72.126.118.sslip.io` | `skill-scope-preview-web` | `/home/deploy/skill-scope/preview/` | `/home/deploy/edge/sites/skill-scope-preview.caddy` |

The preview holds one PR at a time (section 5). These names have one home, `apps/web/deploy/deploy.sh` (`deploy.sh url <environment>` prints the URL). In every environment the app reaches its database as `skill-scope-db`, an alias on the project's own network, which no other environment's containers join.

Both environments are production builds: `NODE_ENV=production`, `USE_MOCK` unset, and an empty database that the seed never touches, so people register.

## 2. The edge proxy

The server runs one neutral Caddy edge proxy (the `edge-caddy-1` container on the `vps-edge` Docker network), kept outside this repo. It imports every `*.caddy` file in its `sites/` folder, gets the TLS certificates, writes no access log and passes WebSocket upgrades through.

Skill Scope writes only its own site files (`skill-scope.caddy`, `skill-scope-preview.caddy`) and never reads, lists or changes any other file there, nor the edge's own config. It reloads the edge only after `caddy validate` passes; when validation fails it puts its previous site file back (or removes the new one) and does not reload, so the edge keeps serving every other site from its running config. It runs `docker exec` only on `edge-caddy-1`, and only `caddy validate` and `caddy reload`. It creates, starts, stops and removes only its own Compose projects and its own `skill-scope-web:<sha>` images; its containers publish no ports and carry memory, CPU and process limits, run with `no-new-privileges`, rotate their logs (10 MB, 3 files), and the app drops all Linux capabilities (`apps/web/deploy/compose.yaml`).

## 3. How a deploy runs

The `deploy` job of `.github/workflows/ci.yml` runs after the `ci` job passes:

1. Chooses the environment: `production` for a push to `main`, `preview` for a same-repo PR that is still open (a deploy job that starts after the PR closed deploys nothing; the check runs before the image is built, so a PR closed during the build can still take the preview, which is accepted). Only the latest commit on `main` deploys production: when a newer one is already there, the job's first attempt deploys nothing and says so in the job summary; a re-run deploys its commit anyway (section 6). Only the `gh` commands of this step get the workflow token; the URL is computed by `deploy.sh url` in a step without it.
2. Builds the image from `apps/web/Dockerfile` in Actions, before any key is on disk.
3. Copies `compose.yaml` and `deploy.sh` to the environment's server folder over SSH.
4. Streams the image (`docker save | gzip`) to `deploy.sh load`, which refuses when Docker's data root has less than 10 GB free, and records the image's SHA in the environment's `images` file, so a later `up` removes it.
5. Runs `deploy.sh up` (with the PR number for the preview): when the preview holds another PR (or has no record), first stops it and empties its database (`docker compose down --volumes`), and records the PR in `preview/pr` only after that succeeds; makes `app.env` on the first deploy, starts the app and its Postgres with `docker compose up --wait` (the app container runs the migrations, then `server.ts`), removes the environment's older images, then writes the site file, validates and reloads the edge; when validation or the reload fails it puts the previous site file back.
6. Checks `https://<host>/login` over HTTPS, retrying for about two minutes while a new host gets its certificate.
7. Writes the environment and URL to the job summary, with the commit for production, and for the preview the PR number, its head commit and the merge commit that was built.

Deploys of one environment never run at once: the job's concurrency group (one for production, one for the preview, shared by every PR) and a lock on the server (`<env>.lock`) keep them in line. Of the deploys waiting, only the latest runs, so the latest deploy wins. A running deploy is never cancelled by another PR's deploy; a new push to the same PR cancels its own running run, and a deploy cut off half way is safe to run again. A deploy restarts the app, so the site answers `502` for a short time while it migrates and starts.

## 4. Secrets

Two repository secrets, added by the repo owner:

| Name | Content |
| --- | --- |
| `DEPLOY_SSH_KEY` | The private half of an ed25519 key made only for this: `ssh-keygen -t ed25519 -N '' -C skill-scope-deploy`. Its public half goes in `/home/deploy/.ssh/authorized_keys` with the `restrict` option. |
| `DEPLOY_KNOWN_HOSTS` | The VPS host key as one known_hosts line, `94.72.126.118 ssh-ed25519 AAAA…`, from `ssh-keyscan -t ed25519 94.72.126.118`, checked against `ssh-keygen -lf /etc/ssh/ssh_host_ed25519_key.pub` run on the VPS. |

`AUTH_SECRET` and the Postgres password are not GitHub secrets. On an environment's first deploy `deploy.sh` makes both from 32 random bytes and writes them, with `DATABASE_URL`, to `app.env` in the server folder, mode `0600`. It never prints them and never rewrites an existing `app.env`.

To rotate `AUTH_SECRET`, edit it in `app.env` and deploy again; everyone is logged out. The Postgres password stays as first made: Postgres reads it only when it creates the database.

## 5. The preview

There is one shared preview, at `https://preview.skill-scope.94.72.126.118.sslip.io`. Only pull requests from this repository deploy to it; PRs from forks never deploy. The latest deploy wins: a PR's deploy can replace another PR's at any time, so check the deploy job summary for which PR it holds. A cancelled deploy job means a newer deploy (of another PR, or a new push to this one) replaced it; re-running the job takes the preview back.

`/home/deploy/skill-scope/preview/pr` records the PR the preview holds. A push to the same PR keeps the preview's database. A deploy of another PR starts from an empty database, so register again; `app.env` is kept, so logins from the previous PR stop working because their accounts are gone. Nothing is removed when a PR closes.

To remove the preview by hand (rare), as the `deploy` user and only when no deploy runs (check that `/home/deploy/skill-scope/preview.lock` is absent, or create it with `mkdir` first and `rmdir` it after):

1. Remove `/home/deploy/edge/sites/skill-scope-preview.caddy`, then run `docker exec edge-caddy-1 caddy validate --config /etc/caddy/Caddyfile --adapter caddyfile`, and only if it passes `caddy reload` with the same arguments.
2. In `/home/deploy/skill-scope/preview/`, with `IMAGE_SHA` set to any SHA (for example the last line of `preview/images`) and `WEB_ALIAS=skill-scope-preview-web` exported, as `deploy.sh` does: `docker compose --project-name skill-scope-preview down --volumes --remove-orphans`.
3. `docker image rm skill-scope-web:<sha>` for each SHA in `preview/images`.
4. `rm -rf /home/deploy/skill-scope/preview`.

## 6. Roll back

Revert the change on `main`, which deploys again, or re-run the deploy job of the last good `main` run from the Actions tab, which rebuilds that commit's image: a re-run skips the latest-`main` check of section 3. There is no automatic rollback: a deploy whose app does not become healthy fails the job and leaves the new container in place. Migrations are not rolled back, so a migration must stay compatible with the previous release or be reverted by hand.

## 7. On the server

As the `deploy` user, Docker is rootless; a non-interactive shell needs `export DOCKER_HOST=unix:///run/user/$(id -u)/docker.sock` (`deploy.sh` sets it itself).

```sh
docker compose --project-name skill-scope ps                          # status of production
docker compose --project-name skill-scope logs skill-scope-app        # the app's logs
docker compose --project-name skill-scope-preview ps                  # the preview
```

- Lock: `load` and `up` hold `/home/deploy/skill-scope/<env>.lock` while they run and wait up to 10 minutes for it. A deploy killed before it could clean up leaves the folder behind; remove it with `rmdir` only when no deploy runs.
- Disk: `load` refuses when Docker's data root (`~/.local/share/docker`) has less than 10 GB free. An image load takes about 2 GB, and the same filesystem serves other workloads, so the guard keeps headroom for them.
- Old images are removed one by one after each successful `up`; nothing runs `docker prune` of any kind.

## 8. One-time setup

Done by the repo owner, once:

1. Make the key of section 4, add its public half to `/home/deploy/.ssh/authorized_keys` with the `restrict` option, and add both secrets to the repository.
2. Create `/home/deploy/skill-scope` as the `deploy` user.

Containers come back after a reboot because the `deploy` user lingers and its Docker service starts at boot (server setup, outside this repo).

## 9. Limits

- `sslip.io` is not on the Public Suffix List, so Let's Encrypt counts every `*.sslip.io` certificate, anyone's, against one registered domain's weekly limits. When the edge cannot get a certificate, `up` succeeds but the HTTPS check fails after about two minutes with a TLS error from `curl`. The edge keeps retrying on its own, so re-run the failed job later (or open the URL later) rather than deploying again at once.
- Browser authorization answers `404` in production builds until #84: connect a machine with a token from `/runtimes`.
- No backups and no monitoring.
