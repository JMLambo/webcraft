<div align="center">

<img src="docs/media/banner.webp" alt="webcraft" width="100%" />

**Minecraft: Java Edition 26.3, playable in a browser tab.**

[![GitHub stars](https://img.shields.io/github/stars/chiikabu/minecraft-web?style=for-the-badge&color=4c9a6e&labelColor=111827)](https://github.com/chiikabu/minecraft-web/stargazers)
[![Last commit](https://img.shields.io/github/last-commit/chiikabu/minecraft-web?style=for-the-badge&color=7c6ce6&labelColor=111827)](https://github.com/chiikabu/minecraft-web/commits)

<br />

<img src="docs/media/shaders-f3.webp" alt="webcraft running Complementary Unbound shaders at 32-chunk render distance on WebGPU" width="800" />

*Complementary Unbound r5.10 at 32-chunk render distance on WebGPU (`TeaVM WasmGC`)*

</div>

---

**webcraft** compiles Minecraft: Java Edition 26.3 to WebAssembly (`WasmGC` + `SIMD`) with a native **WebGPU** renderer and automatic **WebGL 2** fallback. Singleplayer, LAN hosting, multiplayer servers, Iris/OptiFine shader packs, Fabric/Mixin mods, resource packs, custom skins, and touch controls all run directly in the browser.

There is no Minecraft code and there are no Minecraft assets in this repository. It holds the browser platform layer, the build tooling, and a set of patches. To get something playable you need your own copy of the game: the build reads the 26.3 client, its libraries, and its assets from the official launcher's folder on your machine and compiles the site from them.

## Shaders

Iris and OptiFine shader packs run directly on WebGPU and WebGL 2, including deferred passes, shadow maps, volumetric clouds, PBR, and per-pack **Shader Options**. Install packs in one click from the built-in **Modrinth Shader Browser** (`Options -> Video Settings -> Shader Packs`) or drag and drop any shader `.zip` straight onto the page.

<p align="center">
  <img src="docs/media/shaders.webp" alt="Built-in Modrinth shader browser" width="640" />
</p>

## Mods

Client-side Fabric and Mixin `.jar` mods load and run in the browser through an in-browser JVM bytecode translator and Mixin runtime. Browse and install mods from the built-in **Modrinth Mod Browser** (`Mods...`) or drop `.jar` files onto the window.

<p align="center">
  <img src="docs/media/mods.webp" alt="Built-in Modrinth mod browser" width="640" />
</p>

## Multiplayer & LAN

Host any singleplayer world directly from your browser with **Open to LAN** (public listing or join-by-code, optional password, configurable player cap) and browse active sessions under **LAN Worlds**.

<p align="center">
  <img src="docs/media/lan.webp" alt="Hosting a LAN world from the browser" width="640" />
</p>

Join Eaglercraft `wss://` servers directly from the Multiplayer server list with live MOTD and icon pings, or connect to standard Java Edition servers through a WebSocket relay configured in-game under **Relays** (or baked into a build with `scripts/encode_relays.py`).

<p align="center">
  <img src="docs/media/multiplayer.webp" alt="Multiplayer server list with Eaglercraft wss:// support" width="640" />
</p>

## Profiles & Skins

Sign in with a Microsoft account or play offline with any username. Upload custom Classic or Slim `.png` skins or pick from the default skins and all 16 **Legacy Console Edition** skins under **Edit Profile**.

<p align="center">
  <img src="docs/media/skins.webp" alt="Profile and Legacy Console Edition skin picker" width="640" />
</p>

## Controls

Standard Java Edition mouse and keyboard controls work out of the box, with automatic on-screen touch controls on phones and tablets.

| Input | Action |
| :--- | :--- |
| <kbd>W</kbd> <kbd>A</kbd> <kbd>S</kbd> <kbd>D</kbd> / <kbd>Space</kbd> / <kbd>Shift</kbd> | Move, jump, sneak |
| <kbd>Left Click</kbd> / <kbd>Right Click</kbd> | Attack / mine, use / place |
| <kbd>E</kbd> / <kbd>Q</kbd> / <kbd>1</kbd>–<kbd>9</kbd> | Inventory, drop item, hotbar |
| <kbd>F3</kbd> / <kbd>F1</kbd> / <kbd>F11</kbd> | Debug overlay, hide HUD, fullscreen |
| Drag & drop `.zip` / `.jar` | Install shader pack, resource pack, or mod |

## Browsers

Runs in **Chrome**, **Edge**, **Brave**, **Opera**, and **Safari** (using **WebGPU** where available, with automatic fallback to **WebGL 2**). **Firefox** cannot load it yet: it runs out of memory compiling the WasmGC module.

## Building it yourself

### You need

- Minecraft: Java Edition, with **26.3** started once from the official launcher
- **JDK 17** and **JDK 25** (Temurin is what this was built with)
- **Python 3.10+** with Pillow (`pip install pillow`), **Git**, and **Node.js**
- **16 GB of RAM** (the link step alone takes about 12 GB)
- Optional: [Binaryen](https://github.com/WebAssembly/binaryen)'s `wasm-opt`, on the `PATH`, in `$BINARYEN/bin`, or in an emsdk install (shrinks the engine download by ~12% for ~3 more minutes)

### Build

```sh
python build.py all --jdk17 /path/to/jdk-17 --jdk25 /path/to/jdk-25
```

The official launcher folder is found automatically; pass `--minecraft-dir` if yours is somewhere else. A full build takes around half an hour, most of it in the link step. `--no-wasm-opt` skips engine optimization for quicker development builds; `--brotli-quality 11` shrinks the engine download another ~14% for ~4 more minutes, which is worth it for a release.

When it finishes:

```sh
python scripts/serve_minecraft_web.py --web site
```

and open `http://127.0.0.1:8262`.

A first visit spends seconds waiting on GPU shader compiles. With the site served, record a warm shader cache so the page precompiles shaders in the background while the engine starts (redo after each link):

```sh
node scripts/capture_shader_warm.mjs --url http://127.0.0.1:8262/ --out site/shader-warm.json
```

Steps can also be run individually (`sources`, `jar`, `compiler`, `link`, `site`; see `python build.py -h`). To pack a finished build into a single self-contained HTML file (requires [Zig](https://ziglang.org) on `PATH`):

```sh
python scripts/make_offline.py --web site
```

### How it works

`build.py` decompiles the couple of hundred game classes this port changes straight from your 26.3 jar and applies the offset edit lists in `patches/`. An edit list contains only offsets and inserted text, so it is useless without the jar it was made for. The patched classes are compiled back into a copy of the jar, and a patched [TeaVM](https://teavm.org) links that together with the platform layer in `target_teavm_263/` (WebGPU and WebGL 2 renderer backends, shader pack pipeline, WASM SIMD kernels, Web Audio, input, OPFS/IndexedDB storage, WebSocket networking, and the in-browser JVM mod runtime) into one WebAssembly module.

Multiplayer to standard TCP servers goes through a WebSocket relay because a browser tab cannot open raw TCP sockets. None is configured in this repository: add your own in the in-game **Relays** menu, or bake one in with `scripts/encode_relays.py`.

## Please don't

Don't host your build for other people. It contains Mojang's game, which you are not allowed to redistribute. This project is not affiliated with Mojang or Microsoft.

## Star history

<a href="https://star-history.com/#chiikabu/minecraft-web&Date">
  <picture>
    <source media="(prefers-color-scheme: dark)" srcset="https://api.star-history.com/svg?repos=chiikabu/minecraft-web&type=Date&theme=dark" />
    <source media="(prefers-color-scheme: light)" srcset="https://api.star-history.com/svg?repos=chiikabu/minecraft-web&type=Date" />
    <img alt="Star History Chart" src="https://api.star-history.com/svg?repos=chiikabu/minecraft-web&type=Date" />
  </picture>
</a>

## Credits

Made by [chiikabu](https://github.com/chiikabu).

The credit is on the title screen and behind the Credits button, and it is part of the build: values the game needs at start-up are decoded with it, so a build with the credit edited out does not start. If you fork this, leave it in.

## License

Apache-2.0 for the code in this repository. Third-party notices are in [NOTICE](NOTICE).
