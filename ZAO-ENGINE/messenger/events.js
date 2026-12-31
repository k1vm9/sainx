"use strict";

// FCA uses numeric thread IDs. Keep the actual destination and origin in the
// message handle so delayed reactions and replies survive callback persistence.
function address(value) {
  if (value && typeof value === "object") {
    if (!value.user) return null;
    value = String(value.user) + "@" + (value.server || "msgr");
  }
  const match = /^([1-9]\d*)(?:[.:]\d+)?(?:@(msgr|g\.us))?$/.exec(String(value));
  return match ? match[1] + "@" + (match[2] || "msgr") : null;
}

function handle(chat, id, author) {
  if (typeof id !== "string" && typeof id !== "number") return null;
  if (!id || String(id).length > 512 || /[\r\n]/.test(id)) return null;
  return "e2ee:" + chat + ":" + (author || "") + ":" + id;
}

function parseHandle(value) {
  if (typeof value !== "string" || !value.startsWith("e2ee:")) return null;
  const match = /^e2ee:([^:]+):(\d*):(.+)$/.exec(value);
  if (!match || address(match[1]) !== match[1]) throw new Error("Invalid encrypted message ID");
  return { chat: match[1], author: match[2], id: match[3] };
}

function textOf(msg) {
  const text = msg.body ?? msg.text ?? msg.content?.text ?? msg.message?.conversation ??
    msg.message?.extendedTextMessage?.text ?? msg.message?.text ?? msg.message;
  return typeof text === "string" ? text : (typeof text?.text === "string" ? text.text : "");
}

// Only called for a decoded library message. Do not probe raw frames or
// interpret transport bytes as JSON, text, IDs, or authorization metadata.
function normalizeMessage(msg, uid) {
  if (!msg || typeof msg !== "object" || ArrayBuffer.isView(msg) || msg.fromMe ||
      msg.key?.fromMe || msg.isSelf || msg.decrypted === false || msg.e2ee === false) return null;
  if (msg.type && !["message", "message_reply", "message_reaction", "reaction", "text",
      "image", "audio", "video", "document", "sticker", "location"].includes(msg.type)) return null;
  const key = msg.key || {};
  const reactor = msg.type === "message_reaction" ? msg.userID : undefined;
  const sender = address(reactor ?? msg.senderID ?? msg.senderJid ?? msg.senderJID ?? msg.sender ?? msg.participant ??
    key.participant ?? msg.from ?? key.remoteJid ?? key.remoteJID);
  if (!sender?.endsWith("@msgr")) return null;
  const senderID = sender.split("@")[0];
  if (senderID === uid) return null;
  const chat = address(msg.chatJid ?? msg.chatJID ?? msg.chat ?? msg.remoteJid ?? key.remoteJid ??
    key.remoteJID ?? msg.threadID ?? msg.from ?? sender);
  if (!chat) return null;
  const threadID = chat.split("@")[0];
  const isGroup = chat.endsWith("@g.us") || msg.isGroup === true;
  if (!isGroup && threadID !== senderID) return null;
  const value = msg.timestampMs ?? msg.timestamp ?? msg.messageTimestamp;
  const timestamp = Number(value) || Date.now();
  const event = {
    senderID, threadID, isGroup, e2ee: true, chatJid: chat,
    timestamp: timestamp < 1e12 ? timestamp * 1000 : timestamp,
    attachments: [], mentions: {}
  };
  const id = msg.messageID ?? msg.id ?? key.id ?? msg.messageId;
  const reaction = msg.reaction ?? msg.message?.reactionMessage ??
    (msg.type === "reaction" ? msg : null);
  if (reaction != null) {
    const target = reaction.key || msg.targetKey || {};
    const targetId = target.id ?? msg.targetMessageID ?? reaction.messageID ??
      (msg.type === "message_reaction" ? id : null);
    const author = target.fromMe ? uid : address(target.participant)?.split("@")[0] ||
      (msg.type === "message_reaction" ? address(msg.senderID)?.split("@")[0] : "");
    const messageID = handle(chat, targetId, author);
    const emoji = typeof reaction === "string" ? reaction : reaction.text;
    if (!messageID || typeof emoji !== "string") return null;
    return { ...event, type: "message_reaction", messageID, userID: senderID, reaction: emoji };
  }
  const messageID = handle(chat, id, senderID);
  const body = textOf(msg);
  const attachments = Array.isArray(msg.attachments) ? msg.attachments : [];
  if (!messageID || (!body && !attachments.length)) return null;
  const reply = msg.messageReply ?? msg.replyTo ?? msg.quoted;
  const result = { ...event, type: "message", messageID, body, attachments };
  if (Array.isArray(msg.mentions)) {
    for (const mention of msg.mentions) {
      const peer = address(mention?.id ?? mention);
      if (peer?.endsWith("@msgr")) result.mentions[peer.split("@")[0]] = String(mention?.tag ?? "");
    }
  }
  if (reply) {
    const replyId = typeof reply === "object" ? reply.messageID ?? reply.id ?? reply.key?.id : reply;
    const author = address(reply.senderID ?? reply.sender ?? reply.key?.participant)?.split("@")[0] || uid;
    const replyHandle = handle(chat, replyId, author);
    if (replyHandle) {
      result.type = "message_reply";
      result.messageReply = {
        threadID, senderID: author, messageID: replyHandle, body: textOf(reply),
        attachments: [], e2ee: true, chatJid: chat
      };
    }
  }
  return result;
}

// Share a bounded recent-ID window between valid FCA and companion messages.
// Do not deduplicate by body. Two identical commands can be intentional.
function recentMessages() {
  const seen = new Map();
  return (event, id) => {
    if (!id || !["message", "message_reply", "message_reaction"].includes(event.type)) return false;
    const reaction = event.type === "message_reaction";
    const key = JSON.stringify([String(event.threadID), String(id), reaction ? event.userID : null,
      reaction ? event.reaction : null]);
    const now = Date.now();
    if (seen.get(key) > now) return true;
    seen.delete(key);
    seen.set(key, now + (reaction ? 3000 : 120000));
    if (seen.size > 4096) seen.delete(seen.keys().next().value);
    return false;
  };
}

module.exports = { address, handle, parseHandle, normalizeMessage, recentMessages };
