#!/usr/bin/env python3
# minecraft-web by chiikabu (https://github.com/chiikabu)
"""Build the browser client from your own Minecraft 26.3 installation.

    python build.py all --jdk17 PATH --jdk25 PATH [--minecraft-dir DIR]

Steps (run one by name, or `all`):

    sources    decompile the classes this port changes and apply patches/ to them
    jar        compile the patched classes into build/client-26.3-patched.jar
    compiler   build the patched TeaVM compiler into build/teavm
    link       link the game to WebAssembly (about 20 minutes, 12 GB of free RAM), then optimize
               it with Binaryen's wasm-opt if that is installed (3 more minutes; --no-wasm-opt
               skips it, for quicker development builds)
    wgsl-translator
               build tools/wgsl-translator to build/wgsl-translator/minecraft_web_wgsl.wasm
               (optional: runs automatically when staging site if Rust + wasm32 target are installed)
    site       assemble the playable folder in site/

Nothing here downloads Minecraft. The jar, its libraries and its assets are read from the
launcher's folder, so start 26.3 once in the official launcher first.
"""
import argparse
import gzip
import hashlib
import json
import os
import shutil
import subprocess
import sys
import urllib.request
import zipfile

ROOT = os.path.dirname(os.path.abspath(__file__))
BUILD = os.path.join(ROOT, "build")
PATCHES = os.path.join(ROOT, "patches")
sys.path.insert(0, os.path.join(ROOT, "scripts"))
from minecraft_xz import format_experiments_help, parse_experiments

def fail(message):
    sys.exit("build.py: " + message)

def sha(path, kind="sha256"):
    h = hashlib.new(kind)
    with open(path, "rb") as f:
        for block in iter(lambda: f.read(1 << 20), b""):
            h.update(block)
    return h.hexdigest()

def text_sha(text):
    return hashlib.sha256(text.encode("utf-8")).hexdigest()

def read_text(path):
    with open(path, "rb") as f:
        return f.read().decode("utf-8").replace("\r\n", "\n")

def write_text(path, text):
    os.makedirs(os.path.dirname(path), exist_ok=True)
    with open(path, "w", encoding="utf-8", newline="\n") as f:
        f.write(text)

def run(args, **kwargs):
    print("+ " + " ".join(str(a) for a in args[:6]) + (" ..." if len(args) > 6 else ""), flush=True)
    subprocess.run([str(a) for a in args], check=True, **kwargs)

def default_minecraft_dir():
    home = os.path.expanduser("~")
    if os.name == "nt":
        return os.path.join(os.environ.get("APPDATA", home), ".minecraft")
    if sys.platform == "darwin":
        return os.path.join(home, "Library", "Application Support", "minecraft")
    return os.path.join(home, ".minecraft")

def java(home, tool="java"):
    path = os.path.join(home, "bin", tool + (".exe" if os.name == "nt" else ""))
    if not os.path.isfile(path):
        fail("no %s in %s" % (tool, home))
    return path

def find_naga(explicit=None):
    home = os.path.expanduser("~")
    exe = "naga.exe" if os.name == "nt" else "naga"
    cargo_home = os.environ.get("CARGO_HOME")
    candidates = [
        explicit,
        os.environ.get("NAGA"),
        shutil.which("naga"),
        os.path.join(cargo_home, "bin", exe) if cargo_home else None,
        os.path.join(home, "Tools", "cargo", "bin", exe),
        os.path.join(home, ".cargo", "bin", exe),
        os.path.join(home, ".cargo", "bin", "naga"),
    ]
    for cand in candidates:
        if not cand:
            continue
        resolved = shutil.which(cand) or cand
        if os.path.isfile(resolved):
            return os.path.abspath(resolved)
    return None

def find_tool(env_var, name, extra_candidates=()):
    candidates = [os.environ.get(env_var), shutil.which(name)] + list(extra_candidates)
    for cand in candidates:
        if not cand:
            continue
        resolved = shutil.which(cand) or cand
        if os.path.isfile(resolved):
            return os.path.abspath(resolved)
    return None

def _wgsl_translator_stamp(crate_dir):
    h = hashlib.sha256()
    watched = [
        os.path.join(crate_dir, "Cargo.toml"),
        os.path.join(crate_dir, ".cargo", "config.toml"),
    ]
    src_dir = os.path.join(crate_dir, "src")
    if os.path.isdir(src_dir):
        for folder, _, names in os.walk(src_dir):
            for name in sorted(names):
                if name.endswith(".rs"):
                    watched.append(os.path.join(folder, name))
    for path in sorted(watched):
        if not os.path.isfile(path):
            continue
        rel = os.path.relpath(path, crate_dir).replace(os.sep, "/")
        h.update(rel.encode("utf-8"))
        h.update(b"\0")
        with open(path, "rb") as handle:
            h.update(handle.read())
        h.update(b"\0")
    return h.hexdigest()

def build_wgsl_translator(force=False, wasm_opt=True, optional=False):
    crate_dir = os.path.join(ROOT, "tools", "wgsl-translator")
    manifest = os.path.join(crate_dir, "Cargo.toml")
    out_dir = os.path.join(BUILD, "wgsl-translator")
    out_wasm = os.path.join(out_dir, "minecraft_web_wgsl.wasm")
    stamp_path = out_wasm + ".stamp"
    if not os.path.isfile(manifest):
        if optional:
            return out_wasm if os.path.isfile(out_wasm) else None
        fail("wgsl-translator crate not found at " + crate_dir)
    stamp = _wgsl_translator_stamp(crate_dir)
    if (not force and os.path.isfile(out_wasm) and os.path.isfile(stamp_path)
            and read_text(stamp_path).strip() == stamp):
        print("wgsl-translator up to date (%s)" % os.path.relpath(out_wasm, ROOT))
        return out_wasm
    home = os.path.expanduser("~")
    cargo_exe = "cargo.exe" if os.name == "nt" else "cargo"
    cargo_home_env = os.environ.get("CARGO_HOME")
    cargo = find_tool("CARGO", "cargo", [
        os.path.join(cargo_home_env, "bin", cargo_exe) if cargo_home_env else None,
        os.path.join(home, ".cargo", "bin", cargo_exe),
        os.path.join(home, "Tools", "cargo", "bin", cargo_exe),
    ])
    if not cargo:
        if optional:
            if os.path.isfile(out_wasm):
                print("wgsl-translator: cargo not found, reusing prebuilt %s" % os.path.relpath(out_wasm, ROOT))
                return out_wasm
            print("wgsl-translator: cargo not found, skipping WebGPU shader pack translator build")
            return None
        fail("cargo not found (install Rust with target wasm32-unknown-unknown)")
    env = dict(os.environ)
    env["CARGO_TARGET_DIR"] = os.path.join(out_dir, "target")
    rustup_default = os.path.join(home, ".rustup")
    if not env.get("RUSTUP_HOME") and os.path.isdir(rustup_default):
        env["RUSTUP_HOME"] = rustup_default
    cmd = [cargo, "build", "--manifest-path", manifest, "--target", "wasm32-unknown-unknown", "--release", "--lib"]
    tools_cargo = os.path.join(home, "Tools", "cargo")
    default_cache = os.path.join(home, ".cargo", "registry", "cache")
    tools_cache = os.path.join(tools_cargo, "registry", "cache")
    if (not env.get("CARGO_HOME") and os.path.isdir(tools_cache)
            and not any(os.path.isfile(os.path.join(r, "naga-30.0.1.crate"))
                        for r, _, _ in os.walk(default_cache) if os.path.isdir(default_cache))
            and any(os.path.isfile(os.path.join(r, "naga-30.0.1.crate"))
                    for r, _, _ in os.walk(tools_cache))):
        env["CARGO_HOME"] = tools_cargo
        cmd.append("--offline")
    try:
        run(cmd, env=env, cwd=crate_dir)
    except subprocess.CalledProcessError:
        if optional:
            if os.path.isfile(out_wasm):
                print("wgsl-translator: cargo build failed, reusing prebuilt %s" % os.path.relpath(out_wasm, ROOT))
                return out_wasm
            print("wgsl-translator: cargo build failed (ensure 'rustup target add wasm32-unknown-unknown'); skipping")
            return None
        raise
    built = os.path.join(out_dir, "target", "wasm32-unknown-unknown", "release", "minecraft_web_wgsl.wasm")
    if not os.path.isfile(built):
        fail("expected built wasm at " + built)
    os.makedirs(out_dir, exist_ok=True)
    part = out_wasm + ".part"
    shutil.copyfile(built, part)
    if wasm_opt:
        wopt_exe = "wasm-opt.exe" if os.name == "nt" else "wasm-opt"
        wopt = find_tool("WASM_OPT", "wasm-opt", [
            os.path.join(home, "emsdk", "upstream", "bin", wopt_exe),
        ])
        if wopt:
            opt_part = out_wasm + ".opt.part"
            try:
                run([
                    wopt, "-Oz",
                    "--enable-bulk-memory",
                    "--enable-bulk-memory-opt",
                    "--enable-nontrapping-float-to-int",
                    "--enable-sign-ext",
                    "--enable-mutable-globals",
                    "--enable-multivalue",
                    "--enable-reference-types",
                    "--strip-debug",
                    "--strip-producers",
                    "--strip-target-features",
                    part, "-o", opt_part,
                ])
                os.replace(opt_part, part)
            except subprocess.CalledProcessError:
                if os.path.exists(opt_part):
                    os.unlink(opt_part)
    os.replace(part, out_wasm)
    write_text(stamp_path, stamp + "\n")
    print("wrote %s (%.2f MB)" % (os.path.relpath(out_wasm, ROOT), os.path.getsize(out_wasm) / 1e6))
    return out_wasm

def step_wgsl_translator(inputs):
    build_wgsl_translator(force=getattr(inputs, "force", False), wasm_opt=getattr(inputs, "wasm_opt", True), optional=False)

def _site_baked_sha256(site_dir):
    meta_path = os.path.join(site_dir, "shard_meta.json")
    if os.path.isfile(meta_path):
        try:
            meta = json.loads(read_text(meta_path))
            if meta.get("bakedSha256"):
                return meta["bakedSha256"]
        except (OSError, json.JSONDecodeError):
            pass
    idx_path = os.path.join(site_dir, "assets_index.json.gz")
    bin_path = os.path.join(site_dir, "assets.bin.gz")
    if os.path.isfile(idx_path) and os.path.isfile(bin_path):
        try:
            with open(idx_path, "rb") as f:
                idx = json.loads(gzip.decompress(f.read()).decode("utf-8"))
            off = None
            length = None
            cur = 0
            for name, val in idx.items():
                if isinstance(val, list) and len(val) == 2:
                    o0, l0 = int(val[0]), int(val[1])
                else:
                    o0, l0 = cur, int(val)
                    cur += l0
                if name == "assets/minecraft/shaders/baked263.bin":
                    off, length = o0, l0
                    break
            if off is not None and length is not None:
                with open(bin_path, "rb") as f:
                    raw = gzip.decompress(f.read())
                return hashlib.sha256(raw[off:off + length]).hexdigest()
        except (OSError, EOFError, json.JSONDecodeError, ValueError, TypeError):
            pass
    return None

class Inputs:

    def __init__(self, args):
        with open(os.path.join(PATCHES, "manifest.json"), encoding="utf-8") as f:
            self.manifest = json.load(f)
        mc = self.manifest["minecraft"]
        self.minecraft_dir = os.path.abspath(args.minecraft_dir or default_minecraft_dir())
        self.jar = os.path.abspath(args.jar or os.path.join(
            self.minecraft_dir, "versions", mc["version"], mc["version"] + ".jar"))
        self.jdk17, self.jdk25 = args.jdk17, args.jdk25
        self.patched_jar = os.path.join(BUILD, "client-%s-patched.jar" % mc["version"])
        self.maven = os.path.join(BUILD, "teavm", "maven")

    def check_jar(self):
        mc = self.manifest["minecraft"]
        if not os.path.isfile(self.jar):
            fail("no client jar at %s (install %s with the official launcher, or pass --jar)"
                 % (self.jar, mc["version"]))
        if os.path.getsize(self.jar) != mc["size"] or sha(self.jar, "sha1") != mc["sha1"]:
            fail("%s is not the official %s client jar (sha1 %s)" % (self.jar, mc["version"], mc["sha1"]))

    def libraries(self):
        base = os.path.join(self.minecraft_dir, "libraries")
        paths = [os.path.join(base, *rel.split("/")) for rel in self.manifest["libraries"]]
        missing = [p for p in paths if not os.path.isfile(p)]
        if missing:
            fail("%d game libraries are missing under %s (first: %s). Start %s once in the launcher."
                 % (len(missing), base, missing[0], self.manifest["minecraft"]["version"]))
        return paths

    def need(self, name):
        home = getattr(self, name)
        if not home:
            fail("pass --%s (or set %s_HOME)" % (name, name.upper()))
        return home

def download(spec, folder):
    path = os.path.join(folder, spec["url"].rsplit("/", 1)[-1])
    if not (os.path.isfile(path) and sha(path) == spec["sha256"]):
        os.makedirs(folder, exist_ok=True)
        print("downloading " + spec["url"], flush=True)
        urllib.request.urlretrieve(spec["url"], path + ".part")
        if sha(path + ".part") != spec["sha256"]:
            fail("checksum mismatch for " + spec["url"])
        os.replace(path + ".part", path)
    return path

def decompile(inputs, out):
    manifest = inputs.manifest
    isolated = sorted(family for family, entry in manifest["classes"].items() if entry.get("isolated"))
    families = set(manifest["classes"]) - set(isolated)
    vineflower = download(manifest["decompiler"], os.path.join(BUILD, "tools"))
    subset = os.path.join(BUILD, "subset.jar")
    os.makedirs(BUILD, exist_ok=True)
    with zipfile.ZipFile(inputs.jar) as source, zipfile.ZipFile(subset, "w", zipfile.ZIP_STORED) as target:
        for name in sorted(source.namelist()):
            if name.endswith(".class") and name[:-6].split("$")[0] in families:
                target.writestr(zipfile.ZipInfo(name, (1980, 1, 1, 0, 0, 0)), source.read(name))
    shutil.rmtree(out, ignore_errors=True)
    os.makedirs(out)
    context = ["-e=" + inputs.jar] + ["-e=" + lib for lib in inputs.libraries()]
    with open(os.path.join(BUILD, "decompile.log"), "w") as log:
        run([java(inputs.need("jdk25")), "-Xmx4g", "-jar", vineflower, *context, subset, out],
            stdout=log, stderr=subprocess.STDOUT)
        # A family marked "isolated" in the manifest gets a decompiler run of its own, with nothing
        # else in the subset. The decompiler writes a class differently depending on which other
        # classes share its subset (nested class names, imports), so a family added to the shared
        # subset above would change the decompiled text, and the checksum, of families already there.
        for family in isolated:
            with zipfile.ZipFile(inputs.jar) as source, zipfile.ZipFile(subset, "w", zipfile.ZIP_STORED) as target:
                for name in sorted(source.namelist()):
                    if name.endswith(".class") and name[:-6].split("$")[0] == family:
                        target.writestr(zipfile.ZipInfo(name, (1980, 1, 1, 0, 0, 0)), source.read(name))
            run([java(inputs.need("jdk25")), "-Xmx4g", "-jar", vineflower, *context, subset, out],
                stdout=log, stderr=subprocess.STDOUT)

def step_sources(inputs):
    from source_edits import apply_edits
    inputs.check_jar()
    raw_dir = os.path.join(BUILD, "raw")
    decompile(inputs, raw_dir)
    written = 0
    for family, entry in sorted(inputs.manifest["classes"].items()):
        raw = read_text(os.path.join(raw_dir, *family.split("/")) + ".java")
        if text_sha(raw) != entry["raw"]:
            fail("decompiled %s differs from the text the patches were made against. Use the same "
                 "tools as the manifest (decompiler %s on JDK %s)."
                 % (family, inputs.manifest["decompiler"]["version"], inputs.manifest["jdk"]))
        for output in entry["outputs"]:
            with open(os.path.join(PATCHES, *output["edits"].split("/")), encoding="utf-8") as f:
                result = apply_edits(raw, json.load(f))
            if text_sha(result) != output["sha256"]:
                fail("patch for %s did not produce the expected source" % output["path"])
            write_text(os.path.join(ROOT, *output["path"].split("/")), result)
            written += 1
    print("patched %d sources from %d decompiled classes" % (written, len(inputs.manifest["classes"])))

def step_jar(inputs):
    inputs.check_jar()
    sources_root = os.path.join(ROOT, "port263", "java")
    sources = []
    for folder, _, names in os.walk(sources_root):
        sources += [os.path.join(folder, name) for name in names if name.endswith(".java")]
    sources.sort()
    expected = inputs.manifest["jar_sources"]
    if len(sources) != expected:
        fail("port263/java has %d sources, expected %d: run the sources step first" % (len(sources), expected))
    stamp_hasher = hashlib.sha256()
    stamp_hasher.update(inputs.manifest["minecraft"]["sha1"].encode("ascii"))
    stamp_hasher.update(b"\0")
    for spec in inputs.manifest.get("compile_only", []):
        stamp_hasher.update(spec.get("sha256", "").encode("ascii"))
        stamp_hasher.update(b"\0")
    for path in sources:
        rel = os.path.relpath(path, sources_root).replace(os.sep, "/")
        stamp_hasher.update(rel.encode("utf-8"))
        stamp_hasher.update(b"\0")
        with open(path, "rb") as handle:
            stamp_hasher.update(handle.read())
        stamp_hasher.update(b"\0")
    jar_stamp = stamp_hasher.hexdigest()
    stamp_path = inputs.patched_jar + ".stamp"
    if (not getattr(inputs, "force", False)
            and os.path.isfile(inputs.patched_jar)
            and os.path.isfile(stamp_path)
            and read_text(stamp_path).strip() == jar_stamp):
        print("patched jar up to date (%s)" % os.path.relpath(inputs.patched_jar, ROOT))
        return
    classes = os.path.join(BUILD, "patched-classes")
    shutil.rmtree(classes, ignore_errors=True)
    os.makedirs(classes)
    extra = [download(spec, os.path.join(BUILD, "tools")) for spec in inputs.manifest.get("compile_only", [])]
    classpath = os.pathsep.join([inputs.jar] + inputs.libraries() + extra)
    argfile = os.path.join(BUILD, "javac.args")
    with open(argfile, "w", encoding="utf-8") as f:
        f.write("-g\n-nowarn\n-proc:none\n-encoding\nUTF-8\n-d\n\"%s\"\n-cp\n\"%s\"\n"
                % (classes.replace("\\", "/"), classpath.replace("\\", "/")))
        f.writelines('"%s"\n' % path.replace("\\", "/") for path in sources)
    run([java(inputs.need("jdk25"), "javac"), "@" + argfile])
    replaced = {}
    for folder, _, names in os.walk(classes):
        for name in names:
            path = os.path.join(folder, name)
            replaced[os.path.relpath(path, classes).replace(os.sep, "/")] = path
    with zipfile.ZipFile(inputs.jar) as source, \
            zipfile.ZipFile(inputs.patched_jar + ".part", "w", zipfile.ZIP_DEFLATED, compresslevel=1) as target:
        for info in source.infolist():
            name = info.filename

            if name in replaced or (name.startswith("META-INF/") and name.endswith((".RSA", ".SF", ".DSA", ".EC"))):
                continue
            target.writestr(info, source.read(name))
        for name in sorted(replaced):
            target.write(replaced[name], name)
    os.replace(inputs.patched_jar + ".part", inputs.patched_jar)
    write_text(stamp_path, jar_stamp + "\n")
    print("wrote %s (%d classes replaced or added)" % (os.path.relpath(inputs.patched_jar, ROOT), len(replaced)))

def step_compiler(inputs):
    recipe = inputs.manifest["compiler"]
    version_jar = os.path.join(inputs.maven, "org", "teavm", "teavm-core", recipe["version"],
                               "teavm-core-%s.jar" % recipe["version"])
    stamp = os.path.join(BUILD, "teavm", "built.txt")
    patch = os.path.join(PATCHES, "compiler.patch")
    if sha(patch) != recipe["patch_sha256"]:
        fail("patches/compiler.patch was altered (check out the repository without line-ending conversion)")
    if os.path.isfile(version_jar) and os.path.isfile(stamp) and open(stamp).read() == recipe["patch_sha256"]:
        print("compiler already built")
        return
    source = os.path.join(BUILD, "teavm", "source")
    shutil.rmtree(os.path.join(BUILD, "teavm"), ignore_errors=True)
    os.makedirs(source)
    env = dict(os.environ, JAVA_HOME=inputs.need("jdk17"))
    git = ["git", "-C", source, "-c", "core.autocrlf=false", "-c", "core.longpaths=true"]
    run(["git", "init", "-q", source])
    run(git + ["fetch", "-q", "--depth=1", recipe["repository"], recipe["commit"]])
    run(git + ["checkout", "-q", "--detach", "FETCH_HEAD"])
    run(git + ["apply", "--whitespace=nowarn", patch])
    wrapper = os.path.join(source, "gradlew.bat" if os.name == "nt" else "gradlew")
    run([wrapper, "-p", source, "--no-daemon", "--console=plain", "-Dmaven.repo.local=" + inputs.maven,
         "-Pteavm.project.version=" + recipe["version"], "-Pteavm.localNodeJS=true",
         "publishToMavenLocal", "-x", "javadoc"], env=env, cwd=source)
    with open(stamp, "w") as f:
        f.write(recipe["patch_sha256"])

def step_link(inputs):
    if not os.path.isfile(inputs.patched_jar):
        fail("run the jar step first")
    env = dict(os.environ, JAVA_HOME=inputs.need("jdk17"), JAVA_TOOL_OPTIONS="-Xss32m")
    wrapper = os.path.join(ROOT, "gradlew.bat" if os.name == "nt" else "gradlew")
    gradle_cmd = [
        wrapper, "--no-daemon", "--console=plain",
        "-Dmaven.repo.local=" + inputs.maven,
        "-Porg.gradle.java.installations.paths=%s,%s" % (inputs.jdk17, inputs.need("jdk25")),
        "-Pgame263.reconstructedJar=" + inputs.patched_jar,
        "-Pweb263.linkMemoryMb=%d" % inputs.link_memory_mb,
    ]
    if not getattr(inputs, "minimal_metadata", True):
        gradle_cmd.append("-Pweb263.minimalMetadata=false")
    gradle_cmd.append(":target_teavm_263:buildWasmGC")
    run(gradle_cmd, env=env, cwd=ROOT)
    linked = os.path.join(ROOT, "target_teavm_263", "javascript-wasm-gc", "wasm-gc")
    engine = os.path.join(BUILD, "engine")
    shutil.rmtree(engine, ignore_errors=True)
    os.makedirs(engine)

    run([sys.executable, os.path.join(ROOT, "port263", "split_huge_wasm.py"),
         os.path.join(linked, "classes263.wasm"), os.path.join(engine, "classes263.wasm")])
    if inputs.wasm_opt:
        # Makes the engine download smaller. Without wasm-opt, or when its output fails a check,
        # the engine stays as linked.
        opt_cmd = [sys.executable, os.path.join(ROOT, "scripts", "optimize_engine.py"),
                   os.path.join(engine, "classes263.wasm"), os.path.join(engine, "classes263.wasm")]
        if getattr(inputs, "size", False) or getattr(inputs, "experiments", ()):
            opt_cmd.append("--size")
        run(opt_cmd)
    shutil.copyfile(os.path.join(linked, "classes263.wasm-runtime.js"),
                    os.path.join(engine, "classes263.wasm-runtime.js"))
    print("engine in " + os.path.relpath(engine, ROOT))

def step_site(inputs):
    inputs.check_jar()
    wgsl_wasm = build_wgsl_translator(
        force=getattr(inputs, "force", False),
        wasm_opt=getattr(inputs, "wasm_opt", True),
        optional=True,
    )
    out = os.path.join(ROOT, "site")
    saved_warm = None
    old_baked_sha = None
    warm_path = os.path.join(out, "shader-warm.json")
    if os.path.isfile(warm_path):
        try:
            with open(warm_path, "rb") as handle:
                saved_warm = handle.read()
            old_baked_sha = _site_baked_sha256(out)
        except OSError:
            saved_warm = None
            old_baked_sha = None
    shutil.rmtree(out, ignore_errors=True)
    cmd = [sys.executable, os.path.join(ROOT, "scripts", "stage_site.py"), "--jar", inputs.jar,
           "--assets", os.path.join(inputs.minecraft_dir, "assets"),
           "--engine", os.path.join(BUILD, "engine"), "--out", out,
           "--java", java(inputs.need("jdk25")), "--brotli-quality", str(inputs.brotli_quality)]
    naga = getattr(inputs, "naga", None) or find_naga()
    if naga:
        cmd += ["--naga", naga]
    if wgsl_wasm:
        cmd += ["--wgsl-translator-wasm", wgsl_wasm]
    if getattr(inputs, "force", False):
        cmd += ["--no-cache"]
    if getattr(inputs, "relays", None):
        cmd += ["--relays", inputs.relays]
    if getattr(inputs, "no_relays", False):
        cmd += ["--no-relays"]
    for exp_tag in getattr(inputs, "experiments", ()) or ():
        cmd += ["--experiment", exp_tag]
    run(cmd)
    if saved_warm and old_baked_sha:
        new_baked_sha = _site_baked_sha256(out)
        if new_baked_sha and new_baked_sha == old_baked_sha:
            with open(warm_path, "wb") as handle:
                handle.write(saved_warm)
            from serve_minecraft_web import precompress
            precompress(out, inputs.brotli_quality)
            print("preserved site/shader-warm.json (baked shaders unchanged)")
    print("done: python scripts/serve_minecraft_web.py --web site")

STEPS = {
    "sources": step_sources,
    "jar": step_jar,
    "compiler": step_compiler,
    "link": step_link,
    "wgsl-translator": step_wgsl_translator,
    "site": step_site,
}
ALL_STEPS = ("sources", "jar", "compiler", "link", "site")

def main():
    parser = argparse.ArgumentParser(description=__doc__, formatter_class=argparse.RawDescriptionHelpFormatter)
    parser.add_argument("step", choices=[*STEPS, "all"])
    parser.add_argument("--jar", help="the official client jar (default: taken from --minecraft-dir)")
    parser.add_argument("--minecraft-dir", help="the launcher's game folder (default: the standard location)")
    parser.add_argument("--jdk17", default=os.environ.get("JDK17_HOME"), help="a JDK 17 home (or JDK17_HOME)")
    parser.add_argument("--jdk25", default=os.environ.get("JDK25_HOME"), help="a JDK 25 home (or JDK25_HOME)")
    parser.add_argument("--naga", default=None,
                        help="site: naga binary for WebGPU shaders (default: auto-detected from NAGA, PATH, or cargo bin)")
    parser.add_argument("--link-memory-mb", type=int, default=12288)
    parser.add_argument("--no-wasm-opt", action="store_true",
                        help="link: leave the engine as TeaVM wrote it (skips Binaryen's wasm-opt)")
    parser.add_argument("--no-minimal-metadata", action="store_true",
                        help="link: disable TeaVM minimal reflection/generic metadata stripping (default: enabled)")
    parser.add_argument("--size", action="store_true",
                        help="link: optimize the linked wasm engine for minimal size (-Oz) instead of speed (-O3)")
    parser.add_argument("--force", action="store_true",
                        help="rebuild even when cached outputs match current inputs")
    parser.add_argument("--brotli-quality", type=int, default=11, choices=range(12), metavar="0-11",
                        help="site: Brotli quality of the .br files (default 11 with lgwin=24, SHA-256 cached; "
                             "pass 9 for faster uncached builds)")
    parser.add_argument("--relays", default=None,
                        help="site: bake obfuscated built-in relays from this file into staged site/")
    parser.add_argument("--no-relays", action="store_true",
                        help="site: do not auto-load relays.local.txt")
    parser.add_argument("--experiment", action="append", default=[], metavar="TAG[,TAG...]",
                        help="opt-in experimental lossy/altering optimizations (use --list-experiments)")
    parser.add_argument("--list-experiments", action="store_true",
                        help="print available --experiment tags and exit")
    if "--list-experiments" in sys.argv[1:]:
        print(format_experiments_help())
        return
    args = parser.parse_args()
    try:
        experiments = parse_experiments(args.experiment)
    except ValueError as err:
        parser.error(str(err))
    inputs = Inputs(args)
    inputs.link_memory_mb = args.link_memory_mb
    inputs.wasm_opt = not args.no_wasm_opt
    inputs.minimal_metadata = not args.no_minimal_metadata
    inputs.size = args.size
    inputs.brotli_quality = args.brotli_quality
    inputs.naga = find_naga(args.naga)
    inputs.force = args.force
    inputs.relays = args.relays
    inputs.no_relays = args.no_relays
    inputs.experiments = experiments
    for name in (ALL_STEPS if args.step == "all" else [args.step]):
        print("== " + name, flush=True)
        STEPS[name](inputs)

if __name__ == "__main__":
    try:
        main()
    except subprocess.CalledProcessError as error:
        fail("command failed with exit code %d" % error.returncode)
