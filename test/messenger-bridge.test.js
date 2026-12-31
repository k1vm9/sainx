"use strict";

const test = require("node:test");
const assert = require("node:assert/strict");
const { setImmediate: tick } = require("node:timers/promises");
const { fixture } = require("./helpers/companion");
const { normalizeMessage } = require("../ZAO-ENGINE/messenger/events");
const { patch } = require("../ZAO-ENGINE/sendPipeline");

test("decoded DMs, replies and reactions keep FCA IDs, callback keys and encrypted destinations", async t => {
  const f = fixture(t);
  const events = [];
  await f.bridge.start(event => events.push(event));
  const client = f.clients[0];
  const sent = await f.api.sendE2EEMessage("hello", "456");
  client.emit("message", { from: "456.7@msgr", text: "ping", id: "a" });
  client.emit("message", {
    sender: { user: "456", server: "msgr", device: 2 }, id: "b",
    text: "answer", replyTo: { id: "out-1", sender: "123" }
  });
  client.emit("message", {
    id: "c", from: "456", reaction: { key: { id: "out-1", fromMe: true }, text: "👍" }
  });
  assert.deepEqual(events.map(e => e.type), ["message", "message_reply", "message_reaction"]);
  const [dm, reply, reaction] = events;
  assert.equal(dm.isGroup, false);
  assert.equal(dm.senderID, "456");
  assert.equal(dm.threadID, "456");
  assert.equal(dm.chatJid, "456@msgr");
  assert.equal(reply.messageReply.messageID, sent.messageID);
  assert.equal(reaction.messageID, sent.messageID);
  assert.equal(reaction.userID, "456");
  assert.equal(reaction.reaction, "👍");
  assert.equal(f.bridge.getStatus().received, 3);
  await f.api.setMessageReaction("👍", dm.messageID);
  assert.deepEqual(f.sent.at(-1).key, {
    remoteJID: "456@msgr", fromMe: false, id: "a", participant: undefined
  });
  await assert.rejects(f.api.unsendMessage(dm.messageID), /unsupported/);
  await assert.rejects(f.api.editMessage("edit", dm.messageID), /unsupported/);
  assert.equal(f.classic.length, 0);
});

test("raw, undecrypted, malformed, misdirected and self messages cannot dispatch", async t => {
  const f = fixture(t);
  const events = [];
  await f.bridge.start(event => events.push(event));
  const client = f.clients[0];
  const valid = { from: "456", text: "ping", id: "test" };
  client.emit("frame", Buffer.from(JSON.stringify(valid)));
  for (const payload of [
    Buffer.from("ping"), valid.text, { ...valid, decrypted: false }, { ...valid, id: undefined },
    { ...valid, from: "123" }, { ...valid, chat: "555@msgr" }, { ...valid, fromMe: true },
    { ...valid, from: "456@example.com" }, { ...valid, key: { fromMe: true } }
  ]) client.emit("message", payload);
  assert.deepEqual(events, []);
  assert.equal(f.bridge.getStatus().frames, 1);
  assert.equal(f.bridge.getStatus().e2eeReady, false);
});

test("deduplicate by ID across listeners without suppressing repeated text", async t => {
  const f = fixture(t);
  const events = [];
  const dispatch = event => events.push(event.body);
  await f.bridge.start(dispatch);
  const client = f.clients[0];
  const msg = { senderID: "456", threadID: "456", body: "ping", messageID: "abc", type: "message" };
  client.emit("message", msg);
  client.emit("message", msg);
  f.bridge.fromFca(msg, dispatch);
  f.bridge.fromFca({ ...msg, messageID: "def" }, dispatch);
  client.emit("message", { ...msg, messageID: "def" });
  client.emit("message", { ...msg, messageID: "ghi" });
  assert.deepEqual(events, ["ping", "ping", "ping"]);
});

test("async encrypted command replies stay scoped alongside classic sends to the same peer", async t => {
  const f = fixture(t);
  f.api.__zaoFcaModernized = true;
  t.mock.method(require("../ZAO-ENGINE/outgoingThrottle"), "check", async () => {});
  patch(f.api);
  const operations = [];
  await f.bridge.start(event => {
    operations.push((async () => {
      await tick();
      await f.api.sendMessage("in scope", event.threadID);
      await f.api.sendMessage("quoted", event.threadID, event.messageID);
      await assert.rejects(f.api.sendMessage("wrong peer", "789"), /mismatch/);
      return event;
    })());
  });
  f.clients[0].emit("message", { id: "abc", from: "456", text: "ping" });
  assert.equal(await f.api.sendMessage("classic", "456"), "classic");
  const [dm] = await Promise.all(operations);
  await f.api.sendMessage("delayed", "456", undefined, dm.messageID);
  assert.deepEqual(f.sent.map(e => e.chat), ["456@msgr", "456@msgr", "456@msgr"]);
  assert.deepEqual(f.sent.map(e => e.content.replyTo), [undefined, "abc", "abc"]);
  assert.deepEqual(f.classic.map(e => e[0]), ["classic"]);
});

test("explicit thread routes, mentions and prepared encrypted descriptors go to the companion", async t => {
  const f = fixture(t, { threads: "456, 789@g.us" });
  await f.bridge.start(() => {});
  await f.api.sendMessage({ body: "mention", mentions: [{ id: "123", tag: "@person" }] }, "456");
  assert.deepEqual(f.sent[0].content.mentions, ["123@msgr"]);
  const descriptor = Buffer.from("media descriptor");
  await f.api.sendMessage({ type: "image", subProtocol: descriptor }, "789");
  assert.equal(f.sent[1].chat, "789@g.us");
  assert.strictEqual(f.sent[1].content.subProtocol, descriptor);
  await assert.rejects(f.api.sendMessage({ body: "caption", attachment: {} }, "456"), /upload/);
  await assert.rejects(f.api.sendE2EEMessage("sensitive", "bad"), /mismatch/);
  await assert.rejects(f.api.sendMessage("sensitive", "456@unknown"), /mismatch/);
  assert.equal(f.classic.length, 0);
  assert.equal(f.api.sendMessage("classic", "123"), "classic");
});

test("encrypted callback errors are sanitized, delivered once and never retried on FCA", async t => {
  const f = fixture(t);
  await f.bridge.start(() => {});
  const callbacks = [];
  f.clients[0].sendMessage = async () => { throw new Error("engine.encrypt needs private-token"); };
  await f.api.sendMessage("secret", "456@msgr", (err, info) => callbacks.push({ err, info }));
  assert.equal(callbacks.length, 1);
  assert.match(callbacks[0].err.message, /recipient session unavailable/);
  assert.equal(callbacks[0].info, undefined);
  await assert.rejects(f.api.sendE2EEMessage("secret", "456"), /recipient session unavailable/);
  assert.doesNotMatch(JSON.stringify([f.logs, f.bridge.getStatus()]), /secret|private-token/);
  assert.equal(f.classic.length, 0);
  assert.equal(f.bridge.getStatus().submitted, 0);
});

test("an upstream write with no message ID never fabricates one or claims delivery", async t => {
  const f = fixture(t);
  await f.bridge.start(() => {});
  f.clients[0].sendMessage = async () => ({ size: 42, jid: { user: "456" } });
  const info = await f.api.sendE2EEMessage("test", "456");
  assert.equal(info.messageID, null);
  assert.equal(info.delivered, undefined);
  assert.equal(f.bridge.getStatus().submitted, 1);
  assert.equal(f.bridge.getStatus().e2eeReady, false);
});

test("group participant is separate from the chat destination", () => {
  const event = normalizeMessage({
    key: { remoteJid: "765@g.us", participant: "456:12@msgr", id: "g1" },
    message: { conversation: "ping" }
  }, "123");
  assert.equal(event.isGroup, true);
  assert.equal(event.threadID, "765");
  assert.equal(event.senderID, "456");
  assert.equal(event.chatJid, "765@g.us");
});

test("a first decoded message delivered inside connect can immediately reply", async t => {
  const f = fixture(t);
  f.lib.MessengerClient.prototype.connect = async function () {
    this.emit("message", { from: "456", id: "first", text: "ping" });
  };
  let reply;
  await f.bridge.start(event => { reply = f.api.sendMessage("reply", event.threadID); });
  assert.equal((await reply).chatJid, "456@msgr");
  assert.equal(f.classic.length, 0);
});

test("FCA-marked encrypted messages have the same safeguards and permission IDs", async t => {
  const f = fixture(t);
  await f.bridge.start(() => {});
  const events = [];
  f.bridge.fromFca({ type: "message_reaction", e2ee: true, messageID: "out",
    userID: "456", senderID: "123", threadID: "456", reaction: "👍" }, e => events.push(e));
  assert.equal(events[0].userID, "456");
  assert.equal(events[0].messageID, "e2ee:456@msgr:123:out");
  f.bridge.fromFca({ type: "receipt", e2ee: true, messageID: "other",
    from: "456", body: "must not execute" }, e => events.push(e));
  assert.equal(events.length, 1);
});
