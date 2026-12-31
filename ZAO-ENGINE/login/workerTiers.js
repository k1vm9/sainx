"use strict";

// Main.js can run Tier 2 as a dedicated worker. It must never become the
// primary worker's next startup tier or a simultaneous fallback candidate.
function workerTiers(tiers, forced = process.env.BOT_TIER, modes = global.config?.tierModes) {
  if (forced) return tiers.filter(t => t.tier === Number(forced));
  return modes?.["2"] === "active" ? tiers.filter(t => t.tier !== 2) : tiers;
}

module.exports = { workerTiers };
