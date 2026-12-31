"use strict";

const { MessengerClient } = require("messengerlibmob");
const { cookiesToString, hasMandatory } = require("./fca");

function createMessengerSession(Client = MessengerClient) {
  let client = null;
  let loginPromise = null;

  function initialize(appState) {
    if (loginPromise) return loginPromise;
    if (!hasMandatory(appState)) {
      return Promise.reject(new Error("Messenger companion requires c_user and xs cookies."));
    }

    client = new Client({ cookies: cookiesToString(appState) });
    loginPromise = client.login().then(session => ({
      client,
      session,
      e2eeReady: false
    }));
    return loginPromise;
  }

  function close() {
    if (client) client.close();
    client = null;
    loginPromise = null;
  }

  return { initialize, close, getClient: () => client };
}

module.exports = createMessengerSession();
module.exports.createMessengerSession = createMessengerSession;
