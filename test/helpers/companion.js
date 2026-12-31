"use strict";

const { EventEmitter } = require("node:events");
const fs = require("node:fs");
const os = require("node:os");
const path = require("node:path");
const { createMessengerSession } = require("../../ZAO-ENGINE/messengerSession");
const { installMessenger } = require("../../ZAO-ENGINE/messenger/bridge");

function fixture(t, options = {}) {
  const calls = [], clients = [], sent = [], classic = [], logs = [];
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "zao-messenger-"));
  const engine = {};
  class Client extends EventEmitter {
    constructor(opts) {
      super();
      clients.push(this);
      this.options = opts;
      this.device = opts.device || { jid: null };
    }
    async login() {
      calls.push("login");
      this.session = { fbid: 123, cat: "test-only" };
      return this.session;
    }
    async registerDevice() {
      if (!this.session) await this.login();
      calls.push("register");
      this.device.jid = { user: "123", device: 7, server: "msgr" };
    }
    saveDevice() { return { jid: this.device.jid, data: "fixture" }; }
    async connect() {
      if (!this.device.jid) await this.registerDevice();
      if (!this.session?.cat) throw new Error("Missing session");
      calls.push("connect");
    }
    async sendMessage(chat, content) {
      sent.push({ chat, content });
      return { id: "out-" + sent.length };
    }
    async react(chat, key, emoji) { sent.push({ chat, key, emoji }); }
    close() { calls.push("close"); this.emit("close"); }
  }
  const lib = {
    MessengerClient: Client, createWhalibmobEngine: () => engine,
    device: { fromJSON(data) { calls.push("restore"); return { ...data, restored: true }; } },
    media: { messageKey: key => key }
  };
  const api = {
    getAppState: () => [{ key: "c_user", value: "123" }, { key: "xs", value: "private-token" }],
    getCurrentUserID: () => "123",
    sendMessage(...args) { classic.push(args); return "classic"; },
    setMessageReaction(...args) { classic.push(args); },
    unsendMessage(...args) { classic.push(args); },
    editMessage(...args) { classic.push(args); }
  };
  const session = createMessengerSession({
    dir, load: () => lib, log: msg => logs.push(msg), retryMs: 10, enabled: true, ...options
  });
  const bridge = installMessenger(api, session, { threads: options.threads || "" });
  t.after(() => {
    session.close();
    fs.rmSync(dir, { recursive: true, force: true });
  });
  return { session, api, bridge, lib, dir, engine, calls, sent, classic, clients, logs };
}

module.exports = { fixture };
