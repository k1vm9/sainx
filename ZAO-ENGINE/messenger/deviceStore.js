"use strict";

const fs = require("node:fs");
const path = require("node:path");
const { randomUUID } = require("node:crypto");

function validateDevice(device, uid) {
  const jid = device?.jid;
  if (!jid || String(jid.user) !== uid || jid.server !== "msgr" ||
      !Number.isSafeInteger(jid.device) || jid.device < 0) {
    throw new Error("Invalid or mismatched Messenger device");
  }
}

function deviceStore(uid, dir = process.env.ZAO_MESSENGER_DIR ||
    path.join(process.cwd(), "data", "messenger")) {
  if (!/^[1-9]\d*$/.test(uid)) throw new Error("Invalid Messenger UID");
  fs.mkdirSync(dir, { recursive: true, mode: 0o700 });
  const file = path.join(dir, uid + ".json");

  return {
    load(lib) {
      let raw;
      try {
        raw = fs.readFileSync(file, "utf8");
      } catch (err) {
        if (err.code === "ENOENT") return null;
        throw err;
      }
      // The constructor treats any object containing jid as a live device.
      // Decode the persisted base64 fields first, including on a warm restart.
      const saved = JSON.parse(raw);
      validateDevice(saved, uid);
      const device = lib.device.fromJSON(saved);
      validateDevice(device, uid);
      return device;
    },

    save(client) {
      const device = client.saveDevice();
      validateDevice(device, uid);
      const tmp = file + "." + randomUUID() + ".tmp";
      try {
        fs.writeFileSync(tmp, JSON.stringify(device), {
          flag: "wx", mode: 0o600, encoding: "utf8", flush: true
        });
        fs.renameSync(tmp, file);
      } finally {
        fs.rmSync(tmp, { force: true });
      }
    }
  };
}

module.exports = { deviceStore, validateDevice };
