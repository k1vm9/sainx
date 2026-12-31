"use strict";

const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const os = require("node:os");
const { loadLibrary } = require("../ZAO-ENGINE/messenger/library");

const pinned = require("../package-lock.json").packages["node_modules/messengerlibmob"].resolved.split("#")[1];

test("tracking is optional and the locked SHA needs no extra install", async () => {
  const options = { bundled: () => "installed", stage: () => assert.fail("unneeded install"),
    warn: () => assert.fail("unexpected fallback") };
  assert.equal(await loadLibrary({ ...options, track: false, resolve: () => assert.fail() }), "installed");
  assert.equal(await loadLibrary({ ...options, track: true, resolve: () => pinned }), "installed");
});

test("reject bad revisions and keep the installed version on network and install errors", async t => {
  const cache = fs.mkdtempSync(path.join(os.tmpdir(), "zao-cache-"));
  t.after(() => fs.rmSync(cache, { recursive: true, force: true }));
  let installs = 0;
  for (const resolve of [() => "../bad", () => { throw new Error("network"); }, () => "a".repeat(40)]) {
    const lib = await loadLibrary({ track: true, cache, resolve, warn() {}, bundled: () => "installed",
      stage() { installs++; throw new Error("install"); } });
    assert.equal(lib, "installed");
  }
  assert.equal(installs, 1);
  assert.deepEqual(fs.readdirSync(cache), []);
});

test("stage compatible revisions once and reject an incompatible future API", async t => {
  const cache = fs.mkdtempSync(path.join(os.tmpdir(), "zao-cache-"));
  t.after(() => fs.rmSync(cache, { recursive: true, force: true }));
  let installs = 0;
  const options = {
    track: true, cache, resolve: () => "b".repeat(40), warn() {}, bundled: () => "installed",
    async stage(sha, tmp) {
      installs++;
      const entry = path.join(tmp, "node_modules/messengerlibmob");
      fs.mkdirSync(entry, { recursive: true });
      fs.writeFileSync(path.join(entry, "package.json"), '{"main":"index.js"}');
      fs.writeFileSync(path.join(entry, "index.js"), sha.startsWith("b")
        ? "module.exports = {device:{fromJSON(){}},createWhalibmobEngine(){},MessengerClient:class {login(){} connect(){} registerDevice(){} saveDevice(){} sendMessage(){} close(){}}};"
        : "module.exports = {};");
    }
  };
  const lib = await loadLibrary(options);
  assert.equal(typeof lib.MessengerClient, "function");
  assert.strictEqual(await loadLibrary(options), lib);
  assert.equal(installs, 1);
  assert.equal(await loadLibrary({ ...options, resolve: () => "c".repeat(40) }), "installed");
});
