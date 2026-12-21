const crypto = require("node:crypto");
const { promisify } = require("node:util");
const derive = promisify(crypto.pbkdf2);
const iterations = 220000;

async function credentials(secret) {
  const salt = crypto.randomBytes(16).toString("hex");
  const key = await derive(secret, Buffer.from(salt, "hex"), iterations, 32, "sha512");
  return { salt, passwordHash: key.toString("hex"), iterations };
}

async function matches(secret, record) {
  // Preserve the original work factor for passwords saved before 1.2.62.
  const rounds = record?.iterations ?? 120000;
  if (![120000, iterations].includes(rounds) || !/^[a-f0-9]{32}$/i.test(record?.salt) ||
      !/^[a-f0-9]{64}$/i.test(record?.passwordHash)) return false;
  const key = await derive(secret, Buffer.from(record.salt, "hex"), rounds, 32, "sha512");
  return crypto.timingSafeEqual(key, Buffer.from(record.passwordHash, "hex"));
}

module.exports = { credentials, matches };
