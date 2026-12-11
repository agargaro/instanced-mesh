# Making 1.0 the default branch

Checklist for when 1.0 leaves beta and replaces 0.3.x on the default branch of `agargaro/instanced-mesh`. Delete this file once it is done.

## Current state

| Branch | Content |
| --- | --- |
| `master` (default) | 0.3.x, head `56786de`. |
| `legacy` | Copy of `master` at `56786de`, kept for 0.3.x. |
| `webgpu` | 1.0 beta. Its first commit sits on `56786de` and replaces the whole tree; pull requests for 1.0 target `webgpu`. |
| `legacy-docs` | Static 0.3.x documentation that `pages.yml` publishes under `legacy/`, built for `/instanced-mesh/legacy/`. |

- **Site**: still 0.3.x, published by `docs.yaml` from `master`. The `github-pages` environment accepts deployments only from `master`, and `pages.yml` runs on pushes to `main`, which does not exist: `webgpu` deploys nothing. Until the switch, the links of the README and `llms.txt` to `/examples/` and `/legacy/` return 404: a note under the README header says so.
- **Links**: the README (links, and images on `raw.githubusercontent.com` so that npm shows them), `llms.txt`, `site/index.html` and the `View source` links of the examples point to the `webgpu` branch.
- **Dependabot** reads its configuration only from the default branch: it does not update `webgpu`.
- **Settings**: no rulesets, no self-hosted WebGPU runner; the only secret, `SONAR_TOKEN`, is not used by the 1.0 workflows. Publishing to npm is manual (CONTRIBUTING.md, "Preparing a release").

## 1. Prepare `webgpu`

1. `npm run check` passes and `npm run test:webgpu` passes on a WebGPU machine.
2. If `master` received commits after `56786de`, join them without changing the 1.0 files, so that the merge has no conflicts:

   ```sh
   git switch webgpu
   git merge -s ours origin/master -m "Join the 0.3.x commits of master"
   git diff HEAD~1 --stat   # must print nothing
   ```

## 2. Merge into the default branch

In one pull request from `webgpu`, merged without squashing:

1. Replace `/blob/webgpu/`, `/tree/webgpu/` and `instanced-mesh/webgpu/` (README images) with the default branch in the files listed under **Links**.
2. Remove the README note on the live examples, under the header.
3. Make `pages.yml` run on pushes to the default branch.
4. Update the work branch named in `AGENTS.md`, `CONTRIBUTING.md` and `CLEANUP-BACKLOG.md`.

To keep `master`, merge the pull request into it. To use `main`, first rename `master` to `main` (GitHub redirects old `/blob/master/...` links and retargets open pull requests), then merge into `main`:

```sh
gh api -X POST repos/agargaro/instanced-mesh/branches/master/rename -f new_name=main
```

## 3. Site

1. The `github-pages` environment must accept the default branch and nothing else: only one deployment of a Pages site exists, and the last one replaces it whole. `legacy` keeps `docs.yaml`, which must never deploy again.

   ```sh
   gh api repos/agargaro/instanced-mesh/environments/github-pages/deployment-branch-policies --jq '.branch_policies[] | "\(.id) \(.name)"'
   gh api -X POST repos/agargaro/instanced-mesh/environments/github-pages/deployment-branch-policies -f name=main -f type=branch
   gh api -X DELETE repos/agargaro/instanced-mesh/environments/github-pages/deployment-branch-policies/<id of the old rule>
   ```

2. Run the `Pages` workflow (push to the default branch, or Actions → Pages → Run workflow). Pages keeps GitHub Actions as its source.
3. Verify:
   - `https://agargaro.github.io/instanced-mesh/`: landing page and image.
   - `/examples/` and a few examples on each configuration (`?renderer=webgl`, `webgpu`, `fallback`), `baked-armies` with its models and KTX2 textures, the `View source` links.
   - `/llms.txt`: the 1.0 file.
   - `/legacy/`: 0.3.x documentation with its banner, search, API pages and a live example.
   - An old URL, e.g. `/getting-started/00-introduction/`: redirected to the same page under `/legacy/`.
   - The README image and links on GitHub, and on npm after the next publish.

## 4. Repository settings

- **WebGPU runner**: `webgpu.yml` needs a self-hosted runner labeled `webgpu` (Settings → Actions → Runners).
- **Rulesets** (optional): require the `Quality` workflow on the default branch.
- **About**: the description still describes 0.3.x, e.g. "InstancedMesh2 for three.js: per-instance culling, sorting, LOD, skinning and baked animation on WebGLRenderer and WebGPURenderer". The homepage stays `https://agargaro.github.io/instanced-mesh/`. Add the `webgpu` and `webgpurenderer` topics.
- **Pull request #139** (examples page for 0.3.x): close it or retarget it to `legacy`.

## 5. npm

- Betas stay under the `beta` tag; `latest` stays `0.3.16` until 1.0 is stable.
- When 1.0 becomes `latest`: remove the beta note and `@beta` from the README, the landing page (`site/index.html`) and `llms.txt`, and update the version in the README import map. The 0.3.x documentation is not affected: its examples load pinned versions.

## Experiment repository

The rewrite started in a private experiment repository, whose `main` at `8d124e9` is squashed into the first commit of `webgpu`. Its other branches do not move here: work still open there is rewritten on `webgpu`.
