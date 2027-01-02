/**
 * Where a kit is stored, chosen by the config's `storage` key, behind one
 * interface:
 *
 *     latest({branch})          → {sha, createdAt} | null
 *     upload({dir, branch, sha}) → {sha, branch, sizeBytes}
 *     fetch({branch, out})      → {path, sha, branch, cached}
 *
 * `fetchFromUrl` (url.mjs) installs a kit from a download URL with no store.
 *
 * `github` (the default) is a GitHub Actions artifact; `codepress` is
 * CodePress; `s3` and `r2` are the user's own bucket. The commands
 * `design-kit upload`, `fetch` and `latest` are here too.
 */
import { existsSync, mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";

import { ConfigError, loadConfig } from "../config.mjs";
import { bucketStorage } from "./bucket.mjs";
import { codepressStorage } from "./codepress.mjs";
import { findRepo, originDefaultBranch } from "./common.mjs";
import { githubStorage } from "./github.mjs";
import { fetchFromUrl } from "./url.mjs";
import { kitSummaryLine, loadKit } from "../kit.mjs";

export { StorageError } from "./common.mjs";

export const STORAGE_TYPES = ["github", "codepress", "s3", "r2"];

/**
 * The store for a config's `storage` object (`{type: "github"}` when
 * absent). `context`: `repo` (owner/name), `env`, `tokenFile`, and for
 * tests `gh` and `aws`.
 */
export function storageFor(storage, context = {}) {
  const config = storage ?? { type: "github" };
  if (config.type === "github") return githubStorage(context);
  if (config.type === "codepress") return codepressStorage(config, context);
  if (config.type === "s3" || config.type === "r2")
    return bucketStorage(config, context);
  throw new ConfigError(
    `storage.type: must be one of ${STORAGE_TYPES.join(", ")}`,
  );
}

/** The branch a read means when --branch is not given. */
function readBranch(options, storage, configDir) {
  if (options.branch) return options.branch;
  // github asks GitHub and codepress asks CodePress for the default branch;
  // a bucket knows no repository, so the checkout's origin/HEAD says.
  if (storage.type === "s3" || storage.type === "r2")
    return originDefaultBranch(configDir) ?? undefined;
  return undefined;
}

function contextFor(options, config, { env, gh, aws }) {
  return {
    repo: findRepo({ repo: options.repo, env, cwd: config.configDir }),
    env,
    tokenFile: options["token-file"],
    gh,
    aws,
  };
}

function storageOf(config) {
  return config.storage ?? { type: "github" };
}

/**
 * The store a loaded config names, and the branch a read means, for a
 * caller other than the commands here (`design-kit canvas --kit` fetching
 * and polling). `options`: `branch`, `repo`, `token-file`; `io`: `env`, and
 * `gh`/`aws` for tests. Resolves `{ store, branch, type, repo }`.
 */
export function configuredStore(
  config,
  options = {},
  { env = process.env, gh, aws } = {},
) {
  const storage = storageOf(config);
  const context = contextFor(options, config, { env, gh, aws });
  return {
    store: storageFor(storage, context),
    branch: readBranch(options, storage, config.configDir),
    type: storage.type,
    repo: context.repo ?? null,
  };
}

/**
 * `design-kit upload --dir <kit>`: uploads a built kit to the configured
 * store. `github` storage exits 2: the workflow's upload-artifact step
 * uploads it.
 */
export async function uploadCommand(
  options,
  { env = process.env, gh, aws, viewerDir } = {},
) {
  const config = loadConfig(options.config);
  const storage = storageOf(config);
  const dir = resolve(options.dir ?? config.out ?? "design-kit");
  if (storage.type !== "github" && !existsSync(join(dir, "manifest.json")))
    throw new ConfigError(
      `${dir} is not a kit (no manifest.json); pass --dir <kit folder>`,
    );
  const store = storageFor(
    storage,
    contextFor(options, config, { env, gh, aws }),
  );
  const canvas = Boolean(options.canvas || storage.canvas);
  if (canvas && !["s3", "r2"].includes(storage.type))
    throw new ConfigError(
      `upload --canvas publishes the kit canvas to an S3 or R2 bucket; ${storage.type} storage has none. Deploy it with init --pages (GitHub Pages), or build it with design-kit canvas build --kit --out <folder>.`,
    );
  const result = await store.upload({
    dir,
    branch: options.branch ?? env.GITHUB_REF_NAME,
    sha: options.sha ?? env.GITHUB_SHA,
  });
  console.log(
    `Uploaded the kit of ${String(result.sha).slice(0, 7)} on ${result.branch} to ${storage.type} storage (${result.sizeBytes} bytes zipped).`,
  );
  if (canvas) {
    const site = await buildCanvasSite(dir, {
      branch: result.branch,
      env,
      configDir: config.configDir,
      viewerDir,
      completePages: options["complete-pages"] === true,
    });
    try {
      const { key } = await store.uploadCanvas({
        dir: site.dir,
        branch: result.branch,
      });
      console.log(
        `Published the kit canvas (${site.screens} screens) to ${storage.type} storage at ${key}`,
      );
      console.log(`canvas=${key}`);
    } finally {
      rmSync(site.dir, { recursive: true, force: true });
    }
  }
  console.log(`sha=${result.sha}`);
  console.log(`branch=${result.branch}`);
  return 0;
}

/** The kit canvas's static site of the kit in `dir`, in scratch. */
async function buildCanvasSite(
  dir,
  { branch, env, configDir, viewerDir, completePages },
) {
  const { KitSource } = await import("../canvas/kit-source.mjs");
  const { buildKitSite } = await import("../canvas/build.mjs");
  const out = mkdtempSync(join(env.TMPDIR || tmpdir(), "design-kit-canvas-"));
  try {
    const source = new KitSource({
      dir,
      branch,
      title: findRepo({ env, cwd: configDir }) ?? "Design Kit",
    });
    source.load();
    const { index, failed } = await buildKitSite({
      source,
      out,
      viewerDir,
      completePages,
      scratch: env.TMPDIR || tmpdir(),
    });
    for (const each of failed)
      console.error(`design-kit upload: left out ${each.path}: ${each.reason}`);
    return { dir: out, screens: index.counts.screens };
  } catch (error) {
    rmSync(out, { recursive: true, force: true });
    throw error;
  }
}

/**
 * `design-kit fetch [--branch b] [--out dir]`: downloads the newest kit
 * (once per stored kit: `kitCacheDir` names its folder in $TMPDIR) and prints
 * `path=`, `sha=`, `branch=` and the kit's summary line.
 *
 * `--url <download_url> --sha <commit>` installs from a download URL already
 * looked up (no credential, no config): same cache, same output.
 */
export async function fetchCommand(
  options,
  { env = process.env, gh, aws } = {},
) {
  let kit;
  if (options.url !== undefined || options.sha !== undefined) {
    if (!options.url || !options.sha)
      throw new ConfigError("fetch --url <download_url> needs --sha <commit>");
    for (const name of ["config", "repo", "token-file"])
      if (options[name] !== undefined)
        throw new ConfigError(
          `fetch --url takes no --${name}: it reads no store`,
        );
    kit = await fetchFromUrl({
      url: options.url,
      sha: options.sha,
      branch: options.branch,
      out: options.out,
      env,
    });
  } else {
    const config = loadConfig(options.config);
    const storage = storageOf(config);
    const store = storageFor(
      storage,
      contextFor(options, config, { env, gh, aws }),
    );
    kit = await store.fetch({
      branch: readBranch(options, storage, config.configDir),
      out: options.out,
    });
  }
  console.log(`path=${kit.path}`);
  console.log(`sha=${kit.sha}`);
  if (kit.branch) console.log(`branch=${kit.branch}`);
  console.log(kitSummaryLine(loadKit(kit.path)));
  return 0;
}

/**
 * `design-kit latest [--branch b]`: prints the newest kit's `sha=` and
 * `created=`. No kit exits 1.
 */
export async function latestCommand(
  options,
  { env = process.env, gh, aws } = {},
) {
  const config = loadConfig(options.config);
  const storage = storageOf(config);
  const store = storageFor(
    storage,
    contextFor(options, config, { env, gh, aws }),
  );
  const branch = readBranch(options, storage, config.configDir);
  const kit = await store.latest({ branch });
  if (!kit) {
    console.error(
      `design-kit: no_kit: no kit stored${branch ? ` on ${branch}` : " on the default branch"} in ${storage.type} storage`,
    );
    return 1;
  }
  console.log(`sha=${kit.sha}`);
  console.log(`created=${kit.createdAt ?? ""}`);
  return 0;
}
