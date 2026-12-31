"use strict";

const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const { setTimeout: delay } = require("node:timers/promises");
const { fixture } = require("./helpers/companion");

test("preserve the registered identity as private state, without AppState or CAT", async t => {
  const f = fixture(t);
  await f.bridge.start(() => {});
  const file = path.join(f.dir, "123.json");
  if (process.platform !== "win32") assert.equal(fs.statSync(file).mode & 0o777, 0o600);
  const raw = fs.readFileSync(file, "utf8");
  assert.doesNotMatch(raw, /test-only|private-token|c_user/);
  assert.equal(JSON.parse(raw).jid.device, 7);
  f.session.close();
  await f.bridge.start(() => {});
  assert.deepEqual(f.calls, ["login", "register", "connect", "close", "restore", "login", "connect"]);
  assert.equal(f.clients[1].device.restored, true);
});

test("cross-account cookies, CAT, and invalid local devices fail closed", async t => {
  const f = fixture(t);
  f.api.getCurrentUserID = () => "124";
  await assert.rejects(f.bridge.start(() => {}), /account cookies/);
  assert.equal(f.clients.length, 0);
  f.api.getCurrentUserID = () => "123";
  f.lib.MessengerClient.prototype.login = async () => ({ fbid: "124", cat: "secret" });
  assert.equal((await f.bridge.start(() => {})).lastError, "session");
  assert.deepEqual(f.calls, ["close"]);
  for (const raw of ["{", '{"jid":{"user":"444","server":"msgr","device":9}}']) {
    f.bridge.close();
    const file = path.join(f.dir, "123.json");
    fs.writeFileSync(file, raw);
    assert.equal((await f.bridge.start(() => {})).lastError, "device");
    assert.equal(fs.readFileSync(file, "utf8"), raw);
  }
  assert.equal(f.clients.length, 1);
});

test("a registration error cannot print a response or cause a second login", async t => {
  const f = fixture(t);
  f.lib.MessengerClient.prototype.registerDevice = async () => { throw new Error("private-token"); };
  const status = await f.bridge.start(() => {});
  assert.equal(status.lastError, "registration");
  assert.equal((await f.bridge.start(() => {})).state, "unavailable");
  assert.doesNotMatch(JSON.stringify([status, f.logs]), /private-token|test-only/);
  assert.deepEqual(f.calls, ["login", "close"]);
  assert.equal(f.api.sendMessage("ordinary", "56"), "classic");
});

test("transport error and close share a retry, stale emitters cannot dispatch or reconnect", async t => {
  const f = fixture(t);
  const events = [];
  await f.bridge.start(event => events.push(event));
  const old = f.clients[0];
  old.emit("error", new Error("private-token"));
  old.emit("close");
  assert.equal(f.bridge.getStatus().state, "reconnecting");
  await assert.rejects(f.api.sendE2EEMessage("sensitive", "456"), /unavailable/);
  await delay(35);
  assert.deepEqual(f.calls, ["login", "register", "connect", "close", "connect"]);
  const current = f.clients[1];
  assert.strictEqual(current.session, old.session);
  assert.strictEqual(current.options.engine, old.options.engine);
  assert.strictEqual(current.device, old.device);
  old.emit("message", { id: "stale", from: "456", body: "ignore" });
  old.emit("error", new Error("late"));
  current.emit("message", { id: "new", from: "456", body: "ping" });
  assert.deepEqual(events.map(e => e.body), ["ping"]);
  current.emit("close");
  f.session.close();
  await delay(30);
  assert.equal(f.clients.length, 2);
  assert.equal(f.bridge.getStatus().state, "closed");
  assert.equal(f.classic.length, 0);
});

test("a stalled connect is bounded and closing cancels its scheduled retry", async t => {
  const f = fixture(t, { timeoutMs: 20, retryMs: 100 });
  f.lib.MessengerClient.prototype.connect = () => new Promise(() => {});
  const status = await f.bridge.start(() => {});
  assert.equal(status.state, "reconnecting");
  assert.equal(status.transportConnected, false);
  assert.deepEqual(f.calls, ["login", "register", "close"]);
  f.session.close();
});

test("close during bootstrap prevents late registration and dispatch", async t => {
  const f = fixture(t);
  let finish;
  f.lib.MessengerClient.prototype.login = () => new Promise(resolve => { finish = resolve; });
  const flight = f.bridge.start(() => assert.fail("stale dispatch"));
  await delay(0);
  f.bridge.close();
  finish({ fbid: 123, cat: "late" });
  assert.equal((await flight).state, "closed");
  assert.deepEqual(f.calls, ["close"]);
});

test("a failed library import leaves classic messaging available", async t => {
  const f = fixture(t, { load() { throw new Error("dependency unavailable"); } });
  assert.equal((await f.bridge.start(() => {})).lastError, "loading");
  assert.equal(f.api.sendMessage("hello", 123), "classic");
  await assert.rejects(f.api.sendMessage("hello", "456@msgr"), /unavailable/);
});

test("a failed handshake retries the registered device, without bootstrapping again", async t => {
  const f = fixture(t);
  const { prototype } = f.lib.MessengerClient;
  const connect = prototype.connect;
  prototype.connect = function () {
    prototype.connect = connect;
    throw new Error("connection failed");
  };
  assert.equal((await f.bridge.start(() => {})).state, "reconnecting");
  await delay(35);
  assert.equal(f.bridge.getStatus().state, "connected");
  assert.deepEqual(f.calls, ["login", "register", "close", "connect"]);
});

test("the off switch skips bootstrap while explicit encrypted sends remain protected", async t => {
  const f = fixture(t, { enabled: false });
  assert.equal((await f.bridge.start(() => {})).state, "disabled");
  assert.equal(f.clients.length, 0);
  await assert.rejects(f.api.sendE2EEMessage("secret", "456"), /unavailable/);
  assert.equal(f.classic.length, 0);
  assert.equal(f.api.sendMessage("regular", "456"), "classic");
});

test("closing a connection settles pending sends and prevents late dispatch", async t => {
  const f = fixture(t);
  let count = 0;
  await f.bridge.start(() => count++);
  const client = f.clients[0];
  client.sendMessage = () => new Promise(() => {});
  const pending = f.api.sendE2EEMessage("sensitive", "456");
  await delay(0);
  f.bridge.close();
  await assert.rejects(pending, /Encrypted/);
  client.emit("message", { id: "late", from: "456", text: "ping" });
  assert.equal(count, 0);
  assert.equal(f.classic.length, 0);
  assert.equal(f.bridge.getStatus().submitted, 0);
});

test("an expired CAT refreshes without a second account or companion login", async t => {
  const f = fixture(t);
  const proto = f.lib.MessengerClient.prototype;
  const login = proto.login;
  proto.login = async function () {
    const session = await login.call(this);
    session.catExpiration = Math.floor(Date.now() / 1000) - 100;
    return session;
  };
  proto.refreshCAT = async function () {
    f.calls.push("refresh");
    this.session.catExpiration = Math.floor(Date.now() / 1000) + 3600;
  };
  const status = await f.bridge.start(() => {});
  assert.equal(status.transportConnected, true);
  assert.deepEqual(f.calls, ["login", "refresh", "register", "connect"]);
});
