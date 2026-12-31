"use strict";

const test = require("node:test");
const assert = require("node:assert/strict");
const { createLoginAdapter } = require("../ZAO-ENGINE/fca");
const { fixture } = require("./helpers/companion");

test("FCA adapter shares one in-flight AppState login", async () => {
  let calls = 0;
  const adapter = createLoginAdapter((loginData, options, callback) => {
    calls++;
    assert.deepEqual(loginData, { appState: [{ key: "c_user", value: "123" }] });
    setImmediate(() => callback(null, {
      getCurrentUserID: () => "123",
      sendMessage() {},
      getAppState: () => loginData.appState
    }));
  }, 1000);

  const loginData = { appState: [{ key: "c_user", value: "123" }] };
  const first = adapter(loginData);
  const second = adapter(loginData);
  assert.strictEqual(first, second);

  const api = await first;
  assert.equal(calls, 1);
  assert.equal(api.getUID(), "123");
});

test("FCA adapter rejects credential-based login before calling FCA", async () => {
  let calls = 0;
  const adapter = createLoginAdapter(() => calls++, 1000);

  await assert.rejects(adapter({ email: "unused", password: "unused" }), /AppState cookies/);
  assert.equal(calls, 0);
});

test("one FCA login, one listener and one Messenger bootstrap per active API", async t => {
  const f = fixture(t);
  let classic = 0, listeners = 0;
  const login = createLoginAdapter((data, options, done) => {
    classic++;
    done(null, { ...f.api, listenMqtt() { listeners++; } });
  });
  const api = await login({ appState: f.api.getAppState() });
  api.listenMqtt(() => {});
  const listener = () => {};
  const first = f.session.initialize(api, listener);
  assert.strictEqual(first, f.session.initialize(api, listener));
  const status = await first;
  assert.equal(status.transportConnected, true);
  assert.equal(status.e2eeReady, false);
  assert.equal(classic, 1);
  assert.equal(listeners, 1);
  assert.equal(f.clients.length, 1);
  assert.equal(f.clients[0].options.cookies, "c_user=123; xs=private-token");
  assert.strictEqual(f.clients[0].options.engine, f.engine);
  assert.deepEqual(f.calls, ["login", "register", "connect"]);
  await assert.rejects(f.session.initialize({ ...api }, listener), /active companion/);
});

test("a dedicated secondary worker never shares the primary login sequence", () => {
  const { workerTiers } = require("../ZAO-ENGINE/login/workerTiers");
  const order = [{ tier: 2 }, { tier: 3 }, { tier: 1 }];
  const modes = { 2: "active" };
  assert.deepEqual(workerTiers(order, "", modes), [{ tier: 3 }, { tier: 1 }]);
  assert.deepEqual(workerTiers(order, "2", modes), [{ tier: 2 }]);
  assert.deepEqual(workerTiers(order, "", { 2: "standby" }), order);
});
