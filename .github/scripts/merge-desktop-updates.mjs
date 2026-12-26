import { readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";

const directory = process.argv[2];
const tag = process.env.RELEASE_TAG;

merge("mac", "latest-mac.yml", ["arm64", "x64"]);
merge("win", "latest.yml", ["x64", "arm64"]);

function merge(os, filename, architectures) {
  const urls = new Set();
  const parts = architectures.map((arch) => {
    const path = join(directory, `updates-${os}-${arch}`, filename);
    const part = Bun.YAML.parse(readFileSync(path, "utf8"));
    if (`v${part.version}` !== tag) throw new Error(`Wrong release version in ${path}`);
    const primary = part.files.find((file) => file.url === part.path);
    const suffix = os === "mac" ? "-mac.zip" : `-${arch}.exe`;
    if (!primary?.url.endsWith(suffix) || !primary.sha512 || primary.sha512 !== part.sha512) {
      throw new Error(`Invalid update artifact in ${path}`);
    }
    for (const { url } of part.files) {
      if (urls.has(url) || url.includes("arm64") !== (arch === "arm64")) {
        throw new Error(`Conflicting update artifact ${url} in ${path}`);
      }
      urls.add(url);
    }
    return part;
  });

  // Keep path and sha512 paired for old clients on each platform's original architecture.
  const merged = { ...parts[0], files: parts.flatMap((part) => part.files) };
  if (os === "mac") merged.minimumSystemVersion = "22.0.0";
  writeFileSync(join(directory, filename), Bun.YAML.stringify(merged, null, 2) + "\n");
}
