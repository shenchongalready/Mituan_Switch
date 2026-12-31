"""Release checks for Mituan Switch. Only the final API call can modify GitHub."""
import base64
import csv
import hashlib
import io
import json
import os
import plistlib
import re
import subprocess
import sys
import tarfile
import tempfile
import time
from pathlib import Path


TAG = os.environ["RELEASE_TAG"]
REPO = os.environ["GITHUB_REPOSITORY"]
READ_ONLY = os.environ["VERIFY_ONLY"] == "true"
TMP = Path(os.environ["RUNNER_TEMP"])
RELEASE = TMP / "mituan-verified-release.json"
PREFIX = f"Mituan-Switch-{TAG}-"
MAC = PREFIX + "macOS-universal.app.tar.gz"
DMG = PREFIX + "macOS-universal.dmg"
MSI = PREFIX + "Windows-x64.msi"
PLATFORMS = {"darwin-aarch64": MAC, "darwin-x86_64": MAC, "windows-x86_64": MSI}


def require(condition, message):
    if not condition:
        raise SystemExit(message)


def run(*args, **kw):
    return subprocess.check_output(args, **kw)


def read_with_retry(*args):
    for attempt, delay in enumerate((5, 15, None), start=1):
        try:
            return run(*args, stderr=subprocess.PIPE)
        except subprocess.CalledProcessError as exc:
            error = (exc.stderr or b"").decode(errors="replace").strip() or str(exc)
            if delay is None:
                print(error, file=sys.stderr, flush=True)
                raise
            print(f"{args[0]} retry {attempt}/2 in {delay}s: {' '.join(error.splitlines())}",
                  file=sys.stderr, flush=True)
            time.sleep(delay)


def api(path):
    return json.loads(read_with_retry("gh", "api", f"repos/{REPO}/{path}"))


def digest(data):
    return hashlib.sha256(data).hexdigest()


def version(tag):
    require(re.fullmatch(r"v\d+\.\d+\.\d+", tag, re.ASCII), "Expected vX.Y.Z")
    return tuple(map(int, tag[1:].split(".")))


def files(release):
    tag = release["tag_name"]
    items = release["assets"]
    names = {a["name"]: a for a in items}
    require(len(names) == len(items), "Duplicate asset")
    for n, a in names.items():
        url = f"https://github.com/{REPO}/releases/download/{tag}/{n}"
        require(a["state"] == "uploaded" and a["browser_download_url"] == url
                and 0 < a["size"] <= 512 * 1024**2
                and re.fullmatch("sha256:[a-f0-9]{64}", a["digest"] or ""), "Invalid asset metadata")
    return {n: {k: a[k] for k in ("id", "size", "digest", "browser_download_url")} for n, a in names.items()}


def snapshot():
    current = version(TAG)
    ref = "refs/tags/" + TAG
    require(subprocess.run(["git", "show-ref", "--verify", "--quiet", ref]).returncode == 0,
            "Release tag not found")
    sha = run("git", "rev-parse", ref + "^{commit}").decode().strip()
    if os.environ["GITHUB_EVENT_NAME"] == "workflow_run":
        require(os.environ["RELEASE_SHA"] == sha, "Release run does not match tag")
    subprocess.run(["git", "merge-base", "--is-ancestor", sha, "refs/remotes/origin/main"], check=True)
    target = api("releases/tags/" + TAG)
    latest = api("releases/latest")
    require(target["tag_name"] == TAG and not target["draft"], "Wrong or draft release")
    # Read-only audits compare each stable release with its own predecessor.
    if target["prerelease"]:
        require(version(latest["tag_name"]) < current, "Refusing an outdated release")
        prev = latest
    else:
        require(READ_ONLY and current <= version(latest["tag_name"]), "Promotion requires a prerelease")
        prev = max((r for r in api("releases?per_page=100")
                    if not r["draft"] and not r["prerelease"] and version(r["tag_name"]) < current),
                   key=lambda r: version(r["tag_name"]))
    assets = files(target)
    require(set(assets) == {MAC, DMG, MSI, MAC + ".sig", MSI + ".sig", "latest.json", "SHA256SUMS"},
            "Expected exactly seven assets")
    previous_msi = f"Mituan-Switch-{prev['tag_name']}-Windows-x64.msi"
    info = dict(tag=TAG, sha=sha, id=target["id"], prerelease=target["prerelease"],
                assets=assets, latest=latest["id"], previous=prev["tag_name"],
                previous_msi=files(prev)[previous_msi], body=target["body"])
    fingerprint = digest(json.dumps(info, sort_keys=True).encode())
    print(f"Checked {TAG} at {sha} on main, 7 assets, baseline {prev['tag_name']}", flush=True)
    return info, fingerprint


def download(asset, path):
    read_with_retry("curl", "-qfsSL", "--proto", "=https", "--proto-redir", "=https",
                    "--max-time", "180", "--max-filesize", str(asset["size"]),
                    "-o", path, asset["browser_download_url"])
    require(path.stat().st_size == asset["size"] and
            "sha256:" + digest(path.read_bytes()) == asset["digest"], f"{path.name} digest mismatch")


def verify_manifest(directory, info):
    read = lambda path: json.loads(run("git", "show", info["sha"] + ":" + path))
    config = read("src-tauri/tauri.conf.json")
    notes = read(f"src/mituan/whats-new/{TAG[1:]}.json")
    manifest = json.loads((directory / "latest.json").read_bytes())
    require(notes["version"] == config["version"] == manifest["version"] == TAG[1:], "Version mismatch")
    kinds = {"new": "新增", "fix": "修复", "improve": "改进"}
    lines = [f"- {kinds[item['type']]} · {item['text']}" for item in notes["items"]]
    require(lines and manifest["notes"] == "\n".join(lines), "Announcement mismatch")
    require([line for line in info["body"].splitlines() if line.startswith("- ")] == lines,
            "Release page differs from announcements")
    require(set(manifest["platforms"]) == set(PLATFORMS), "Missing or unexpected platform")
    for key, name in PLATFORMS.items():
        record = manifest["platforms"][key]
        require(record["url"] == info["assets"][name]["browser_download_url"]
                and record["signature"] == (directory / (name + ".sig")).read_text().strip(),
                f"{key} URL or signature mismatch")
    pub = directory / "updater.pub"
    pub.write_bytes(base64.b64decode(config["plugins"]["updater"]["pubkey"], validate=True))
    for name in (MAC, MSI):
        sig = directory / (name + ".minisig")
        sig.write_bytes(base64.b64decode((directory / (name + ".sig")).read_bytes().strip(), validate=True))
        run("minisign", "-V", "-p", pub, "-m", directory / name, "-x", sig)
    print(f"Manifest verified: three platforms, {len(lines)} notes, two valid signatures", flush=True)


def table(msi, name):
    rows = list(csv.reader(io.StringIO(run("msiinfo", "export", msi, name).decode()),
                           delimiter="\t", quoting=csv.QUOTE_NONE))
    return [dict(zip(rows[0], row)) for row in rows[3:] if row]


def properties(msi):
    return {r["Property"]: r["Value"] for r in table(msi, "Property")}


def verify_runtime_imports(pe):
    import pefile
    imports = getattr(pe, "DIRECTORY_ENTRY_IMPORT", [])
    delayed = getattr(pe, "DIRECTORY_ENTRY_DELAY_IMPORT", [])
    index = pefile.DIRECTORY_ENTRY["IMAGE_DIRECTORY_ENTRY_DELAY_IMPORT"]
    require(imports, "Cannot read Windows executable imports")
    require(not pe.OPTIONAL_HEADER.DATA_DIRECTORY[index].VirtualAddress or delayed,
            "Cannot read Windows executable delay imports")
    names = {re.split(r"[\\/]", entry.dll.decode("ascii"))[-1] for entry in imports + delayed}
    blocked = sorted(n for n in names if re.fullmatch(r"(?:VCRUNTIME|MSVCP)140.*\.dll", n, re.I))
    require(not blocked, "External VC runtime DLLs: " + ", ".join(blocked))
    print(f"Verified {len(names)} imported DLL names including delay imports: no external VC 140 runtime")


def verify_windows(directory, info):
    import pefile
    msi, prev = directory / MSI, directory / "previous.msi"
    download(info["previous_msi"], prev)
    current, previous = properties(msi), properties(prev)
    require(current["ProductName"] == "Mituan Switch" and current["ProductVersion"] in (TAG[1:], TAG[1:] + ".0")
            and previous["ProductVersion"] in (info["previous"][1:], info["previous"][1:] + ".0"),
            "Invalid MSI product/version")
    require(not {"ALLUSERS", "MSIINSTALLPERUSER"}.intersection(current), "Unexpected install context")
    require(current["UpgradeCode"] == previous["UpgradeCode"] and current["ProductCode"] != previous["ProductCode"]
            and any(r["UpgradeCode"] == current["UpgradeCode"] for r in table(msi, "Upgrade")),
            "Invalid upgrade relationship")
    dirs = {r["Directory"]: r["Directory_Parent"] for r in table(msi, "Directory")}
    require(dirs[dirs["INSTALLDIR"]] == "LocalAppDataFolder", "Expected a per-user installer")
    registry = table(msi, "Registry")
    require(registry and all(r["Root"] == "1" for r in registry), "Expected HKCU")
    row, = [r for r in table(msi, "File") if r["FileName"].split("|")[-1] == "mituan-switch.exe"]
    cab, = [r["Cabinet"] for r in table(msi, "Media")]
    require(cab.startswith("#") and re.fullmatch(r"\w+", row["File"]), "Unexpected MSI cabinet")
    archive = directory / "installer.cab"
    archive.write_bytes(run("msiinfo", "extract", msi, cab[1:]))
    binary = run("cabextract", "-q", "-p", "-F", row["File"], archive)
    require(len(binary) == int(row["FileSize"]), "Incomplete executable")
    pe = pefile.PE(data=binary)
    tables = [t for group in pe.FileInfo for block in group for t in getattr(block, "StringTable", [])]
    require(pe.FILE_HEADER.Machine == 0x8664 and tables, "Not a versioned x64 executable")
    verify_runtime_imports(pe)
    for t in tables:
        for k in (b"FileVersion", b"ProductVersion"):
            require(t.entries[k].decode() == TAG[1:], f"Wrong PE {k!r}")
    print("Verified per-user MSI, UpgradeCode, x64 FileVersion and ProductVersion")


def verify_assets(directory):
    info = json.loads(RELEASE.read_text())
    for name, asset in info["assets"].items():
        download(asset, directory / name)
    rows = (directory / "SHA256SUMS").read_text().splitlines()
    expected = {a["digest"][7:] + "  " + n for n, a in info["assets"].items() if n != "SHA256SUMS"}
    require(len(rows) == 6 and set(rows) == expected, "Incomplete or invalid SHA256SUMS")
    run("sha256sum", "--check", "--strict", "SHA256SUMS", cwd=directory)
    print("Verified 7 GitHub digests and all 6 SHA256SUMS entries", flush=True)
    verify_manifest(directory, info)
    verify_windows(directory, info)


def notarized(path, dmg=False):
    # Do not print the named certificate holder.
    run("codesign", "--verify", "--strict", *([] if dmg else ["--deep"]), path, stderr=subprocess.STDOUT)
    detail = run("codesign", "-dv", "--verbose=4", path, stderr=subprocess.STDOUT)
    require(b"Authority=Developer ID Application:" in detail, "Wrong Apple signing identity")
    run("xcrun", "stapler", "validate", path)
    args = ["-t", "open", "--context", "context:primary-signature"] if dmg else ["-t", "execute"]
    result = run("spctl", "--assess", *args, "-vv", path, stderr=subprocess.STDOUT)
    require(b"source=Notarized Developer ID" in result, "Missing notarization")
    print(f"{path.name}: Developer ID verified, notarized and stapled", flush=True)


def verify_mac(directory, info):
    dmg, mount = directory / DMG, directory / "mount"
    for name in (DMG, MAC):
        download(info["assets"][name], directory / name)
    run("hdiutil", "verify", dmg)
    notarized(dmg, True)
    mount.mkdir()
    run("hdiutil", "attach", "-readonly", "-nobrowse", "-noautoopen", "-mountpoint", mount, dmg)
    try:
        app = mount / "Mituan Switch.app"
        binary = "Contents/MacOS/mituan-switch"
        plist = "Contents/Info.plist"
        meta = plistlib.loads((app / plist).read_bytes())
        require(meta["CFBundleIdentifier"] == "cc.ai6xer.mituanswitch"
                and meta["CFBundleShortVersionString"] == meta["CFBundleVersion"] == TAG[1:]
                and meta["CFBundleExecutable"] == "mituan-switch", "Wrong app identity/version")
        require(set(run("lipo", "-archs", app / binary).split()) == {b"arm64", b"x86_64"},
                "Expected universal binary")
        notarized(app)
        with tarfile.open(directory / MAC, "r:gz") as updater:
            for name in (binary, plist):
                item, = [m for m in updater if m.name == app.name + "/" + name]
                require(item.isfile() and updater.extractfile(item).read() == (app / name).read_bytes(),
                        "Updater differs from disk image")
        print("Verified arm64 + x86_64, application identity and updater contents")
    finally:
        run("hdiutil", "detach", mount)


def main(task):
    if task == "inspect":
        info, fingerprint = snapshot()
        RELEASE.write_text(json.dumps(info))
        with open(os.environ["GITHUB_OUTPUT"], "a") as out:
            print("snapshot=" + fingerprint, file=out)
    elif task == "verify":
        with tempfile.TemporaryDirectory() as tmp:
            verify_assets(Path(tmp))
    else:
        info, fingerprint = snapshot()
        require(fingerprint == os.environ["SNAPSHOT"], "Release changed during verification")
        if task == "macos":
            with tempfile.TemporaryDirectory() as tmp:
                verify_mac(Path(tmp), info)
        elif task == "promote":
            require(not READ_ONLY and info["prerelease"], "Not eligible for promotion")
            payload = json.dumps({"prerelease": False, "make_latest": "true"}).encode()
            run("gh", "api", "--method", "PATCH", f"repos/{REPO}/releases/{info['id']}",
                "--input", "-", input=payload)
            print(f"Promoted {TAG} to latest")
        else:
            raise SystemExit("Unknown check")


if __name__ == "__main__":
    main(sys.argv[1])
