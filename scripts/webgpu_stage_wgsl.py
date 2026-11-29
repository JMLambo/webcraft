#!/usr/bin/env python3
# minecraft-web by chiikabu (https://github.com/chiikabu)
"""Add the vanilla WGSL shader bundle to an already staged site folder, without restaging it.

    python scripts/webgpu_stage_wgsl.py --site <staged folder> --naga <naga or minecraft-web-wgsl binary> [--out <copy>]

stage_site.py writes the WebGPU shaders only when it finds naga. This does the same step for a site
that was staged without it: it reads the shaders and post effects out of assets.bin.gz, translates
them with webgpu_generate_wgsl.generate (the same call stage_site makes, so the modules are the ones a
normal staging produces), appends the modules to the asset bundle and updates assets_index.json.gz and
the checksums in shard_meta.json. With --out the site is copied there first and the original is left alone.
"""
import argparse
import gzip
import hashlib
import json
import shutil
import sys
import tempfile
from pathlib import Path

HERE = Path(__file__).resolve().parent
sys.path.insert(0, str(HERE))
from webgpu_generate_wgsl import generate  # noqa: E402

WGSL = "assets/minecraft/shaders/wgsl/"


def sha256(data):
    return hashlib.sha256(data).hexdigest()


def compact(value):
    return json.dumps(value, separators=(",", ":")).encode()


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--site", type=Path, required=True)
    parser.add_argument("--naga", type=Path, required=True)
    parser.add_argument("--out", type=Path)
    args = parser.parse_args()

    site = args.site
    if args.out:
        if args.out.exists():
            raise SystemExit("%s exists" % args.out)
        shutil.copytree(site, args.out)
        site = args.out
    index = json.loads(gzip.decompress((site / "assets_index.json.gz").read_bytes()))
    assets = gzip.decompress((site / "assets.bin.gz").read_bytes())
    pipelines = site / "pipelines.json"
    if not pipelines.exists():
        raise SystemExit("%s has no pipelines.json (staged without the pipeline list)" % site)
    if any(name.startswith(WGSL) for name in index):
        raise SystemExit("the bundle already holds WGSL modules")

    with tempfile.TemporaryDirectory(prefix="webgpu-stage-") as tmp:
        work = Path(tmp)
        for name, (offset, length) in index.items():
            if name.startswith(("assets/minecraft/shaders/", "assets/minecraft/post_effect/")):
                path = work / name
                path.parent.mkdir(parents=True, exist_ok=True)
                path.write_bytes(assets[offset:offset + length])
        shaders = work / "assets" / "minecraft" / "shaders"
        out = shaders / "wgsl"
        renderpearl = any(p.get("backend") == "renderpearl" for p in json.loads(pipelines.read_text()))
        generate(shaders, out, args.naga, pipelines, emit_locations=renderpearl)
        parts, offset = [assets], len(assets)
        added = 0
        for path in sorted(out.rglob("*")):
            if path.is_file():
                data = path.read_bytes()
                index[WGSL + path.relative_to(out).as_posix()] = [offset, len(data)]
                parts.append(data)
                offset += len(data)
                added += 1
    assets = b"".join(parts)
    index_json = compact(index)
    (site / "assets.bin.gz").write_bytes(gzip.compress(assets, 6))
    (site / "assets_index.json.gz").write_bytes(gzip.compress(index_json, 6))
    meta_path = site / "shard_meta.json"
    meta = json.loads(meta_path.read_text())
    meta["indexSha256"] = sha256(index_json)
    meta["assetsSha256"] = sha256(assets)
    meta_path.write_bytes(compact(meta) + b"\n")
    print("added %d WGSL files to %s (assets %d bytes)" % (added, site, len(assets)))


if __name__ == "__main__":
    main()
