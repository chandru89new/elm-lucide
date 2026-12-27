#!/usr/bin/env node

// Rebuilds the icons and, if they changed, bumps, commits, tags, pushes and
// publishes the package. Runs in .github/workflows/release.yml (Linux x64).

const { execFileSync } = require("node:child_process");
const crypto = require("node:crypto");
const fs = require("node:fs");
const os = require("node:os");
const path = require("node:path");
const zlib = require("node:zlib");

const ROOT = path.join(__dirname, "..");
const BRANCH = "main";
const GENERATED_FILES = ["README.md", "src/LucideIcons.elm"];

const ELM_URL =
  "https://github.com/elm/compiler/releases/download/0.19.0/binary-for-linux-64-bit.gz";
const ELM_SHA256 =
  "d359adbee89823c641cda326938708d7227dc79aa1f162e0d8fe275f182f528a";
// Outside the repo, so it never shows up in git status.
const ELM19 = path.join(process.env.RUNNER_TEMP || os.tmpdir(), "elm19");

// Runs a command, streaming its output. Throws if it exits non-zero.
const run = (cmd, args, { input } = {}) => {
  console.log(`\n$ ${path.basename(cmd)} ${args.join(" ")}`);
  execFileSync(cmd, args, {
    cwd: ROOT,
    input,
    stdio: [input === undefined ? "ignore" : "pipe", "inherit", "inherit"],
  });
};

const modifiedFiles = () =>
  execFileSync("git", ["diff", "--name-only", "HEAD"], {
    cwd: ROOT,
    encoding: "utf8",
  })
    .split("\n")
    .filter(Boolean);

const readVersion = () =>
  JSON.parse(fs.readFileSync(path.join(ROOT, "elm.json"), "utf8")).version;

const downloadElm = async () => {
  console.log(`\nDownloading ${ELM_URL}`);
  const res = await fetch(ELM_URL);
  if (!res.ok) throw new Error(`Elm download failed: HTTP ${res.status}`);

  const archive = Buffer.from(await res.arrayBuffer());
  const sha256 = crypto.createHash("sha256").update(archive).digest("hex");
  if (sha256 !== ELM_SHA256) {
    throw new Error(`Elm download has an unexpected checksum: ${sha256}`);
  }

  fs.writeFileSync(ELM19, zlib.gunzipSync(archive));
  fs.chmodSync(ELM19, 0o755);
};

const main = async () => {
  run("yarn", ["rebuild"]);

  const modified = modifiedFiles();
  if (modified.length === 0) {
    console.log("\nNo changes after rebuild. Nothing to release.");
    return;
  }

  const unexpected = modified.filter((f) => !GENERATED_FILES.includes(f));
  if (unexpected.length > 0) {
    throw new Error(`Unexpected modified files: ${unexpected.join(", ")}`);
  }
  console.log(`\nModified: ${modified.join(", ")}`);

  await downloadElm();

  const oldVersion = readVersion();
  run(ELM19, ["bump"], { input: "y\n" });
  const version = readVersion();
  if (version === oldVersion) {
    throw new Error(`elm bump left the version at ${oldVersion}`);
  }

  run("git", ["add", "elm.json", ...GENERATED_FILES]);
  run("git", ["commit", "-m", version]);
  run("git", ["tag", "-a", version, "-m", version]);
  // --atomic: either both the branch and the tag are pushed, or neither is.
  run("git", [
    "push",
    "--atomic",
    "origin",
    `HEAD:refs/heads/${BRANCH}`,
    `refs/tags/${version}`,
  ]);

  try {
    run(ELM19, ["publish"]);
  } catch (err) {
    throw new Error(
      `${version} was pushed but not published. Check out tag ${version} and ` +
        `run "elm publish" with Elm 0.19.0; re-running this job won't do it.`,
      { cause: err },
    );
  }

  console.log(`\nPublished ${version}.`);
};

main().catch((err) => {
  console.error(`\n${err.message}`);
  process.exit(1);
});
