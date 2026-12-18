"""Regenerate the offline Kimi card fields. No network or vendor code execution.

python3 generate_kimi_catalog.py pi-ai-1.10.0.tgz kimi-code/dist/main.mjs
Inputs: @earendil-works/pi-ai 1.10.0 and @moonshot-ai/kimi-code 2.10.1 (npm).
Keep in sync with src/config/kimiProviderPresets.ts :: toKimiModel.
"""
import base64
import hashlib
import json
from pathlib import Path
import sys
import tarfile

PI_SHA512 = "hLqgzg3X5kNHgNAHo38LX/er0U3nDpsoO/bWRpGu79LcHzXv95oN1kuGx3xJBBIOu4TdEWhbZ0os2Bz7DEon8g=="
KIMI_SHA256 = "da09d35f0136d592501b1a20e028aca59961bd3daed4ea48c18412eda5686f76"


def fields(model, messages):
    caps = ["tool_use"]
    row = {"max_context_size": model["contextWindow"], "capabilities": caps}
    if "image" in model["input"]:
        caps.append("image_in")
    if model["reasoning"]:
        caps.append("thinking")
        levels = model.get("thinkingLevelMap", {})
        # A missing off entry does not establish that thinking is mandatory.
        if "off" in levels and levels["off"] is None:
            caps.append("always_thinking")
        elif isinstance(levels.get("off"), str):
            row["off_effort"] = levels["off"]
        efforts = [v for k, v in levels.items() if k != "off" and isinstance(v, str)]
        if efforts:
            row["support_efforts"] = list(dict.fromkeys(efforts))
            row["default_effort"] = levels.get("medium") or levels.get("high") or efforts[0]
    if messages:
        row["max_output_size"] = model["maxTokens"]
        if model.get("compat", {}).get("forceAdaptiveThinking") is True:
            row["adaptive_thinking"] = True
    return row


def generate(pi, kimi):
    if hashlib.sha512(pi.read_bytes()).digest() != base64.b64decode(PI_SHA512):
        raise ValueError("unexpected Pi package")
    if hashlib.sha256(kimi.read_bytes()).hexdigest() != KIMI_SHA256:
        raise ValueError("unexpected Kimi bundle")
    result = {}
    with tarfile.open(pi, "r:gz") as archive:
        for provider, protocol in [("openai", "openai-responses"), ("minimax", "anthropic-messages")]:
            data = archive.extractfile(f"package/dist/providers/data/{provider}.json")
            for m in json.load(data)[protocol].values():
                if m["type"] == "chat":
                    result[f"{protocol}/{m['id']}"] = fields(m, protocol == "anthropic-messages")

    # Retired Pi entries may still be present in the CLI's built-in vendor catalog.
    marker = 'BUILT_IN_MODELS_DEV_JSON = "'
    with kimi.open(encoding="utf-8") as src:
        line = next(s for s in src if s.lstrip().startswith(marker))
    catalog = json.loads(json.loads(line.split(" = ", 1)[1].strip().removesuffix(";")))
    for m in catalog["minimax"]["models"].values():
        if m.get("tool_call"):
            model = dict(reasoning=m["reasoning"], input=m["modalities"]["input"],
                         contextWindow=m["limit"]["context"], maxTokens=m["limit"]["output"])
            result.setdefault("anthropic-messages/" + m["id"], fields(model, True))
    return result


if __name__ == "__main__":
    data = generate(*map(Path, sys.argv[1:]))
    lines = [f"  {json.dumps(k)}: {json.dumps(data[k])}" for k in sorted(data)]
    Path(__file__).with_name("kimi_catalog.json").write_text("{\n" + ",\n".join(lines) + "\n}\n")
