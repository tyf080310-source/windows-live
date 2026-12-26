"""Build both ZIP forms using explicit allowlists. Requires Python 3.10+."""
import hashlib
import json
from pathlib import Path
import re
import subprocess
import xml.etree.ElementTree as ET
from zipfile import ZipFile, ZIP_DEFLATED, ZipInfo

base = Path(__file__).resolve().parent
plugin = base / "plugins/windows-live"
dest = base / "dist"
dest.mkdir(exist_ok=True)


def read(path):
    return json.loads(path.read_text(encoding="utf-8"))


def require(value, reason):
    if not value:
        raise ValueError(reason)


manifest = read(plugin / "plugin.json")
mcp = read(plugin / "mcp.json")
market = read(base / ".agents/plugins/marketplace.json")
version = manifest["version"]
require(manifest["$schema"] == "https://agent-plugins.org/schemas/1.0.0/plugin.schema.json", "plugin schema")
require(mcp["$schema"] == "https://agent-plugins.org/schemas/1.0.0/mcp.schema.json", "MCP schema")
require(manifest["name"] == plugin.name == "windows-live", "name")
require(re.fullmatch(r"\d+\.\d+\.\d+", version) and version == read(base / "package.json")["version"], "version")
require(market["name"] == "local-windows-tools" and len(market["plugins"]) == 1, "marketplace")
entry = market["plugins"][0]
require(entry["name"] == plugin.name and (base / entry["source"]["path"]).resolve() == plugin, "source")
require(mcp["mcpServers"] == {plugin.name: dict(type="stdio", command="node",
    args=["${PLUGIN_ROOT}/server/main.mjs"], cwd="${PLUGIN_ROOT}")}, "nonportable MCP command")
ui = manifest["extensions"]["com.openai"]["interface"]
require(0 < len(ui["shortDescription"]) <= 30 and ui["category"] == "Developer Tools", "interface")
for field in ["logo", "composerIcon"]:
    logo = plugin / ui[field]
    tree = ET.parse(logo).getroot()
    require(48 <= int(tree.attrib["width"]) == int(tree.attrib["height"]), "icon")
    require(logo.stat().st_size <= 5 * 1024 * 1024 and plugin in logo.resolve().parents, "icon path")
    require(all(x.tag.split("}")[-1] in {"svg", "path", "rect", "circle"} for x in tree.iter()), "icon tags")
# Strictly parse the flat two-key YAML subset. No aliases, collections or tags.
skill = (plugin / "skills/windows-live/SKILL.md").read_text(encoding="utf-8")
head, front, body = skill.split("---\n", 2)
fields = {}
for line in front.splitlines():
    key, text = line.split(": ", 1)
    require(key in {"name", "description"} and key not in fields, "skill keys")
    require(re.fullmatch(r"[A-Za-z][A-Za-z0-9 .,-]+", text), "skill scalar")
    fields[key] = text
require(not head and fields["name"] == plugin.name and fields["description"] and body.strip(), "skill")

components = ["plugin.json", "mcp.json", "assets/icon.svg", "skills/windows-live/SKILL.md",
              "native/WindowsLive.exe", "native/A/WindowsLive.Demo.exe", "native/B/WindowsLive.Demo.exe"]
components += [f"server/{f}.mjs" for f in ["main", "tools", "bridge", "sample", "policy"]]
actual = sorted(p.relative_to(plugin).as_posix() for p in plugin.rglob("*") if p.is_file())
require(sorted(components) == actual, "unexpected plugin contents")
suite = ["README.md", ".gitignore", ".agents/plugins/marketplace.json", "package.json", "package-lock.json",
         "setup.mjs", "build.mjs", "pack.py", "docs/工具手册.md", "docs/测试报告.md"]
suite += [f"{x}.cmd" for x in ["Build", "Install-and-Test", "Self-Test", "Stop", "Resume", "Uninstall",
                               "Open-Test-Windows", "Test-Background", "Check-Zilu"]]
suite += [f"src/{x}.cs" for x in ["Native", "Inventory", "Guard", "Tree", "Worker", "Fixture", "Import", "Input"]]
suite += [f"test/{x}.mjs" for x in ["check.test", "client", "sdk", "live", "foreground", "open-demo", "transport", "zilu-readonly", "host", "expiry"]]
suite += ["test/WindowsLive.Input.exe"]
suite += ["plugins/windows-live/" + f for f in components]

# Validate every literal example in the manual with the running schema.
smoke = r"""
import {readFileSync} from 'node:fs';
import assert from 'node:assert/strict';
import {validate,VERSION,tools} from './plugins/windows-live/server/policy.mjs';
const manifest=JSON.parse(readFileSync('plugins/windows-live/plugin.json','utf8'));
assert.equal(manifest.version,VERSION);
const seen=new Set();
for(const line of readFileSync('docs/工具手册.md','utf8').split('\n')){
  if(!line.startsWith('{'))continue;
  const x=JSON.parse(line);validate(x.name,x.arguments);seen.add(x.name);
}
assert.deepEqual([...seen].sort(),tools.map(x=>x.name).sort());
"""
subprocess.run(["node", "--input-type=module", "-e", smoke], cwd=base, check=True)
for rel in suite:
    if rel.endswith(".mjs"):
        subprocess.run(["node", "--check", str(base / rel)], cwd=base, check=True)


def make_zip(filename, folder, names, prefix=""):
    archive = dest / filename
    records = {}
    for name in sorted(names):
        path = folder / name
        require(folder in path.resolve().parents and path.is_file() and not path.is_symlink(), "unsafe path " + name)
        require(not any(p.is_symlink() for p in path.parents if folder in p.parents), "symlink")
        raw = path.read_bytes()
        if name.endswith(".exe"):
            require(raw[:2] == b"MZ" and len(raw) > 4096, "invalid compiled file")
        else:
            raw.decode("utf-8")
        if name.endswith(".json"):
            json.loads(raw)
        records[prefix + name] = raw
    require(len(records) == len(names), "duplicate member")
    with ZipFile(archive, "w") as z:
        for name, raw in records.items():
            info = ZipInfo(name, date_time=(2026, 12, 27, 0, 0, 0))
            info.create_system = 0
            info.external_attr = 0x20
            z.writestr(info, raw, compress_type=ZIP_DEFLATED, compresslevel=9)
    with ZipFile(archive) as z:
        require(z.testzip() is None and z.namelist() == list(records), "zip integrity")
        for name, raw in records.items():
            require(z.read(name) == raw and not name.startswith("/") and ".." not in name.split("/"), name)
    digest = hashlib.sha256(archive.read_bytes()).hexdigest()
    print(filename, len(records), archive.stat().st_size, digest)
    return f"{digest}  {filename}"


hashes = [make_zip(f"windows-live-{version}.zip", plugin, components),
          make_zip(f"Windows-Live-{version}-Windows-x64.zip", base, suite, f"Windows-Live-{version}/")]
(dest / "SHA256SUMS.txt").write_text("\n".join(hashes) + "\n", encoding="utf-8")
