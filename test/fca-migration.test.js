"use strict";

const test = require("node:test");
const assert = require("node:assert/strict");
const { createLoginAdapter } = require("../ZAO-ENGINE/fca");
const { createMessengerSession } = require("../ZAO-ENGINE/messengerSession");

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

test("Messenger companion shares cookies and memoizes its session login", async () => {
  let constructions = 0;
  let logins = 0;
  class FakeMessengerClient {
    constructor(options) {
      constructions++;
      this.options = options;
    }

    async login() {
      logins++;
      return { fbid: 123 };
    }

    close() {}
  }

  const manager = createMessengerSession(FakeMessengerClient);
  const appState = [
    { key: "c_user", value: "123" },
    { key: "xs", value: "session" }
  ];
  const first = manager.initialize(appState);
  const second = manager.initialize(appState);
  assert.strictEqual(first, second);

  const result = await first;
  assert.equal(constructions, 1);
  assert.equal(logins, 1);
  assert.equal(result.client.options.cookies, "c_user=123; xs=session");
  assert.equal(result.e2eeReady, false);
});
