"use strict";

const fs = require("node:fs/promises");
const path = require("node:path");
const { promisify } = require("node:util");
const execFile = promisify(require("node:child_process").execFile);
const repo = "Kunboruto20/messengerlibmob";

function compatible(lib) {
  const proto = lib?.MessengerClient?.prototype;
  return typeof lib?.createWhalibmobEngine === "function" &&
    typeof lib.device?.fromJSON === "function" &&
    ["login", "connect", "registerDevice", "saveDevice", "sendMessage", "close"]
      .every(name => typeof proto?.[name] === "function");
}

async function latestCommit() {
  const response = await fetch("https://api.github.com/repos/" + repo + "/branches/main", {
    signal: AbortSignal.timeout(5000),
    headers: { Accept: "application/vnd.github+json", "User-Agent": "ZAO-Messenger" }
  });
  if (!response.ok) throw new Error("Could not resolve Messenger main");
  return (await response.json()).commit.sha;
}

async function install(sha, dir) {
  const npm = process.platform === "win32"
    ? [process.execPath, path.join(path.dirname(process.execPath), "node_modules/npm/bin/npm-cli.js")]
    : ["npm"];
  const [command, ...args] = npm;
  await execFile(command, [
    ...args, "install", "--prefix", dir, "--ignore-scripts", "--no-save",
    "--no-package-lock", "--no-fund", "--no-audit", "--omit=dev", "--fetch-retries=0",
    "https://codeload.github.com/" + repo + "/tar.gz/" + sha
  ], { cwd: dir, timeout: 45000, windowsHide: true });
}

// The installed dependency remains untouched. A cold launch can explicitly opt
// into trusting new upstream code. Publish only complete, revision-specific trees.
async function loadLibrary({
  track = process.env.ZAO_MESSENGER_TRACK_MAIN === "1",
  resolve = latestCommit,
  stage = install,
  bundled = () => require("messengerlibmob"),
  cache = path.join(__dirname, "../../node_modules/.cache/zao-messenger"),
  warn = console.warn
} = {}) {
  if (track) {
    try {
      const sha = await resolve();
      if (!/^[0-9a-f]{40}$/.test(sha)) throw new Error("Invalid revision");
      const lock = require("../../package-lock.json").packages["node_modules/messengerlibmob"];
      if (lock.resolved?.endsWith("#" + sha)) return bundled();
      const dest = path.join(cache, sha);
      const entry = path.join(dest, "node_modules/messengerlibmob");
      try {
        await fs.access(path.join(entry, "package.json"));
      } catch {
        await fs.mkdir(cache, { recursive: true });
        const tmp = await fs.mkdtemp(path.join(cache, ".install-"));
        try {
          await stage(sha, tmp);
          try { await fs.rename(tmp, dest); }
          catch (err) {
            // Another tier may have published the same commit first.
            if (!["EEXIST", "ENOTEMPTY"].includes(err.code)) throw err;
          }
        } finally {
          await fs.rm(tmp, { recursive: true, force: true });
        }
      }
      const lib = require(entry);
      if (!compatible(lib)) throw new Error("Unsupported companion API");
      console.info("[Messenger] Using upstream main " + sha.slice(0, 12));
      return lib;
    } catch {
      warn("[Messenger] Could not load compatible main. Using the installed version.");
    }
  }
  return bundled();
}

module.exports = { loadLibrary, compatible };
