const fs   = require("fs-extra");
const path = require("path");

module.exports.config = {
  name: "حسابات",
  version: "1.0.0",
  hasPermssion: 2,
  credits: "ZAO",
  description: "عرض حالة ملفات الجلسات والحساب النشط",
  commandCategory: "النظام",
  usages: "حسابات",
  cooldowns: 5
};

module.exports.run = async function ({ api, event }) {
  const { threadID, messageID, senderID } = event;

  const adminIDs = (global.config?.ADMINBOT || []).map(String);
  if (!adminIDs.includes(String(senderID))) {
    return api.sendMessage("⛔ هذا الأمر خاص بأدمن البوت فقط.", threadID, messageID);
  }

  const cwd = process.cwd();

  const TIERS = [
    {
      tier: 1,
      stateFile:  "sessions/ZAO-STATE.json",
      altFile:    "sessions/alt.json"
    },
    {
      tier: 2,
      stateFile:  "sessions/ZAO-STATEX.json",
      altFile:    "sessions/altx.json"
    },
    {
      tier: 3,
      stateFile:  "sessions/ZAO-STATEV.json",
      altFile:    "sessions/altv.json"
    }
  ];

  function fileInfo(filename) {
    const full = path.join(cwd, filename);
    try {
      if (!fs.existsSync(full)) return "❌ غير موجود";
      const stat = fs.statSync(full);
      const kb   = (stat.size / 1024).toFixed(1);
      if (stat.size < 10) return `⚠️ فارغ (${kb}KB)`;
      return `✅ موجود (${kb}KB)`;
    } catch (_) {
      return "⚠️ خطأ في القراءة";
    }
  }

  const activeTier   = global.activeAccountTier || "—";
  const loginMethod  = global.loginMethod        || "—";
  const activeState  = global.activeStateFile    ? path.basename(global.activeStateFile)  : "—";
  const activeAlt    = global.activeAltFile       ? path.basename(global.activeAltFile)    : "—";

  const methodLabel  = loginMethod === "appstate-alt"
    ? "🍪 كوكيز (alt)"
    : loginMethod === "appstate"
    ? "🍪 كوكيز (رئيسي)"
    : loginMethod;

  const lines = [
    "┌───────────────────────────┐",
    "│   🔐 حالة ملفات الحسابات   │",
    "└───────────────────────────┘",
    "",
    `✨ الحساب النشط: الطبقة ${activeTier}`,
    `🔑 طريقة الدخول: ${methodLabel}`,
    `📄 الملف الرئيسي: ${activeState}`,
    `📄 الملف الاحتياطي: ${activeAlt}`,
    ""
  ];

  for (const t of TIERS) {
    const isActive = (t.tier === activeTier);
    const mark = isActive ? "◀ نشط" : "";
    lines.push(`${isActive ? "🟢" : "⚪"} ──── الطبقة ${t.tier} ${mark} ────`);
    lines.push(`   🍪 ${t.stateFile}: ${fileInfo(t.stateFile)}`);
    lines.push(`   🍪 ${t.altFile}: ${fileInfo(t.altFile)}`);
    lines.push("");
  }

  lines.push("💡 لإضافة أو تحديث الجلسة: استخدم لوحة التحكم أو ارفع AppState صالحاً.");

  return api.sendMessage(lines.join("\n"), threadID, messageID);
};
