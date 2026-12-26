import { YAML } from "bun";
import { readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";

export function mergeUpdates(os, tag, feeds) {
  const mac = os === "mac";
  // Keep legacy path/sha512 on the architecture shipped before the split.
  const order = mac ? ["arm64", "x64"] : ["x64", "arm64"];
  const files = [];
  for (const arch of order) {
    const feed = feeds[arch];
    if (`v${feed.version}` !== tag) throw new Error(`Wrong release version for ${os} ${arch}`);
    const stem = `Jaz-${feed.version}${arch === "arm64" ? "-arm64" : ""}`;
    const installer = mac ? `${stem}-mac.zip` : `Jaz-Setup-${feed.version}-${arch}.exe`;
    const allowed = new Set([installer]);
    if (mac) allowed.add(`${stem}.dmg`);
    for (const file of feed.files) {
      if (!allowed.has(file.url) || !file.sha512) throw new Error(`Invalid update artifact: ${file.url}`);
      allowed.delete(file.url);
      files.push(file);
    }
    const primary = feed.files.find(file => file.url === installer);
    if (!primary || feed.path !== installer || feed.sha512 !== primary.sha512) {
      throw new Error(`Invalid update checksum or path for ${os} ${arch}`);
    }
  }
  const merged = { ...feeds[order[0]], files };
  if (mac) merged.minimumSystemVersion = "22.0.0";
  return merged;
}

if (import.meta.main) {
  const directory = process.argv[2];
  const outputs = [["mac", "latest-mac.yml"], ["win", "latest.yml"]].map(([os, name]) => {
    const read = arch => YAML.parse(readFileSync(join(directory, `updates-${os}-${arch}`, name), "utf8"));
    const feed = mergeUpdates(os, process.env.RELEASE_TAG, { arm64: read("arm64"), x64: read("x64") });
    return [join(directory, name), YAML.stringify(feed, null, 2) + "\n"];
  });
  for (const [path, contents] of outputs) writeFileSync(path, contents);
}
