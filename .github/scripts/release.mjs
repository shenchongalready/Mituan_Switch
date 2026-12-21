import { readFileSync, statSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import assert from "node:assert/strict";

const read = (file) => readFileSync(file, "utf8").trim();
const { version } = JSON.parse(read("src-tauri/tauri.conf.json"));
assert.match(version, /^\d+\.\d+\.\d+$/);
const tag = `v${version}`;
if (process.env.GITHUB_EVENT_NAME === "push") {
  assert.equal(process.env.GITHUB_REF, `refs/tags/${tag}`);
}
const summary = JSON.parse(read(`src/mituan/whats-new/${version}.json`));
assert.equal(summary.version, version);
const labels = { new: "新增", fix: "修复", improve: "改进" };
const notes = summary.items
  .map(({ type, text }) => {
    assert.ok(Object.hasOwn(labels, type));
    return `- ${labels[type]} · ${text}`;
  })
  .join("\n");
const target = process.argv[2];
if (!target) {
  console.log(version);
} else {
  const prefix = `Mituan-Switch-${tag}`;
  const asset = (suffix) => {
    const file = `${prefix}-${suffix}`;
    const path = join(target, file);
    assert.ok(statSync(path).size > 0, file);
    const signature = read(`${path}.sig`);
    assert.match(signature, /^[a-zA-Z0-9+/]+=*$/);
    return {
      url: `https://github.com/${process.env.GITHUB_REPOSITORY}/releases/download/${tag}/${file}`,
      signature,
    };
  };
  assert.ok(process.env.GITHUB_REPOSITORY);
  const mac = asset("macOS-universal.app.tar.gz");
  const windows = asset("Windows-x64.msi");
  const manifest = {
    version,
    notes,
    pub_date: new Date().toISOString(),
    platforms: {
      "darwin-aarch64": mac,
      "darwin-x86_64": mac,
      "windows-x86_64": windows,
    },
  };
  writeFileSync(
    join(target, "latest.json"),
    JSON.stringify(manifest, null, 2) + "\n",
  );
  writeFileSync(
    "release-notes.md",
    `## Mituan Switch ${tag}\n\n${notes}\n\nmacOS 请下载通用版 DMG，Windows x64 请下载 MSI 或便携版 ZIP。首次使用需要米团账号。\n`,
  );
}
