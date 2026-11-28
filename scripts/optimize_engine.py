# minecraft-web by chiikabu (https://github.com/chiikabu)
"""Optimize the linked engine with Binaryen's wasm-opt, if it is installed.

    python scripts/optimize_engine.py IN.wasm OUT.wasm [--wasm-opt PATH]

IN is the engine after split_huge_wasm.py; OUT may be the same file. wasm-opt is looked up as
--wasm-opt, then $BINARYEN/bin, then PATH, then emsdk's upstream/bin. Without it, or when its output
fails a check, OUT is IN unchanged and the build goes on.

The passes are -O3's, less its dead-argument elimination, with inlining limited to functions of
50 KB: -O3 inlines small methods (getters, constructors), which lets it remove short-lived
allocations, but unbounded it grows a few huge initializers to 400 KB each and spends over ten
minutes re-optimizing them. These passes keep the module's interface and its traps (open world), so
the runtime script and the page need no change.

OUT is checked as a browser would load it: no function over Chrome's size limit, and V8 must compile
it (`node`, with the js-string builtins the page uses).

The link's debug table (.teadbg) describes IN, not OUT. OUT.funcmap (wasm-opt --symbolmap) has one
line "<function index in OUT>:<name>" per function: a function of IN that survived is named by its
index among IN's defined functions, an import by fimport$<n>, a function wasm-opt made by anything
else. With it, profile frames of OUT can be named through IN's table.
"""
import argparse
import os
import shutil
import subprocess
import sys
import time

sys.path.insert(0, os.path.join(os.path.dirname(os.path.abspath(__file__)), "..", "port263"))
from split_huge_wasm import sections_of, oversized  # noqa: E402

FEATURES = ["--enable-gc", "--enable-reference-types", "--enable-exception-handling",
            "--enable-bulk-memory", "--enable-bulk-memory-opt", "--enable-nontrapping-float-to-int",
            "--enable-sign-ext", "--enable-mutable-globals", "--enable-multivalue", "--enable-simd"]
PASSES = ["-O3", "--skip-pass=dae-optimizing", "-imcbs", "50000"]
CHROME_FUNCTION_LIMIT = 7_000_000
V8_CHECK = ("const fs = require('fs'); WebAssembly.compile(fs.readFileSync(process.argv[1]), { builtins: ['js-string'] })"
            ".then(() => process.exit(0), (e) => { console.error(String(e).slice(0, 400)); process.exit(1); });")

def find_wasm_opt(explicit):
    exe = "wasm-opt" + (".exe" if os.name == "nt" else "")
    candidates = [explicit] if explicit else []
    if os.environ.get("BINARYEN"):
        candidates.append(os.path.join(os.environ["BINARYEN"], "bin", exe))
    candidates.append(shutil.which("wasm-opt"))
    for root in (os.environ.get("EMSDK"), os.path.join(os.path.expanduser("~"), "emsdk")):
        if root:
            candidates.append(os.path.join(root, "upstream", "bin", exe))
    return next((c for c in candidates if c and os.path.isfile(c)), None)

def main():
    parser = argparse.ArgumentParser(description=__doc__, formatter_class=argparse.RawDescriptionHelpFormatter)
    parser.add_argument("input")
    parser.add_argument("output")
    parser.add_argument("--wasm-opt")
    args = parser.parse_args()
    optimized, funcmap = args.output + ".opt.part", args.output + ".funcmap.part"

    def unchanged(reason):
        for path in (optimized, funcmap):
            if os.path.exists(path):
                os.remove(path)
        print(reason + ": engine left unoptimized", flush=True)
        if os.path.abspath(args.input) != os.path.abspath(args.output):
            shutil.copyfile(args.input, args.output)

    wasm_opt = find_wasm_opt(args.wasm_opt)
    if not wasm_opt:
        return unchanged("wasm-opt not found (install Binaryen or pass --wasm-opt)")
    began = time.time()
    print("+ wasm-opt %s (%s)" % (" ".join(PASSES), wasm_opt), flush=True)
    code = subprocess.run([wasm_opt, args.input, *FEATURES, *PASSES, "--symbolmap=" + funcmap, "-o", optimized]).returncode
    if code != 0:
        return unchanged("wasm-opt failed (exit %d)" % code)
    with open(optimized, "rb") as f:
        result = f.read()
    secs = {}
    for sid, start, slen in sections_of(result):
        secs.setdefault(sid, (start, slen))
    if oversized(result, secs, CHROME_FUNCTION_LIMIT):
        return unchanged("wasm-opt produced a function over Chrome's size limit")
    node = shutil.which("node")
    if node:
        check = subprocess.run([node, "-e", V8_CHECK, optimized], capture_output=True, text=True)
        if check.returncode != 0:
            return unchanged("V8 does not compile the optimized engine (%s)" % check.stderr.strip())
    else:
        print("node not found: the optimized engine is not compile-checked", flush=True)
    before = os.path.getsize(args.input)
    os.replace(optimized, args.output)
    os.replace(funcmap, args.output + ".funcmap")
    print("optimized engine: %.1f MB -> %.1f MB in %.0f s" % (before / 1e6, len(result) / 1e6, time.time() - began))

if __name__ == "__main__":
    main()
