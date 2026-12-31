"use strict";

const fs = require("fs-extra");
const { atomicWriteFileSync } = (() => {
  try {
    return require("../utils/atomicWrite");
  } catch (_) {
    return { atomicWriteFileSync: fs.writeFileSync.bind(fs) };
  }
})();

function patchCookieApi(api, accountInfo = {}) {
  if (!api || api.__zaoCookiePatched) return api;

  if (typeof api.getAppState === "function") {
    const getAppState = api.getAppState.bind(api);
    let persistPending = false;
    api.getAppState = function getAppStateAndPersist() {
      const state = getAppState();
      if (Array.isArray(state) && state.length && accountInfo.stateFile && !persistPending) {
        persistPending = true;
        setImmediate(() => {
          persistPending = false;
          try {
            const serialized = JSON.stringify(state, null, 2);
            atomicWriteFileSync(accountInfo.stateFile, serialized, "utf-8");
            if (accountInfo.altFile) {
              atomicWriteFileSync(accountInfo.altFile, serialized, "utf-8");
            }
          } catch (err) {
            console.warn(`[ CookiePatch ]: Could not persist refreshed cookies: ${err.message}`);
          }
        });
      }
      return state;
    };
  }

  if (typeof api.getBotInfo !== "function") {
    api.getBotInfo = async function getBotInfo() {
      const uid = api.getCurrentUserID ? api.getCurrentUserID() : null;
      if (!uid) return { uid: null };
      if (typeof api.getUserInfo !== "function") return { uid };
      const info = await new Promise((resolve, reject) => {
        api.getUserInfo(uid, (err, data) => {
          if (err) return reject(err);
          resolve(data && data[uid] ? data[uid] : data);
        });
      });
      return info || { uid };
    };
  }

  api.__zaoAccountTier = accountInfo.tier || 1;
  api.__zaoStateFile = accountInfo.stateFile;
  api.__zaoAltFile = accountInfo.altFile;
  api.__zaoLoginMethod = accountInfo.loginMethod || global.loginMethod || "unknown";

  if (typeof api.setOptions === "function") {
    const setOptions = api.setOptions.bind(api);
    api.setOptions = function setSafeOptions(options) {
      return setOptions(Object.assign({ listenEvents: true }, options));
    };
  }

  api.__zaoCookiePatched = true;
  console.log(`[ CookiePatch ]: Cookie persistence active — tier=${api.__zaoAccountTier} method=${api.__zaoLoginMethod}`);
  return api;
}

module.exports = { patchCookieApi };
