const GRACE_MS = 7 * 24 * 60 * 60 * 1000;

function unusedStudioImage(file, prefix, used, now) {
  const { metadata: tags, contentType, timeCreated, generation } = file.metadata;
  return file.name.startsWith(prefix) &&
    /^[A-Za-z0-9_-]+\/[a-f0-9-]{36}_WaltonCast_[A-Za-z_]+\.jpg$/i.test(file.name.slice(prefix.length)) &&
    tags?.source === "slide-metrics" && contentType === "image/jpeg" &&
    Date.parse(timeCreated) <= now - GRACE_MS && /^\d+$/.test(generation || "") &&
    !used.has(file.name);
}

module.exports = { unusedStudioImage };
