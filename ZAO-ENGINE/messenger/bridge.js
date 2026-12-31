"use strict";

const { AsyncLocalStorage } = require("node:async_hooks");
const { address, handle, parseHandle, normalizeMessage, recentMessages } = require("./events");

function withCallback(operation, callback) {
  const task = Promise.resolve().then(operation);
  if (typeof callback === "function") {
    return task.then(value => callback(null, value), err => callback(err));
  }
  // FCA commands also make fire-and-forget calls (especially unsend).
  // Awaiters still get the original rejection.
  task.catch(() => {});
  return task;
}

function contentOf(form, reply) {
  const data = typeof form === "string" ? { body: form } : form;
  if (!data || data.attachment || data.sticker || data.url || data.attachments?.length) {
    throw new Error("Encrypted media upload unavailable");
  }
  const replyTo = reply?.id;
  if (["image", "video", "audio", "document", "sticker", "location"].includes(data.type)) {
    if (!Buffer.isBuffer(data.subProtocol)) throw new Error("Missing encrypted media descriptor");
    return { type: data.type, subProtocol: data.subProtocol, caption: data.caption,
      fileName: data.fileName, replyTo };
  }
  const text = data.body ?? data.text;
  if (typeof text !== "string" || !text || (data.type && data.type !== "text")) {
    throw new Error("Unsupported encrypted message");
  }
  const mentions = (data.mentions || []).map(entry => address(entry?.id ?? entry));
  if (mentions.includes(null)) throw new Error("Invalid encrypted mention");
  return { type: "text", text, mentions, replyTo };
}

function installMessenger(api, session, { threads = process.env.ZAO_E2EE_THREADS || "" } = {}) {
  if (api.messenger) return api.messenger;
  const uid = String(api.getCurrentUserID());
  const scoped = new AsyncLocalStorage();
  const seen = recentMessages();
  const routes = new Map();
  for (const id of threads.split(",").map(s => s.trim()).filter(Boolean)) {
    const chat = address(id);
    if (!chat) {
      console.warn("[Messenger] Invalid ZAO_E2EE_THREADS entry. Check the configured destination.");
      const numeric = id.split("@")[0];
      if (/^\d+$/.test(numeric)) routes.set(numeric, null);
      continue;
    }
    routes.set(chat.split("@")[0], chat);
  }
  const classic = api.sendMessage.bind(api);
  const wantsEncrypted = (form, tid, reply) => Boolean(
    scoped.getStore() || form?.e2ee === true || routes.has(String(tid)) ||
    String(tid).includes("@") || tid?.server || String(reply).startsWith("e2ee:")
  );

  api.sendMessage = function sendMessage(form, tid, callback, replyID) {
    const reply = typeof callback === "string" ? callback : replyID;
    if (!wantsEncrypted(form, tid, reply)) return classic(...arguments);
    const cb = typeof callback === "function" ? callback : replyID;
    return withCallback(async () => {
      if (routes.get(String(tid)) === null) throw new Error("Invalid encrypted route");
      const context = scoped.getStore();
      const target = parseHandle(reply);
      const hint = context || target?.chat || routes.get(String(tid));
      const chat = hint && hint.split("@")[0] === String(tid) ? hint : address(tid);
      if (!chat || (context && context !== chat) || (target && target.chat !== chat)) {
        throw new Error("Encrypted destination mismatch");
      }
      const content = contentOf(form, target || (reply && typeof reply !== "function" ? { id: reply } : null));
      const info = await session.send(client => client.sendMessage(chat, content));
      const id = info?.messageID ?? info?.messageId ?? info?.id ?? info?.key?.id;
      return {
        threadID: chat.split("@")[0], messageID: handle(chat, id, uid),
        e2ee: true, chatJid: chat, timestamp: info?.timestamp || Date.now()
      };
    }, cb);
  };

  // Go through the normal pipeline, including rate limits and shutdown checks.
  api.sendE2EEMessage = (form, tid, ...args) => {
    const payload = typeof form === "string" ? { body: form } : { ...form };
    return api.sendMessage({ ...payload, e2ee: true }, tid, ...args);
  };
  for (const [method, index] of [["setMessageReaction", 1], ["unsendMessage", 0], ["editMessage", 1]]) {
    const original = api[method]?.bind(api);
    if (!original && method !== "setMessageReaction") continue;
    api[method] = function (...args) {
      const mid = args[index];
      if (!scoped.getStore() && !String(mid).startsWith("e2ee:")) return original?.(...args);
      return withCallback(() => {
        const target = parseHandle(mid);
        if (!target || (scoped.getStore() && scoped.getStore() !== target.chat)) {
          throw new Error("Missing encrypted message reference");
        }
        if (method !== "setMessageReaction") throw new Error("Encrypted operation unsupported");
        return session.send((client, lib) => {
          const key = lib.media.messageKey({
            remoteJID: target.chat, id: target.id, fromMe: target.author === uid,
            participant: target.chat.endsWith("@g.us") && target.author ? address(target.author) : undefined
          });
          return client.react(target.chat, key, args[0]);
        });
      }, args.find(arg => typeof arg === "function"));
    };
  }

  // Preserve numeric FCA IDs for permissions, cooldowns and the database.
  // Async context keeps concurrent commands in the same DM independent.
  function receive(payload, dispatch) {
    if (global.__draining) return false;
    const event = normalizeMessage(payload, uid);
    if (!event || seen(event, parseHandle(event.messageID).id)) return false;
    const result = scoped.run(event.chatJid, () => dispatch(event));
    if (result?.catch) result.catch(() => console.warn("[Messenger] Event dispatch failed."));
    return true;
  }

  api.messenger = {
    start: dispatch => session.initialize(api, payload => receive(payload, dispatch)),
    fromFca(event, dispatch) {
      if (event?.e2ee || event?.isE2EE || event?.isEncrypted) return receive(event, dispatch);
      if (event && !seen(event, event.messageID)) return dispatch(event);
    },
    wantsEncrypted,
    getStatus: session.getStatus,
    close: session.close
  };
  return api.messenger;
}

module.exports = { installMessenger };
