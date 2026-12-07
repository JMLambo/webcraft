#!/usr/bin/env python3
"""Independent JDK 25 Adversarial Verification Suite for @world-mods (WorldModProfile).

Tests the exact Client-Side-Only Exclusion Rule, Modpack inclusion vs stray client-only exclusion,
JSON serialization/deserialization, malformed input / path-traversal rejection, and badge/tooltip
formatting directly against the real WorldModProfile.java source.
"""

from __future__ import annotations

import os
import shutil
import subprocess
import sys
import tempfile
from pathlib import Path

REPO = Path(__file__).resolve().parent.parent
JAVA_WEB = REPO / "target_teavm_263" / "src" / "main" / "java" / "net" / "minecraft" / "client" / "web"
def _find_tool(name: str, extra: list[Path]) -> Path:
    found = shutil.which(name)
    if found:
        return Path(found)
    for cand in extra:
        if cand.is_file():
            return cand
    return Path(name)


_HOME = Path.home()
_EXE = ".exe" if os.name == "nt" else ""
_JH = [Path(os.environ["JAVA_HOME"])] if os.environ.get("JAVA_HOME") else []
JAVAC_25 = _find_tool("javac", [*[p / "bin" / f"javac{_EXE}" for p in _JH], _HOME / "Tools" / "jdk-25" / "bin" / f"javac{_EXE}"])
JAVA_25 = _find_tool("java", [*[p / "bin" / f"java{_EXE}" for p in _JH], _HOME / "Tools" / "jdk-25" / "bin" / f"java{_EXE}"])

# Minimal compile stubs for WebSaves / WebWorkerTransport / WebWorkerLifecycle / ModJarInspector / WebMods / ModrinthClient
# plus Gson from Gradle cache (or minimal Gson stub) so WorldModProfile.java compiles standalone in <2s!
STUBS = {
    "com/google/gson/JsonElement.java": """
package com.google.gson;
public abstract class JsonElement {
    public boolean isJsonObject() { return this instanceof JsonObject; }
    public boolean isJsonArray() { return this instanceof JsonArray; }
    public boolean isJsonNull() { return this instanceof JsonNull; }
    public boolean isJsonPrimitive() { return this instanceof JsonPrimitive; }
    public JsonObject getAsJsonObject() { return (JsonObject) this; }
    public JsonArray getAsJsonArray() { return (JsonArray) this; }
    public String getAsString() { throw new UnsupportedOperationException(); }
    public long getAsLong() { throw new UnsupportedOperationException(); }
    public int getAsInt() { throw new UnsupportedOperationException(); }
}
""",
    "com/google/gson/JsonNull.java": """
package com.google.gson;
public final class JsonNull extends JsonElement {
    public static final JsonNull INSTANCE = new JsonNull();
}
""",
    "com/google/gson/JsonPrimitive.java": """
package com.google.gson;
public final class JsonPrimitive extends JsonElement {
    private final Object val;
    public JsonPrimitive(String s) { this.val = s; }
    public JsonPrimitive(Number n) { this.val = n; }
    public JsonPrimitive(Boolean b) { this.val = b; }
    @Override public String getAsString() { return String.valueOf(val); }
    @Override public long getAsLong() { return val instanceof Number n ? n.longValue() : Long.parseLong(String.valueOf(val)); }
    @Override public int getAsInt() { return val instanceof Number n ? n.intValue() : Integer.parseInt(String.valueOf(val)); }
}
""",
    "com/google/gson/JsonArray.java": """
package com.google.gson;
import java.util.*;
public final class JsonArray extends JsonElement implements Iterable<JsonElement> {
    private final List<JsonElement> items = new ArrayList<>();
    public void add(JsonElement e) { items.add(e == null ? JsonNull.INSTANCE : e); }
    public void add(String s) { items.add(s == null ? JsonNull.INSTANCE : new JsonPrimitive(s)); }
    public int size() { return items.size(); }
    public JsonElement get(int i) { return items.get(i); }
    @Override public Iterator<JsonElement> iterator() { return items.iterator(); }
}
""",
    "com/google/gson/JsonObject.java": """
package com.google.gson;
import java.util.*;
public final class JsonObject extends JsonElement {
    private final Map<String, JsonElement> map = new LinkedHashMap<>();
    public void add(String k, JsonElement v) { map.put(k, v == null ? JsonNull.INSTANCE : v); }
    public boolean has(String k) { return map.containsKey(k); }
    public JsonElement get(String k) { return map.get(k); }
    public JsonArray getAsJsonArray(String k) { JsonElement e = map.get(k); return e instanceof JsonArray a ? a : null; }
}
""",
    "com/google/gson/JsonParser.java": """
package com.google.gson;
public final class JsonParser {
    public static JsonElement parseString(String s) {
        return new Parser(s).parseValue();
    }
    static final class Parser {
        final String s; int i;
        Parser(String s) { this.s = s; }
        void ws() { while (i < s.length() && Character.isWhitespace(s.charAt(i))) i++; }
        JsonElement parseValue() {
            ws();
            if (i >= s.length()) throw new RuntimeException("EOF");
            char c = s.charAt(i);
            if (c == '{') return parseObj();
            if (c == '[') return parseArr();
            if (c == '"') return new JsonPrimitive(parseStr());
            if (s.startsWith("true", i)) { i += 4; return new JsonPrimitive(Boolean.TRUE); }
            if (s.startsWith("false", i)) { i += 5; return new JsonPrimitive(Boolean.FALSE); }
            if (s.startsWith("null", i)) { i += 4; return JsonNull.INSTANCE; }
            int st = i;
            if (c == '-') i++;
            while (i < s.length() && (Character.isDigit(s.charAt(i)) || s.charAt(i) == '.')) i++;
            if (i == st) throw new RuntimeException("bad char " + c);
            String num = s.substring(st, i);
            return new JsonPrimitive(num.contains(".") ? Double.parseDouble(num) : Long.parseLong(num));
        }
        String parseStr() {
            i++; // skip "
            StringBuilder sb = new StringBuilder();
            while (i < s.length()) {
                char c = s.charAt(i++);
                if (c == '"') return sb.toString();
                if (c == '\\\\' && i < s.length()) {
                    char n = s.charAt(i++);
                    if (n == 'n') sb.append('\\n');
                    else if (n == 'r') sb.append('\\r');
                    else if (n == 't') sb.append('\\t');
                    else if (n == 'u' && i + 4 <= s.length()) {
                        sb.append((char) Integer.parseInt(s.substring(i, i + 4), 16));
                        i += 4;
                    } else sb.append(n);
                } else sb.append(c);
            }
            throw new RuntimeException("unterminated string");
        }
        JsonObject parseObj() {
            i++; JsonObject o = new JsonObject(); ws();
            if (i < s.length() && s.charAt(i) == '}') { i++; return o; }
            while (true) {
                ws(); String k = parseStr(); ws();
                if (s.charAt(i++) != ':') throw new RuntimeException("expected :");
                o.add(k, parseValue()); ws();
                if (i < s.length() && s.charAt(i) == ',') { i++; continue; }
                if (i < s.length() && s.charAt(i) == '}') { i++; return o; }
                throw new RuntimeException("bad obj");
            }
        }
        JsonArray parseArr() {
            i++; JsonArray a = new JsonArray(); ws();
            if (i < s.length() && s.charAt(i) == ']') { i++; return a; }
            while (true) {
                a.add(parseValue()); ws();
                if (i < s.length() && s.charAt(i) == ',') { i++; continue; }
                if (i < s.length() && s.charAt(i) == ']') { i++; return a; }
                throw new RuntimeException("bad arr");
            }
        }
    }
}
""",
    "net/minecraft/client/web/WebSaves.java": """
package net.minecraft.client.web;
import java.io.IOException;
import java.util.*;
public final class WebSaves {
    public static final String SAVES = "/saves";
    public static final Map<String, byte[]> FS = new LinkedHashMap<>();
    public static byte[] readFile(String path) { return FS.get(path); }
    public static void writeFile(String path, byte[] bytes) throws IOException { FS.put(path, bytes); }
    public static void deleteFile(String path) { FS.remove(path); }
    public static void flush() {}
}
""",
    "net/minecraft/client/web/WebWorkerTransport.java": """
package net.minecraft.client.web;
public final class WebWorkerTransport {
    public static boolean worker = false;
    public static boolean inWorker() { return worker; }
}
""",
    "net/minecraft/client/web/WebWorkerLifecycle.java": """
package net.minecraft.client.web;
public final class WebWorkerLifecycle {
    public static String currentWorld = "";
    public static String currentWorldId() { return currentWorld; }
}
""",
    "net/minecraft/client/web/mods/ModJarInspector.java": """
package net.minecraft.client.web.mods;
import java.util.*;
public final class ModJarInspector {
    public static final class ModInfo {
        public String id = "";
        public String name = "";
        public String version = "";
        public String environment = "*";
        public int dataFileCount = 0;
        public List<String> entrypoints = Collections.emptyList();
        public List<String> depends = Collections.emptyList();
        public boolean isClientSideOnly() { return "client".equalsIgnoreCase(environment); }
        public boolean isServerOnly() { return "server".equalsIgnoreCase(environment); }
    }
    public static List<Integer> topoSortIndices(List<ModInfo> infos) {
        int n = infos == null ? 0 : infos.size();
        List<Integer> out = new ArrayList<>(n);
        if (n <= 1) {
            if (n == 1) out.add(0);
            return out;
        }
        Map<String, Integer> idToIdx = new HashMap<>();
        for (int i = 0; i < n; i++) {
            ModInfo m = infos.get(i);
            if (m != null && m.id != null && !m.id.isEmpty()) idToIdx.put(m.id.toLowerCase(Locale.ROOT), i);
        }
        int[] indeg = new int[n];
        List<List<Integer>> adj = new ArrayList<>(n);
        for (int i = 0; i < n; i++) adj.add(new ArrayList<>());
        for (int i = 0; i < n; i++) {
            ModInfo m = infos.get(i);
            if (m == null || m.depends == null) continue;
            for (String dep : m.depends) {
                Integer p = idToIdx.get(dep.toLowerCase(Locale.ROOT));
                if (p != null && p != i) {
                    adj.get(p).add(i);
                    indeg[i]++;
                }
            }
        }
        PriorityQueue<Integer> q = new PriorityQueue<>();
        for (int i = 0; i < n; i++) if (indeg[i] == 0) q.add(i);
        while (!q.isEmpty()) {
            int u = q.poll();
            out.add(u);
            for (int v : adj.get(u)) if (--indeg[v] == 0) q.add(v);
        }
        for (int i = 0; i < n; i++) if (!out.contains(i)) out.add(i);
        return out;
    }
    public static String escapeJson(String s) {
        if (s == null) return "";
        return s.replace("\\\\", "\\\\\\\\").replace("\\"", "\\\\\\"").replace("\\n", "\\\\n").replace("\\r", "\\\\r");
    }
}
""",
    "net/minecraft/client/web/mods/ModrinthClient.java": """
package net.minecraft.client.web.mods;
import java.util.*;
public final class ModrinthClient {
    public static final Map<String, String> SERVER_SIDE = new HashMap<>();
    public static String getTrackedServerSide(String fn) { return SERVER_SIDE.getOrDefault(fn, ""); }
    public static boolean isModrinthServerUnsupported(String fn, String id) {
        return "unsupported".equalsIgnoreCase(SERVER_SIDE.getOrDefault(fn, ""));
    }
}
""",
    "net/minecraft/client/web/mods/WebMods.java": """
package net.minecraft.client.web.mods;
import java.util.*;
public final class WebMods {
    public static final List<InstalledMod> MODS = new ArrayList<>();
    public static final List<InstalledModpack> PACKS = new ArrayList<>();
    public static int persistentApplyCalls = 0;
    public static int transientApplyCalls = 0;
    public static final List<String> TOASTS = new ArrayList<>();
    public static final class InstalledMod {
        public final String file;
        public final ModJarInspector.ModInfo info;
        public boolean enabled;
        public boolean toggleable = true;
        public InstalledMod(String f, ModJarInspector.ModInfo i, boolean e) { file = f; info = i; enabled = e; }
        public boolean isToggleable() { return toggleable; }
    }
    public static final class InstalledModpack {
        public final String id, slug, name, version, filename, mcVersion, loader;
        public final List<String> modFiles;
        public final List<String> dataPacks;
        public InstalledModpack(String id, String slug, String name, String version, String fn, String mc, String l, List<String> mf) {
            this(id, slug, name, version, fn, mc, l, mf, Collections.emptyList());
        }
        public InstalledModpack(String id, String slug, String name, String version, String fn, String mc, String l, List<String> mf, List<String> dp) {
            this.id = id; this.slug = slug; this.name = name; this.version = version;
            this.filename = fn; this.mcVersion = mc; this.loader = l;
            this.modFiles = mf == null ? Collections.emptyList() : mf;
            this.dataPacks = dp == null ? Collections.emptyList() : dp;
        }
    }
    public static final class LanModEntry {
        public final String id, name, version, filename, sha1, sha512, projectId, versionId, downloadUrl, environment, serverSide;
        public final long fileSize;
        public final boolean required, serverOnly, clientSideOnly, clientRequired;
        public LanModEntry(String id, String name, String version, String filename, String sha1, String sha512,
                String projectId, String versionId, String downloadUrl, String environment, String serverSide,
                long fileSize, boolean required, boolean serverOnly, boolean clientSideOnly, boolean clientRequired) {
            this.id = id; this.name = name; this.version = version; this.filename = filename;
            this.sha1 = sha1; this.sha512 = sha512; this.projectId = projectId; this.versionId = versionId;
            this.downloadUrl = downloadUrl; this.environment = environment; this.serverSide = serverSide;
            this.fileSize = fileSize; this.required = required; this.serverOnly = serverOnly;
            this.clientSideOnly = clientSideOnly; this.clientRequired = clientRequired;
        }
    }
    public static List<InstalledMod> listMods() { return MODS; }
    public static List<InstalledModpack> listModpacks() { return PACKS; }
    public static Set<String> getInstalledRequiredDepKeys(String filename) {
        if (filename == null || filename.isEmpty()) return Collections.emptySet();
        Map<String, InstalledMod> byId = new LinkedHashMap<>();
        InstalledMod target = null;
        for (InstalledMod m : MODS) {
            if (m == null) continue;
            if (filename.equals(m.file)) target = m;
            if (m.info != null && m.info.id != null && !m.info.id.isEmpty()) {
                byId.putIfAbsent(m.info.id.toLowerCase(Locale.ROOT), m);
            }
        }
        if (target == null || target.info == null || target.info.depends == null) return Collections.emptySet();
        LinkedHashSet<String> out = new LinkedHashSet<>();
        ArrayDeque<InstalledMod> q = new ArrayDeque<>();
        q.add(target);
        while (!q.isEmpty()) {
            InstalledMod cur = q.poll();
            if (cur.info == null || cur.info.depends == null) continue;
            for (String depId : cur.info.depends) {
                InstalledMod dep = byId.get(depId.toLowerCase(Locale.ROOT));
                if (dep != null && !filename.equals(dep.file) && out.add(dep.file)) {
                    q.add(dep);
                }
            }
        }
        return out;
    }
    public static void toast(String title, String body) { TOASTS.add(title + ": " + body); }
    public static int applyEnabledChanges(Map<String, Boolean> desired) {
        persistentApplyCalls++;
        return applyMap(desired);
    }
    public static int applyEnabledChangesTransient(Map<String, Boolean> desired) {
        transientApplyCalls++;
        return applyMap(desired);
    }
    private static int applyMap(Map<String, Boolean> desired) {
        if (desired == null) return 0;
        int c = 0;
        for (Map.Entry<String, Boolean> e : desired.entrySet()) {
            for (InstalledMod m : MODS) {
                if (m.file.equals(e.getKey()) && m.isToggleable() && m.enabled != e.getValue()) {
                    m.enabled = e.getValue();
                    c++;
                }
            }
        }
        return c;
    }
    public static boolean isClientSideOnly(InstalledMod m) {
        if (m == null) return true;
        if (m.info != null && m.info.isClientSideOnly()) return true;
        return ModrinthClient.isModrinthServerUnsupported(m.file, m.info != null ? m.info.id : "");
    }
    public static boolean isClientSideOnly(String fn) {
        for (InstalledMod m : MODS) if (m.file.equals(fn)) return isClientSideOnly(m);
        return ModrinthClient.isModrinthServerUnsupported(fn, "");
    }
    public static LanModEntry toLanModEntry(InstalledMod m) {
        boolean co = isClientSideOnly(m);
        boolean so = m.info != null && m.info.isServerOnly();
        String env = m.info != null ? m.info.environment : "*";
        String ss = ModrinthClient.getTrackedServerSide(m.file);
        return new LanModEntry(m.info != null ? m.info.id : m.file, m.info != null ? m.info.name : m.file,
            m.info != null ? m.info.version : "1.0", m.file, "a".repeat(40), "b".repeat(128),
            "pid", "vid", "https://cdn.modrinth.com/data/x/v/" + m.file, env, ss, 1024L,
            !co, so, co, !so && !co);
    }
}
""",
}

TEST_RUNNER_JAVA = r"""
package net.minecraft.client.web;

import java.util.*;
import net.minecraft.client.web.mods.ModJarInspector;
import net.minecraft.client.web.mods.ModrinthClient;
import net.minecraft.client.web.mods.WebMods;

public class WorldModProfileAdversarialTest {
    static int passed = 0, failed = 0;
    static void check(boolean cond, String name, String detail) {
        if (cond) {
            passed++;
            System.out.println("  [PASS] " + name + (detail.isEmpty() ? "" : " (" + detail + ")"));
        } else {
            failed++;
            System.out.println("  [FAIL] " + name + (detail.isEmpty() ? "" : ": " + detail));
        }
    }

    static WebMods.InstalledMod makeMod(String file, String id, String env, String modrinthServerSide, List<String> eps) {
        ModJarInspector.ModInfo info = new ModJarInspector.ModInfo();
        info.id = id; info.name = id; info.version = "1.0.0";
        info.environment = env; info.entrypoints = eps;
        if (modrinthServerSide != null && !modrinthServerSide.isEmpty()) {
            ModrinthClient.SERVER_SIDE.put(file, modrinthServerSide);
        }
        return new WebMods.InstalledMod(file, info, true);
    }

    public static void main(String[] args) {
        // Populate realistic installed mods: client-only + world/common + server-only
        WebMods.MODS.clear();
        WebMods.MODS.add(makeMod("Xaeros_Minimap_26.3.jar", "xaerominimap", "*", "unsupported", List.of("client:xaero.Minimap")));
        WebMods.MODS.add(makeMod("zoomify-2.14.jar", "zoomify", "client", "unsupported", List.of("client:zoom.Init")));
        WebMods.MODS.add(makeMod("sodium-fabric-0.6.jar", "sodium", "client", "unsupported", List.of("client:sod.Init")));
        WebMods.MODS.add(makeMod("appleskin-3.0.jar", "appleskin", "*", "", List.of("client:apple.Init")));
        WebMods.MODS.add(makeMod("mystery-hud-1.0.jar", "mysteryhud", "*", "unsupported", List.of("main:m.Init")));
        WebMods.MODS.add(makeMod("client-ep-only-1.0.jar", "clientep", "*", "", List.of("client:c.Init", "modmenu:c.Menu")));
        WebMods.MODS.add(makeMod("waystones-26.3.jar", "waystones", "*", "required", List.of("main:w.Init", "client:w.Client")));
        WebMods.MODS.add(makeMod("lithium-26.3.jar", "lithium", "*", "optional", List.of("main:l.Init")));
        WebMods.MODS.add(makeMod("server-anti-grief.jar", "antigrief", "server", "required", List.of("server:ag.Init")));
        WebMods.MODS.add(makeMod("fabric-api-0.115.jar", "fabric-api", "*", "required", List.of("main:f.Init")));

        // 1. Vanilla world -> NOT modded, empty badge, empty LAN manifest
        WorldModProfile vanilla = WorldModProfile.empty();
        check(!vanilla.isModded(), "vanilla_not_modded", "");
        check(vanilla.badgeText().isEmpty(), "vanilla_empty_badge", vanilla.badgeText());
        WorldModProfile.saveForWorld("VanillaWorld", vanilla);
        check(!WorldModProfile.isWorldModded("VanillaWorld"), "vanilla_saved_not_modded", "");
        check(WorldModProfile.buildLanRequiredManifest("VanillaWorld").isEmpty(), "vanilla_lan_manifest_empty", "");

        // 2. Client-side-only mods ONLY (Xaero's Minimap + Zoomify + Sodium + AppleSkin + Modrinth server_side=unsupported + client-ep-only)
        WorldModProfile clientOnly = WorldModProfile.builder()
            .addEnabledModFile("Xaeros_Minimap_26.3.jar")
            .addEnabledModFile("zoomify-2.14.jar")
            .addEnabledModFile("sodium-fabric-0.6.jar")
            .addEnabledModFile("appleskin-3.0.jar")
            .addEnabledModFile("mystery-hud-1.0.jar")
            .addEnabledModFile("client-ep-only-1.0.jar")
            .build();
        check(!clientOnly.isModded(), "client_only_mods_never_mark_world_modded", "badge=" + clientOnly.badgeText());
        check(clientOnly.badgeText().isEmpty(), "client_only_mods_empty_badge", clientOnly.badgeText());
        WorldModProfile.saveForWorld("ClientOnlyWorld", clientOnly);
        check(!WorldModProfile.isWorldModded("ClientOnlyWorld"), "client_only_world_not_modded", "");
        check(WorldModProfile.buildLanRequiredManifest("ClientOnlyWorld").isEmpty(),
            "client_only_world_lan_manifest_empty",
            "size=" + WorldModProfile.buildLanRequiredManifest("ClientOnlyWorld").size());

        // 3. World with real gameplay/server mods + personal Xaero's Minimap -> Modded, LAN includes ONLY gameplay/server mods!
        WorldModProfile worldModded = WorldModProfile.builder()
            .addEnabledModFile("waystones-26.3.jar")
            .addEnabledModFile("server-anti-grief.jar")
            .addEnabledModFile("Xaeros_Minimap_26.3.jar")
            .addEnabledModFile("sodium-fabric-0.6.jar")
            .build();
        check(worldModded.isModded(), "world_mods_mark_world_modded", "");
        check(worldModded.badgeText().contains("2 mods"), "world_mods_badge_counts_only_non_client_mods", worldModded.badgeText());
        WorldModProfile.saveForWorld("ModdedSurvival", worldModded);
        List<WebMods.LanModEntry> lanList = WorldModProfile.buildLanRequiredManifest("ModdedSurvival");
        Set<String> lanFiles = new HashSet<>();
        for (WebMods.LanModEntry e : lanList) lanFiles.add(e.filename);
        check(lanFiles.contains("waystones-26.3.jar") && lanFiles.contains("server-anti-grief.jar"),
            "lan_manifest_includes_world_and_server_mods", String.valueOf(lanFiles));
        check(!lanFiles.contains("Xaeros_Minimap_26.3.jar") && !lanFiles.contains("sodium-fabric-0.6.jar"),
            "lan_manifest_excludes_stray_client_only_mods", String.valueOf(lanFiles));

        // 4. Explicit Modpack selected (Fabulously Optimized = sodium + zoomify + fabric-api) + stray personal Xaero's Minimap!
        WebMods.InstalledModpack foPack = new WebMods.InstalledModpack(
            "1KVo5zza", "fabulously-optimized", "Fabulously Optimized", "6.3.0",
            "Fabulously.Optimized-6.3.0.mrpack", "26.3", "fabric",
            List.of("sodium-fabric-0.6.jar", "zoomify-2.14.jar", "fabric-api-0.115.jar"));
        WebMods.PACKS.add(foPack);
        WorldModProfile packWorld = WorldModProfile.builder()
            .modpack(foPack)
            .addEnabledModFile("Xaeros_Minimap_26.3.jar") // stray personal client-only mod NOT in pack!
            .addEnabledModFile("waystones-26.3.jar")      // extra world mod
            .build();
        WorldModProfile.saveForWorld("PackWorld", packWorld);
        WorldModProfile.LanWorldManifest packLan = WorldModProfile.buildLanWorldManifest("PackWorld");
        check(packLan.modded && packLan.hasModpack(), "modpack_world_is_modded_with_pack", packLan.badgeText);
        check(packLan.badgeText.contains("Modpack:"), "modpack_badge_text_contains_modpack", packLan.badgeText);
        Set<String> packLanFiles = new HashSet<>();
        boolean sodiumMarkedRequiredInPack = false;
        for (WebMods.LanModEntry e : packLan.mods) {
            packLanFiles.add(e.filename);
            if ("sodium-fabric-0.6.jar".equals(e.filename) && e.required && e.clientRequired) {
                sodiumMarkedRequiredInPack = true;
            }
        }
        check(packLanFiles.contains("sodium-fabric-0.6.jar") && packLanFiles.contains("zoomify-2.14.jar")
                && packLanFiles.contains("fabric-api-0.115.jar") && sodiumMarkedRequiredInPack,
            "modpack_lan_includes_all_pack_mods_as_required", String.valueOf(packLanFiles));
        check(packLanFiles.contains("waystones-26.3.jar"), "modpack_lan_includes_extra_world_mod", "");
        check(!packLanFiles.contains("Xaeros_Minimap_26.3.jar"),
            "modpack_lan_still_excludes_stray_personal_client_only_mod", String.valueOf(packLanFiles));

        // 5. Server-side mod list excludes client-only mods even when pack is set!
        List<String> srvMods = WorldModProfile.getActiveServerModFiles("PackWorld");
        check(srvMods.contains("waystones-26.3.jar") && srvMods.contains("fabric-api-0.115.jar")
                && !srvMods.contains("sodium-fabric-0.6.jar") && !srvMods.contains("Xaeros_Minimap_26.3.jar"),
            "server_mod_files_exclude_client_only_mods", String.valueOf(srvMods));

        // 6. Path traversal & malformed folder/JSON attacks
        check(!WorldModProfile.isValidWorldFolder("../escape")
                && !WorldModProfile.isValidWorldFolder("a/b")
                && !WorldModProfile.isValidWorldFolder("a\\b")
                && !WorldModProfile.isValidWorldFolder(".hidden")
                && !WorldModProfile.isValidWorldFolder("")
                && !WorldModProfile.isValidWorldFolder(null),
            "path_traversal_world_folders_rejected", "");
        check(!WorldModProfile.saveForWorld("../escape", worldModded), "save_rejects_traversal_folder", "");

        WorldModProfile evilJson = WorldModProfile.fromJson(
            "{\"schemaVersion\":1,\"enabledModFiles\":[\"../evil.jar\",\"good-mod.jar\",\"a/b.jar\",\"ok\\\\bad.jar\"]}");
        check(evilJson.enabledModFiles().size() == 1 && "good-mod.jar".equals(evilJson.enabledModFiles().get(0)),
            "fromJson_strips_traversal_filenames", String.valueOf(evilJson.enabledModFiles()));
        check(WorldModProfile.fromJson("{broken json!!!").isEmpty(), "fromJson_malformed_returns_empty", "");

        // 7. Reset-to-vanilla tombstone prevents stale worker copy from resurrecting
        WorldModProfile.saveForWorld("ModdedSurvival", WorldModProfile.empty());
        WorldModProfile.invalidateCache();
        check(!WorldModProfile.isWorldModded("ModdedSurvival"), "reset_to_vanilla_persists_cleanly", "");

        // =========================================================================
        // Pass 2 Adversarial Tests: Crash-Safe Transient Gating, Restore, Datapacks,
        // Missing-Mod Warnings, Import Bomb/Future-Clock Sanitization, LAN Override
        // =========================================================================
        // Helper to read enabled state by filename
        java.util.function.Function<String, Boolean> isOn = fn -> {
            for (WebMods.InstalledMod m : WebMods.MODS) if (m.file.equals(fn)) return m.enabled;
            return false;
        };
        java.util.function.BiConsumer<String, Boolean> setOn = (fn, v) -> {
            for (WebMods.InstalledMod m : WebMods.MODS) if (m.file.equals(fn)) m.enabled = v;
        };

        // 8. Entering VanillaWorld transiently disables global gameplay mods, NEVER touches client-only mods, ZERO persistent apply!
        WebMods.persistentApplyCalls = 0;
        WebMods.transientApplyCalls = 0;
        WebMods.TOASTS.clear();
        setOn.accept("Xaeros_Minimap_26.3.jar", true);
        setOn.accept("zoomify-2.14.jar", false); // user explicitly keeps Zoomify OFF globally
        setOn.accept("sodium-fabric-0.6.jar", true);
        setOn.accept("waystones-26.3.jar", true);
        setOn.accept("lithium-26.3.jar", true);
        setOn.accept("fabric-api-0.115.jar", true);
        WorldModProfile.setActiveWorldProfile("VanillaWorld");
        check(WorldModProfile.hasActiveClientModOverride(), "pass2_vanilla_activates_override", "");
        check(WebMods.persistentApplyCalls == 0 && WebMods.transientApplyCalls == 1,
            "pass2_uses_transient_apply_only_zero_state_txt_writes",
            "persistent=" + WebMods.persistentApplyCalls + " transient=" + WebMods.transientApplyCalls);
        check(!isOn.apply("waystones-26.3.jar") && !isOn.apply("lithium-26.3.jar") && !isOn.apply("fabric-api-0.115.jar"),
            "pass2_vanilla_disables_all_gameplay_mods", "");
        check(isOn.apply("Xaeros_Minimap_26.3.jar") && !isOn.apply("zoomify-2.14.jar") && isOn.apply("sodium-fabric-0.6.jar"),
            "pass2_vanilla_never_touches_personal_client_only_mods", "");

        // Leaving VanillaWorld restores exact global states via transient apply!
        WorldModProfile.clearActiveWorldProfile();
        check(!WorldModProfile.hasActiveClientModOverride(), "pass2_vanilla_exit_clears_override", "");
        check(WebMods.persistentApplyCalls == 0 && WebMods.transientApplyCalls == 2,
            "pass2_restore_uses_transient_apply_only",
            "persistent=" + WebMods.persistentApplyCalls + " transient=" + WebMods.transientApplyCalls);
        check(isOn.apply("waystones-26.3.jar") && isOn.apply("lithium-26.3.jar") && isOn.apply("fabric-api-0.115.jar")
                && isOn.apply("Xaeros_Minimap_26.3.jar") && !isOn.apply("zoomify-2.14.jar"),
            "pass2_vanilla_exit_restores_exact_global_states", "");

        // 9. Entering Modpack World (PackWorld: sodium + zoomify + fabric-api + waystones):
        //    - enables pack-bundled zoomify (even though globally OFF!)
        //    - disables non-pack lithium
        //    - leaves stray personal Xaero's Minimap untouched
        //    - restores zoomify back to OFF and lithium back to ON upon exit!
        setOn.accept("waystones-26.3.jar", false);
        WorldModProfile.setActiveWorldProfile("PackWorld");
        check(isOn.apply("zoomify-2.14.jar") && isOn.apply("sodium-fabric-0.6.jar")
                && isOn.apply("fabric-api-0.115.jar") && isOn.apply("waystones-26.3.jar")
                && !isOn.apply("lithium-26.3.jar") && isOn.apply("Xaeros_Minimap_26.3.jar"),
            "pass2_modpack_enables_pack_client_mods_and_world_mods_disables_others", "");
        WorldModProfile.clearActiveWorldProfile();
        check(!isOn.apply("zoomify-2.14.jar") && !isOn.apply("waystones-26.3.jar")
                && isOn.apply("lithium-26.3.jar") && isOn.apply("Xaeros_Minimap_26.3.jar"),
            "pass2_modpack_exit_restores_zoomify_off_and_lithium_on", "");

        // 10. findConflictingLocalWorldMods & shared LAN applyClientModOverride (1-arg vs 2-arg)
        setOn.accept("waystones-26.3.jar", true);
        setOn.accept("lithium-26.3.jar", true);
        setOn.accept("Xaeros_Minimap_26.3.jar", true);
        setOn.accept("sodium-fabric-0.6.jar", true);
        List<String> conflicts = WorldModProfile.findConflictingLocalWorldMods(List.of("waystones-26.3.jar"));
        check(conflicts.contains("lithium-26.3.jar") && !conflicts.contains("waystones-26.3.jar")
                && !conflicts.contains("Xaeros_Minimap_26.3.jar") && !conflicts.contains("sodium-fabric-0.6.jar"),
            "pass2_find_conflicts_flags_only_extra_world_mods", String.valueOf(conflicts));

        // Calling applyClientModOverride twice MUST preserve original global snapshot
        WorldModProfile.applyClientModOverride(List.of("waystones-26.3.jar"));
        check(!isOn.apply("lithium-26.3.jar") && isOn.apply("waystones-26.3.jar"), "pass2_lan_override_1_applied", "");
        WorldModProfile.applyClientModOverride(Collections.emptyList());
        check(!isOn.apply("waystones-26.3.jar") && !isOn.apply("lithium-26.3.jar"), "pass2_lan_override_2_applied", "");
        WorldModProfile.restoreClientModOverride();
        check(isOn.apply("waystones-26.3.jar") && isOn.apply("lithium-26.3.jar"),
            "pass2_double_override_preserves_original_global_snapshot", "");

        // 11. Per-world datapack gating (Vanilla -> empty, Modded -> exact world mods, Pack -> pack+world)
        List<String> dpVanilla = WorldModProfile.getAllowedDataPackModFiles("VanillaWorld");
        List<String> dpClient = WorldModProfile.getAllowedDataPackModFiles("ClientOnlyWorld");
        List<String> dpPack = WorldModProfile.getAllowedDataPackModFiles("PackWorld");
        check(dpVanilla.isEmpty() && dpClient.isEmpty(), "pass2_datapack_files_empty_for_vanilla_and_client_only",
            "vanilla=" + dpVanilla + " client=" + dpClient);
        check(dpPack.contains("waystones-26.3.jar") && dpPack.contains("fabric-api-0.115.jar")
                && !dpPack.contains("lithium-26.3.jar"),
            "pass2_datapack_files_match_modpack_and_world_mods", String.valueOf(dpPack));

        // 12. Missing mod detection & toast warning on imported modded world
        WorldModProfile importedMissing = WorldModProfile.builder()
            .addEnabledModFile("waystones-26.3.jar")
            .addEnabledModFile("uninstalled-boss-mod-26.3.jar")
            .build();
        WorldModProfile.saveForWorld("ImportedBossWorld", importedMissing);
        List<String> missing = WorldModProfile.getMissingModFiles("ImportedBossWorld");
        check(missing.size() == 1 && "uninstalled-boss-mod-26.3.jar".equals(missing.get(0)),
            "pass2_missing_mod_files_detected", String.valueOf(missing));
        WebMods.TOASTS.clear();
        WorldModProfile.setActiveWorldProfile("ImportedBossWorld");
        check(!WebMods.TOASTS.isEmpty() && WebMods.TOASTS.get(0).contains("uninstalled-boss-mod-26.3.jar"),
            "pass2_missing_mod_toast_fired", String.valueOf(WebMods.TOASTS));
        WorldModProfile.clearActiveWorldProfile();

        // 13. sanitizeImportedJson: >256KB bomb rejected, traversal & client-only stripped, pack preserved
        byte[] hugeBomb = new byte[300 * 1024];
        Arrays.fill(hugeBomb, (byte)' ');
        check(WorldModProfile.sanitizeImportedJson(hugeBomb) == null, "pass2_import_rejects_gt_256kb_bomb", "");
        String dirtyImport = "{\"schemaVersion\":1,\"updatedAt\":1700000000000,\"modpackId\":\"mp1\",\"modpackName\":\"TestPack\","
            + "\"modpackModFiles\":[\"sodium-fabric-0.6.jar\",\"../bad.jar\"],"
            + "\"enabledModFiles\":[\"Xaeros_Minimap_26.3.jar\",\"zoomify-2.14.jar\",\"../../evil.jar\",\"waystones-26.3.jar\"],"
            + "\"enabledModIds\":[\"xaerominimap\",\"waystones\"]}";
        byte[] cleanedBytes = WorldModProfile.sanitizeImportedJson(dirtyImport.getBytes(java.nio.charset.StandardCharsets.UTF_8));
        WorldModProfile cleanedP = cleanedBytes == null ? WorldModProfile.empty()
            : WorldModProfile.fromJson(new String(cleanedBytes, java.nio.charset.StandardCharsets.UTF_8));
        check(cleanedP.hasModpack() && cleanedP.enabledModFiles().equals(List.of("waystones-26.3.jar"))
                && cleanedP.enabledModIds().equals(List.of("waystones"))
                && cleanedP.modpackModFiles().equals(List.of("sodium-fabric-0.6.jar")),
            "pass2_import_sanitizes_traversal_and_stray_client_only_mods", cleanedP.toJson());

        // 14. Adversarial: Future-clock imported profile (updatedAt = year 5138) MUST NOT resurrect after user resets to Vanilla!
        String futureImport = "{\"schemaVersion\":1,\"updatedAt\":99999999999999,\"enabledModFiles\":[\"waystones-26.3.jar\"]}";
        byte[] sanitizedFuture = WorldModProfile.sanitizeImportedJson(futureImport.getBytes(java.nio.charset.StandardCharsets.UTF_8));
        try {
            // Simulate split-worker mode: worker still has /saves/FutureWorld/webcraft-world-mods.json on disk
            WebSaves.writeFile("/saves/FutureWorld/webcraft-world-mods.json", sanitizedFuture);
            WorldModProfile.invalidateWorld("FutureWorld");
            check(WorldModProfile.isWorldModded("FutureWorld"), "pass2_future_import_loaded", "");
            // User edits/resets to Vanilla on page thread (split mode keeps worker's /saves copy until reopen!)
            byte[] workerCopyBeforeReset = WebSaves.readFile("/saves/FutureWorld/webcraft-world-mods.json");
            WorldModProfile.saveForWorld("FutureWorld", WorldModProfile.empty());
            // Re-put worker copy as in split mode (where page cannot delete worker /saves)
            WebSaves.writeFile("/saves/FutureWorld/webcraft-world-mods.json", workerCopyBeforeReset);
            WorldModProfile.invalidateCache();
            check(!WorldModProfile.isWorldModded("FutureWorld"),
                "pass2_future_clock_import_cannot_resurrect_after_vanilla_reset",
                "resurrected with updatedAt=" + WorldModProfile.loadForWorld("FutureWorld").updatedAt());
        } catch (Exception ex) {
            check(false, "pass2_future_clock_test_threw", String.valueOf(ex));
        }

        // 15. Pass 3: Version-upgraded world mod resolves cleanly via enabledModIds (allowed + zero false missing-mod toast!)
        WorldModProfile upgradedWorld = WorldModProfile.builder()
            .addEnabledModFile("waystones-26.2.0.jar")
            .addEnabledModId("waystones")
            .build();
        WorldModProfile.saveForWorld("UpgradedModWorld", upgradedWorld);
        List<String> upgMissing = WorldModProfile.getMissingModFiles("UpgradedModWorld");
        check(upgMissing.isEmpty(), "pass3_upgraded_mod_no_false_missing_detection", String.valueOf(upgMissing));
        WebMods.TOASTS.clear();
        WorldModProfile.setActiveWorldProfile("UpgradedModWorld");
        check(WorldModProfile.isModAllowedInActiveWorld("waystones-26.3.jar"),
            "pass3_upgraded_mod_allowed_via_enabledModIds", "");
        check(WebMods.TOASTS.isEmpty(), "pass3_upgraded_mod_zero_false_missing_toast", String.valueOf(WebMods.TOASTS));
        WorldModProfile.clearActiveWorldProfile();

        // 16. Pass 3: Missing-mod toast deduplicated on repeat activation of same world
        WebMods.TOASTS.clear();
        WorldModProfile.setActiveWorldProfile("ImportedBossWorld");
        WorldModProfile.setActiveWorldProfile("ImportedBossWorld");
        check(WebMods.TOASTS.size() == 1, "pass3_missing_toast_deduplicated_per_session", "toasts=" + WebMods.TOASTS.size());
        WorldModProfile.clearActiveWorldProfile();

        // 17. Pass 3: deleteConfigOnly clears stale /config/world-mods/<world>.json without touching /saves/<world>
        try {
            WorldModProfile.saveForWorld("ConfigCleanWorld", WorldModProfile.builder().addEnabledModFile("waystones-26.3.jar").build());
            WorldModProfile.deleteConfigOnly("ConfigCleanWorld");
            byte[] cfgAfter = WebSaves.readFile("/config/world-mods/ConfigCleanWorld.json");
            byte[] saveAfter = WebSaves.readFile("/saves/ConfigCleanWorld/webcraft-world-mods.json");
            check((cfgAfter == null || cfgAfter.length == 0) && saveAfter != null && saveAfter.length > 0,
                "pass3_deleteConfigOnly_clears_config_keeps_save",
                "cfg=" + (cfgAfter == null ? "null" : cfgAfter.length) + " save=" + (saveAfter == null ? "null" : saveAfter.length));
        } catch (Exception ex) {
            check(false, "pass3_deleteConfigOnly_threw", String.valueOf(ex));
        }

        // 18. Pass 4: Upgrading an installed Modpack (6.0 -> 6.1) MUST NOT union-merge obsolete deleted 6.0 JAR filenames!
        {
            List<WebMods.InstalledMod> savedModsSnap = new ArrayList<>(WebMods.MODS);
            List<WebMods.InstalledModpack> savedPacksSnap = new ArrayList<>(WebMods.PACKS);
            try {
                // World was originally created on Fabulously Optimized 6.0 with old JAR filenames
                WebMods.PACKS.clear();
                WebMods.PACKS.add(new WebMods.InstalledModpack(
                    "fo123", "fabulously-optimized", "Fabulously Optimized", "6.0",
                    "Fabulously.Optimized-6.0.mrpack", "26.3", "fabric",
                    Arrays.asList("old-pack-only-1.0.jar", "sodium-fabric-0.5.jar", "zoomify-2.13.jar")));
                WorldModProfile oldPackProf = WorldModProfile.builder()
                    .modpack("fo123", "fabulously-optimized", "Fabulously Optimized", "6.0",
                        Arrays.asList("old-pack-only-1.0.jar", "sodium-fabric-0.5.jar", "zoomify-2.13.jar"))
                    .build();
                WorldModProfile.saveForWorld("UpgradedPackWorld", oldPackProf);

                // Now user upgraded Fabulously Optimized 6.0 -> 6.1 (old JARs deleted, 6.1 JARs installed)
                WebMods.PACKS.clear();
                WebMods.PACKS.add(new WebMods.InstalledModpack(
                    "fo123", "fabulously-optimized", "Fabulously Optimized", "6.1",
                    "Fabulously.Optimized-6.1.mrpack", "26.3", "fabric",
                    Arrays.asList("sodium-fabric-0.6.jar", "zoomify-2.14.jar", "fabric-api-0.115.jar")));
                WorldModProfile.invalidateCache();

                WorldModProfile loaded = WorldModProfile.loadForWorld("UpgradedPackWorld");
                List<String> missAfterUpg = WorldModProfile.getMissingModFiles("UpgradedPackWorld");
                WebMods.TOASTS.clear();
                WorldModProfile.setActiveWorldProfile("UpgradedPackWorld");
                boolean zeroFalseToasts = WebMods.TOASTS.isEmpty();
                WorldModProfile.clearActiveWorldProfile();
                check(missAfterUpg.isEmpty() && zeroFalseToasts,
                    "pass4_modpack_upgrade_zero_false_missing_mods_and_toasts",
                    "missing=" + missAfterUpg + " toasts=" + WebMods.TOASTS);

                String tip = loaded.tooltipText();
                WorldModProfile.LanWorldManifest upgLan = WorldModProfile.buildLanWorldManifest("UpgradedPackWorld");
                List<String> upgLanFiles = new ArrayList<>();
                for (WebMods.LanModEntry e : upgLan.mods) upgLanFiles.add(e.filename);
                check(tip.contains("(6.1)") && tip.contains("3 mods") && !tip.contains("6 mods")
                        && "6.1".equals(upgLan.modpackVersion)
                        && upgLanFiles.size() == 3
                        && !upgLanFiles.contains("old-pack-only-1.0.jar")
                        && upgLanFiles.contains("sodium-fabric-0.6.jar"),
                    "pass4_modpack_upgrade_lan_and_tooltip_use_live_version_and_files",
                    "ver=" + upgLan.modpackVersion + " files=" + upgLanFiles + " tip=" + tip.replace('\n', ' '));

                // When the modpack is NOT installed locally (imported world), MUST still fall back to saved modpackModFiles!
                WebMods.PACKS.clear();
                WorldModProfile.invalidateCache();
                List<String> missWhenUninstalled = WorldModProfile.getMissingModFiles("UpgradedPackWorld");
                check(missWhenUninstalled.contains("old-pack-only-1.0.jar") && missWhenUninstalled.size() >= 1,
                    "pass4_uninstalled_modpack_falls_back_to_saved_files", String.valueOf(missWhenUninstalled));
            } finally {
                WebMods.MODS.clear();
                WebMods.MODS.addAll(savedModsSnap);
                WebMods.PACKS.clear();
                WebMods.PACKS.addAll(savedPacksSnap);
                WorldModProfile.invalidateCache();
            }
        }

        // =========================================================================
        // 13. NEW WORLD DEFAULTS + SERVER MOD DEPENDENCY EXPANSION & TOPO ORDER
        // =========================================================================
        {
            List<WebMods.InstalledMod> savedModsSnap = new ArrayList<>(WebMods.MODS);
            List<WebMods.InstalledModpack> savedPacksSnap = new ArrayList<>(WebMods.PACKS);
            try {
                // 13a. Enabled world mods + enabled client-only mods -> defaults to ONLY enabled world mods
                List<WorldModProfile.ClientModState> st1 = Arrays.asList(
                    new WorldModProfile.ClientModState("BiomesOPlenty-fabric-26.3.jar", "biomesoplenty", true, true, false),
                    new WorldModProfile.ClientModState("TerraBlender-fabric-26.3.jar", "terrablender", true, true, false),
                    new WorldModProfile.ClientModState("GlitchCore-fabric-26.3.jar", "glitchcore", true, true, false),
                    new WorldModProfile.ClientModState("waystones-disabled-26.3.jar", "waystones", false, true, false),
                    new WorldModProfile.ClientModState("xaerominimap-26.3.jar", "xaerominimap", true, true, true),
                    new WorldModProfile.ClientModState("sodium-26.3.jar", "sodium", true, true, true)
                );
                WorldModProfile def1 = WorldModProfile.defaultForNewWorld(st1, Collections.emptyList());
                check(def1.isModded() && !def1.hasModpack()
                        && def1.enabledModFiles().size() == 3
                        && def1.enabledModFiles().contains("BiomesOPlenty-fabric-26.3.jar")
                        && def1.enabledModFiles().contains("TerraBlender-fabric-26.3.jar")
                        && def1.enabledModFiles().contains("GlitchCore-fabric-26.3.jar")
                        && !def1.enabledModFiles().contains("waystones-disabled-26.3.jar")
                        && !def1.enabledModFiles().contains("xaerominimap-26.3.jar")
                        && !def1.enabledModFiles().contains("sodium-26.3.jar")
                        && "Mods: 3".equals(def1.createButtonLabel()),
                    "default_new_world_selects_enabled_world_mods_only",
                    "files=" + def1.enabledModFiles() + " label=" + def1.createButtonLabel());

                // 13b. ONLY client-only mods enabled (or only disabled world mods) -> stays Mods: Off (EMPTY)
                List<WorldModProfile.ClientModState> st2 = Arrays.asList(
                    new WorldModProfile.ClientModState("xaerominimap-26.3.jar", "xaerominimap", true, true, true),
                    new WorldModProfile.ClientModState("zoomify-26.3.jar", "zoomify", true, true, true),
                    new WorldModProfile.ClientModState("BiomesOPlenty-fabric-26.3.jar", "biomesoplenty", false, true, false)
                );
                WorldModProfile def2 = WorldModProfile.defaultForNewWorld(st2, Collections.emptyList());
                check(!def2.isModded() && def2.isEmpty() && "Mods: Off".equals(def2.createButtonLabel()),
                    "default_new_world_stays_off_when_only_client_or_disabled_mods",
                    "label=" + def2.createButtonLabel() + " files=" + def2.enabledModFiles());

                // 13c. Enabled Modpack + extra world mod + stray client-only mod -> selects pack + extra world mod (no stray client-only, no duplicates)
                WebMods.InstalledModpack activePack = new WebMods.InstalledModpack(
                    "bmc", "better-mc", "Better MC", "1.0", "bmc.mrpack", "26.3", "fabric",
                    Arrays.asList("BiomesOPlenty-fabric-26.3.jar", "sodium-26.3.jar"));
                List<WorldModProfile.ClientModState> st3 = Arrays.asList(
                    new WorldModProfile.ClientModState("BiomesOPlenty-fabric-26.3.jar", "biomesoplenty", true, true, false),
                    new WorldModProfile.ClientModState("sodium-26.3.jar", "sodium", true, true, true),
                    new WorldModProfile.ClientModState("waystones-26.3.jar", "waystones", true, true, false),
                    new WorldModProfile.ClientModState("xaerominimap-26.3.jar", "xaerominimap", true, true, true)
                );
                WorldModProfile def3 = WorldModProfile.defaultForNewWorld(st3, Collections.singletonList(activePack));
                check(def3.hasModpack() && "bmc".equals(def3.modpackId())
                        && def3.enabledModFiles().equals(Collections.singletonList("waystones-26.3.jar"))
                        && def3.createButtonLabel().startsWith("Modpack: Better MC (+1)"),
                    "default_new_world_selects_active_modpack_plus_extra_world_mod",
                    "pack=" + def3.modpackId() + " extra=" + def3.enabledModFiles() + " label=" + def3.createButtonLabel());

                // 13d. Partially disabled Modpack -> does NOT re-enable disabled pack mod; selects only individually enabled world mods
                List<WorldModProfile.ClientModState> st4 = Arrays.asList(
                    new WorldModProfile.ClientModState("BiomesOPlenty-fabric-26.3.jar", "biomesoplenty", false, true, false),
                    new WorldModProfile.ClientModState("sodium-26.3.jar", "sodium", true, true, true),
                    new WorldModProfile.ClientModState("waystones-26.3.jar", "waystones", true, true, false)
                );
                WorldModProfile def4 = WorldModProfile.defaultForNewWorld(st4, Collections.singletonList(activePack));
                check(!def4.hasModpack() && def4.enabledModFiles().equals(Collections.singletonList("waystones-26.3.jar")),
                    "default_new_world_partially_disabled_pack_respects_user_toggle",
                    "pack=" + def4.modpackId() + " files=" + def4.enabledModFiles());

                // 13e. Pure-datapack modpack -> selected by default AND included in getAllowedDataPackModFiles
                WebMods.InstalledModpack pureDpPack = new WebMods.InstalledModpack(
                    "dppack", "terralith-pack", "Terralith Pack", "2.0", "tp.mrpack", "26.3", "datapack",
                    Collections.emptyList(), Collections.singletonList("terralith-26.3.zip"));
                WorldModProfile def5 = WorldModProfile.defaultForNewWorld(Collections.emptyList(), Collections.singletonList(pureDpPack));
                WebMods.MODS.clear();
                WebMods.PACKS.clear();
                WebMods.PACKS.add(pureDpPack);
                WorldModProfile.saveForWorld("DpPackWorld", def5);
                List<String> dpAllowed = WorldModProfile.getAllowedDataPackModFiles("DpPackWorld");
                check(def5.hasModpack() && dpAllowed.contains("terralith-26.3.zip"),
                    "pure_datapack_modpack_default_and_allowed_datapacks",
                    "pack=" + def5.modpackId() + " allowed=" + dpAllowed);

                // 13f. getActiveServerModFiles expands transitive required deps AND topologically orders GlitchCore -> TerraBlender -> BiomesOPlenty
                WebMods.MODS.clear();
                WebMods.PACKS.clear();
                ModJarInspector.ModInfo bopInfo = new ModJarInspector.ModInfo();
                bopInfo.id = "biomesoplenty"; bopInfo.name = "Biomes O' Plenty"; bopInfo.environment = "*";
                bopInfo.depends = Arrays.asList("terrablender", "glitchcore");
                ModJarInspector.ModInfo tbInfo = new ModJarInspector.ModInfo();
                tbInfo.id = "terrablender"; tbInfo.name = "TerraBlender"; tbInfo.environment = "*";
                tbInfo.depends = Collections.singletonList("glitchcore");
                ModJarInspector.ModInfo gcInfo = new ModJarInspector.ModInfo();
                gcInfo.id = "glitchcore"; gcInfo.name = "GlitchCore"; gcInfo.environment = "*";
                gcInfo.depends = Collections.emptyList();
                // Insert in reverse alphabetical / worst order: BiomesOPlenty first!
                WebMods.MODS.add(new WebMods.InstalledMod("BiomesOPlenty-fabric-26.3.jar", bopInfo, true));
                WebMods.MODS.add(new WebMods.InstalledMod("TerraBlender-fabric-26.3.jar", tbInfo, true));
                WebMods.MODS.add(new WebMods.InstalledMod("GlitchCore-fabric-26.3.jar", gcInfo, true));

                WorldModProfile bopOnlyProfile = WorldModProfile.builder()
                    .addEnabledModFile("BiomesOPlenty-fabric-26.3.jar")
                    .addEnabledModId("biomesoplenty")
                    .build();
                WorldModProfile.saveForWorld("BopDepOrderWorld", bopOnlyProfile);
                List<String> srvOrder = WorldModProfile.getActiveServerModFiles("BopDepOrderWorld");
                List<String> dpOrder = WorldModProfile.getAllowedDataPackModFiles("BopDepOrderWorld");
                check(srvOrder.equals(Arrays.asList("GlitchCore-fabric-26.3.jar", "TerraBlender-fabric-26.3.jar", "BiomesOPlenty-fabric-26.3.jar"))
                        && dpOrder.contains("GlitchCore-fabric-26.3.jar")
                        && dpOrder.contains("TerraBlender-fabric-26.3.jar")
                        && dpOrder.contains("BiomesOPlenty-fabric-26.3.jar"),
                    "server_mods_expand_required_deps_and_topo_sort",
                    "srv=" + srvOrder + " dp=" + dpOrder);
            } finally {
                WebMods.MODS.clear();
                WebMods.MODS.addAll(savedModsSnap);
                WebMods.PACKS.clear();
                WebMods.PACKS.addAll(savedPacksSnap);
                WorldModProfile.invalidateCache();
            }
        }

        // Verify ZERO persistent apply calls across the ENTIRE suite!
        check(WebMods.persistentApplyCalls == 0, "pass2_zero_persistent_apply_calls_total",
            "persistent=" + WebMods.persistentApplyCalls);

        System.out.println("\nWORLD_MODS_SUMMARY: passed=" + passed + " failed=" + failed);
        if (failed > 0) System.exit(1);
        System.out.println("WORLD_MODS_SELFCHECK_PASS");
    }
}
"""


def main() -> int:
    wmp = JAVA_WEB / "WorldModProfile.java"
    if not wmp.is_file():
        print("[FAIL] WorldModProfile.java not found", file=sys.stderr)
        return 1

    with tempfile.TemporaryDirectory(prefix="world_mods_check_") as td:
        td_p = Path(td)
        src = td_p / "src"
        cls = td_p / "cls"
        src.mkdir()
        cls.mkdir()

        files = []
        for rel, code in STUBS.items():
            p = src / rel
            p.parent.mkdir(parents=True, exist_ok=True)
            p.write_text(code, encoding="utf-8")
            files.append(str(p))

        runner = src / "net" / "minecraft" / "client" / "web" / "WorldModProfileAdversarialTest.java"
        runner.parent.mkdir(parents=True, exist_ok=True)
        runner.write_text(TEST_RUNNER_JAVA, encoding="utf-8")
        files.append(str(runner))
        files.append(str(wmp))

        cp = subprocess.run([str(JAVAC_25), "--release", "17", "-d", str(cls)] + files, capture_output=True, text=True, timeout=60)
        if cp.returncode != 0:
            print("COMPILE FAILED:\n" + cp.stderr + "\n" + cp.stdout, file=sys.stderr)
            return 1

        rp = subprocess.run([str(JAVA_25), "-cp", str(cls), "net.minecraft.client.web.WorldModProfileAdversarialTest"], text=True, timeout=60)
        if rp.returncode != 0:
            return rp.returncode

    # Static pipeline checks covering WebWorlds, WebWorkerLifecycle, and WebWorkerServer
    static_errors = []
    web_worlds = (JAVA_WEB / "WebWorlds.java").read_text(encoding="utf-8")
    if "WorldModProfile.defaultForNewWorld()" not in web_worlds:
        static_errors.append("WebWorlds.java missing WorldModProfile.defaultForNewWorld() in draftProfileOf")
    if "screen.webWorldModsState = source != null ? source : WorldModProfile.empty();" not in web_worlds:
        static_errors.append("WebWorlds.java onRecreateInitHook must preserve Vanilla EMPTY on recreate")

    lifecycle = (JAVA_WEB / "WebWorkerLifecycle.java").read_text(encoding="utf-8")
    idx_active = lifecycle.find("WorldModProfile.setActiveWorldProfile(spec.levelId);")
    idx_collect = lifecycle.find("collectDataPacks(spec);", idx_active if idx_active >= 0 else 0)
    idx_push = lifecycle.find("pushServerSideModsForWorld(spec.levelId);")
    idx_open = lifecycle.find("post(WebLifecycleMsg.encodeOpen(spec));")
    if idx_active < 0 or idx_collect < 0 or idx_collect <= idx_active:
        static_errors.append("WebWorkerLifecycle.requestOpen must run collectDataPacks(spec) AFTER setActiveWorldProfile")
    if idx_push < 0 or idx_open < 0 or idx_push >= idx_open:
        static_errors.append("WebWorkerLifecycle.requestOpen must pushServerSideModsForWorld BEFORE encodeOpen")

    worker_srv = (JAVA_WEB / "WebWorkerServer.java").read_text(encoding="utf-8")
    if "!self.__minecraftEmbeddedWorker" in worker_srv:
        static_errors.append("WebWorkerServer.ensureServerModRuntimeJs still blocks online sharedModuleBootstrap with !self.__minecraftEmbeddedWorker")
    if "!self.__minecraftServerRuntimeSource && /^https?:/i.test(String(self.__minecraftBase))" not in worker_srv:
        static_errors.append("WebWorkerServer.ensureServerModRuntimeJs missing online http(s) importScripts check")
    if "!rt.__bridgeInstalled" not in worker_srv:
        static_errors.append("WebWorkerServer.installServerBridgeJs missing !rt.__bridgeInstalled guard")
    if "res && res.ok !== false && !res.error" not in worker_srv:
        static_errors.append("WebWorkerServer.loadServerModJarJs missing res.ok !== false check")
    open_block_start = worker_srv.find("case WebLifecycleMsg.OPEN:")
    open_block_end = worker_srv.find("case WebLifecycleMsg.STOP:", open_block_start)
    if open_block_start >= 0 and open_block_end > open_block_start:
        if "pendingServerMods = null" in worker_srv[open_block_start:open_block_end]:
            static_errors.append("WebWorkerServer.serve OPEN case must not wipe pendingServerMods sent right before OPEN")

    if static_errors:
        for err in static_errors:
            print(f"[FAIL] static_pipeline_check: {err}", file=sys.stderr)
        return 1
    print("[PASS] static_pipeline_checks (WebWorlds + WebWorkerLifecycle + WebWorkerServer)")
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
