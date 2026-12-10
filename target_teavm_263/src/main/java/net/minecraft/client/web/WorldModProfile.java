// minecraft-web by chiikabu (https://github.com/chiikabu)

package net.minecraft.client.web;

import com.google.gson.JsonArray;
import com.google.gson.JsonElement;
import com.google.gson.JsonObject;
import com.google.gson.JsonParser;
import java.io.File;
import java.io.IOException;
import java.nio.charset.StandardCharsets;
import java.util.ArrayList;
import java.util.Arrays;
import java.util.Collection;
import java.util.Collections;
import java.util.HashMap;
import java.util.HashSet;
import java.util.LinkedHashMap;
import java.util.LinkedHashSet;
import java.util.List;
import java.util.Locale;
import java.util.Map;
import java.util.Set;
import java.util.function.Predicate;
import net.minecraft.client.web.mods.ModJarInspector;
import net.minecraft.client.web.mods.ModrinthClient;
import net.minecraft.client.web.mods.WebMods;

/**
 * Per-world mod and modpack configuration persisted for each singleplayer world.
 *
 * <p>Storage layout:
 * <ul>
 *   <li>{@code /saves/<worldFolder>/webcraft-world-mods.json} (alongside {@code level.dat},
 *       included in world {@code .zip} exports/imports and shadowed across worker IPC via
 *       {@link WebWorlds#SHADOW_FILES}).</li>
 *   <li>{@code /config/world-mods/<encodedFolder>.json} (mirrored under {@code /config} so page-realm
 *       edits survive reloads immediately even in split worker mode where the page disowns
 *       {@code /saves}).</li>
 * </ul>
 *
 * <p><strong>Client-Side-Only Exclusion Rule:</strong> A world is considered <em>Modded</em>
 * ({@link #isModded()}) if and only if:
 * <ol>
 *   <li>An explicit <strong>Modpack</strong> is selected for this world, OR</li>
 *   <li>At least one enabled <strong>non-client-side-only</strong> (common {@code "*"} or
 *       {@code "server"}) mod is selected for this world.</li>
 * </ol>
 * Client-side-only mods (e.g. Xaero's Minimap, Zoomify, AppleSkin, Sodium, Iris, ModMenu,
 * Fullbright) NEVER mark a world as modded and are NEVER included in {@link #buildLanRequiredManifest}
 * unless they are explicitly part of a selected Modpack.
 */
public final class WorldModProfile {
	public static final int SCHEMA_VERSION = 1;
	public static final String FILE_NAME = "webcraft-world-mods.json";
	public static final String CONFIG_DIR = "/config/world-mods";

	public static final WorldModProfile EMPTY = new WorldModProfile(
		"", "", "", "", Collections.emptyList(), Collections.emptyList(), Collections.emptyList(), 0L);

	/**
	 * Fallback set of well-known strictly client-side-only mod IDs / slugs / stems in case a user
	 * manually drops a JAR whose {@code fabric.mod.json} omitted {@code "environment": "client"}
	 * and has no Modrinth {@code server_side: "unsupported"} record.
	 */
	private static final Set<String> KNOWN_CLIENT_ONLY_IDS = Collections.unmodifiableSet(new HashSet<>(Arrays.asList(
		"xaerominimap", "xaerominimapfair", "xaeroworldmap", "xaerosminimap", "xaerosworldmap",
		"xaeros-minimap", "xaero-minimap", "xaeros-worldmap", "xaero-worldmap", "xaeros-world-map",
		"xaeros-fairplay-minimap", "xaerolib", "journeymap", "voxelmap",
		"zoomify", "ok_zoomer", "ok-zoomer", "okzoomer", "wi_zoom", "wi-zoom", "wizoom",
		"logical_zoom", "logical-zoom", "justzoom", "zume",
		"appleskin", "sodium", "sodium-extra", "sodium_extra", "reeses-sodium-options", "reeses_sodium_options",
		"iris", "indium", "modmenu", "mod-menu", "mod_menu",
		"fullbright", "fullbright-ub", "gammautils", "gamma-utils", "boostedbrightness",
		"entityculling", "entity-culling", "immediatelyfast", "immediately-fast",
		"dynamicfps", "dynamic-fps", "dynamic_fps", "moreculling", "more-culling",
		"continuity", "lambdynamiclights", "lambdynlights", "animatica", "citresewn", "optigui",
		"entity_model_features", "entity-model-features", "entity_texture_features", "entity-texture-features",
		"emf", "etf",
		"capes", "cape-provider", "waveycapes", "fabricskyboxes", "fsb-interop", "polytone", "puzzle", "respackopts",
		"visuality", "presencefootsteps", "sound_physics_remastered", "sound-physics-remastered", "eatinganimationid",
		"chat_heads", "chat-heads", "shulkerboxtooltip", "shulker-box-tooltip", "controlify", "controlling",
		"ebe", "enhancedblockentities", "modelgapfix", "modelfix", "fastquit",
		"distanthorizons", "distant-horizons", "distant_horizons", "voxy", "bobby", "farsight",
		"cull-less-leaves", "culllessleaves", "cullleaves", "bettergrass", "bettergrassify", "bettermounthud",
		"betterf3", "better-f3", "notenoughanimations", "3dskinlayers", "skinlayers3d", "firstperson",
		"fallingleaves", "falling-leaves", "blur", "smoothboot", "fpsdisplay", "fadeless",
		"minihud", "litematica", "tweakeroo", "itemscroller", "malilib", "invmove", "held-item-info",
		"detailab", "fabrishot", "fancymenu", "main-menu-credits", "isxander-main-menu-credits",
		"paginatedadvancements", "yosbr", "rrls", "ixeris", "mixintrace", "crash-assistant",
		"freecam", "replaymod", "flashback", "screenshot-to-clipboard"
	)));

	private static final Map<String, WorldModProfile> CACHE = new HashMap<>();
	private static String activeWorldFolder = "";
	private static WorldModProfile activeProfile;
	private static String missingToastShownForWorld = "";
	private static Map<String, Boolean> preSessionModStates;
	private static boolean clientOverrideActive;
	private static final int MAX_IMPORT_PROFILE_BYTES = 256 * 1024;
	private static final long MAX_UPDATED_AT = Long.MAX_VALUE - 1024L;

	private final String modpackId;
	private final String modpackSlug;
	private final String modpackName;
	private final String modpackVersion;
	private final List<String> modpackModFiles;
	private final List<String> enabledModFiles;
	private final List<String> enabledModIds;
	private final long updatedAt;

	private WorldModProfile(
			final String modpackId,
			final String modpackSlug,
			final String modpackName,
			final String modpackVersion,
			final List<String> modpackModFiles,
			final List<String> enabledModFiles,
			final List<String> enabledModIds,
			final long updatedAt) {
		this.modpackId = safeStr(modpackId);
		this.modpackSlug = safeStr(modpackSlug);
		this.modpackName = safeStr(modpackName);
		this.modpackVersion = safeStr(modpackVersion);
		this.modpackModFiles = Collections.unmodifiableList(sanitizeFileList(modpackModFiles));
		this.enabledModFiles = Collections.unmodifiableList(sanitizeFileList(enabledModFiles));
		this.enabledModIds = Collections.unmodifiableList(sanitizeIdList(enabledModIds));
		this.updatedAt = Math.min(Math.max(0L, updatedAt), MAX_UPDATED_AT);
	}

	/** Pure-Java snapshot of one installed client mod for deterministic gating & unit testing. */
	public static final class ClientModState {
		public final String filename;
		public final String modId;
		public final boolean enabled;
		public final boolean toggleable;
		public final boolean clientSideOnly;

		public ClientModState(
				final String filename,
				final String modId,
				final boolean enabled,
				final boolean toggleable,
				final boolean clientSideOnly) {
			this.filename = safeStr(filename);
			this.modId = normalizeModId(modId);
			this.enabled = enabled;
			this.toggleable = toggleable;
			this.clientSideOnly = clientSideOnly;
		}
	}

	/** Compact LAN manifest payload describing a world's required mods and optional modpack. */
	public static final class LanWorldManifest {
		public final boolean modded;
		public final String worldFolder;
		public final String modpackId;
		public final String modpackSlug;
		public final String modpackName;
		public final String modpackVersion;
		public final String badgeText;
		public final List<WebMods.LanModEntry> mods;

		public LanWorldManifest(
				final boolean modded,
				final String worldFolder,
				final String modpackId,
				final String modpackSlug,
				final String modpackName,
				final String modpackVersion,
				final String badgeText,
				final List<WebMods.LanModEntry> mods) {
			this.modded = modded;
			this.worldFolder = safeStr(worldFolder);
			this.modpackId = safeStr(modpackId);
			this.modpackSlug = safeStr(modpackSlug);
			this.modpackName = safeStr(modpackName);
			this.modpackVersion = safeStr(modpackVersion);
			this.badgeText = safeStr(badgeText);
			this.mods = mods == null
				? Collections.emptyList()
				: Collections.unmodifiableList(new ArrayList<>(mods));
		}

		public boolean hasModpack() {
			return !this.modpackId.isEmpty() || !this.modpackName.isEmpty() || !this.modpackSlug.isEmpty();
		}

		public String toJson() {
			StringBuilder sb = new StringBuilder(256);
			sb.append("{\"schemaVersion\":").append(SCHEMA_VERSION)
				.append(",\"modded\":").append(this.modded)
				.append(",\"badgeText\":\"").append(ModJarInspector.escapeJson(this.badgeText)).append('"');
			if (this.hasModpack()) {
				sb.append(",\"modpack\":{")
					.append("\"id\":\"").append(ModJarInspector.escapeJson(this.modpackId)).append('"')
					.append(",\"slug\":\"").append(ModJarInspector.escapeJson(this.modpackSlug)).append('"')
					.append(",\"name\":\"").append(ModJarInspector.escapeJson(this.modpackName)).append('"')
					.append(",\"version\":\"").append(ModJarInspector.escapeJson(this.modpackVersion)).append('"')
					.append('}');
			} else {
				sb.append(",\"modpack\":null");
			}
			sb.append(",\"mods\":[");
			for (int i = 0; i < this.mods.size(); i++) {
				if (i > 0) {
					sb.append(',');
				}
				WebMods.LanModEntry m = this.mods.get(i);
				sb.append('{')
					.append("\"id\":\"").append(ModJarInspector.escapeJson(m.id)).append('"')
					.append(",\"name\":\"").append(ModJarInspector.escapeJson(m.name)).append('"')
					.append(",\"version\":\"").append(ModJarInspector.escapeJson(m.version)).append('"')
					.append(",\"filename\":\"").append(ModJarInspector.escapeJson(m.filename)).append('"')
					.append(",\"sha1\":\"").append(ModJarInspector.escapeJson(m.sha1)).append('"')
					.append(",\"sha512\":\"").append(ModJarInspector.escapeJson(m.sha512)).append('"')
					.append(",\"fileSize\":").append(m.fileSize)
					.append(",\"projectId\":\"").append(ModJarInspector.escapeJson(m.projectId)).append('"')
					.append(",\"versionId\":\"").append(ModJarInspector.escapeJson(m.versionId)).append('"')
					.append(",\"downloadUrl\":\"").append(ModJarInspector.escapeJson(m.downloadUrl)).append('"')
					.append(",\"environment\":\"").append(ModJarInspector.escapeJson(m.environment)).append('"')
					.append(",\"serverSide\":\"").append(ModJarInspector.escapeJson(m.serverSide)).append('"')
					.append(",\"required\":").append(m.required)
					.append(",\"serverOnly\":").append(m.serverOnly)
					.append(",\"clientSideOnly\":").append(m.clientSideOnly)
					.append(",\"clientRequired\":").append(m.clientRequired)
					.append('}');
			}
			sb.append("]}");
			return sb.toString();
		}
	}

	/** Mutable builder for creating or editing a {@link WorldModProfile}. */
	public static final class Builder {
		private String modpackId = "";
		private String modpackSlug = "";
		private String modpackName = "";
		private String modpackVersion = "";
		private final List<String> modpackModFiles = new ArrayList<>();
		private final List<String> enabledModFiles = new ArrayList<>();
		private final List<String> enabledModIds = new ArrayList<>();
		private long updatedAt;

		public Builder() {
		}

		public Builder(final WorldModProfile source) {
			if (source != null) {
				this.modpackId = source.modpackId;
				this.modpackSlug = source.modpackSlug;
				this.modpackName = source.modpackName;
				this.modpackVersion = source.modpackVersion;
				this.modpackModFiles.addAll(source.modpackModFiles);
				this.enabledModFiles.addAll(source.enabledModFiles);
				this.enabledModIds.addAll(source.enabledModIds);
				this.updatedAt = source.updatedAt;
			}
		}

		public Builder modpack(final String id, final String slug, final String name, final String version,
				final Collection<String> modFiles) {
			this.modpackId = safeStr(id);
			this.modpackSlug = safeStr(slug);
			this.modpackName = safeStr(name);
			this.modpackVersion = safeStr(version);
			this.modpackModFiles.clear();
			if (modFiles != null) {
				this.modpackModFiles.addAll(modFiles);
			}
			return this;
		}

		public Builder modpack(final WebMods.InstalledModpack pack) {
			if (pack == null) {
				return clearModpack();
			}
			return modpack(pack.id, pack.slug, pack.name, pack.version, pack.modFiles);
		}

		public Builder clearModpack() {
			this.modpackId = "";
			this.modpackSlug = "";
			this.modpackName = "";
			this.modpackVersion = "";
			this.modpackModFiles.clear();
			return this;
		}

		public Builder enabledModFiles(final Collection<String> files) {
			this.enabledModFiles.clear();
			if (files != null) {
				this.enabledModFiles.addAll(files);
			}
			return this;
		}

		public Builder addEnabledModFile(final String file) {
			String clean = sanitizeFilenameEntry(file);
			if (!clean.isEmpty() && !this.enabledModFiles.contains(clean)) {
				this.enabledModFiles.add(clean);
			}
			return this;
		}

		public Builder enabledModIds(final Collection<String> ids) {
			this.enabledModIds.clear();
			if (ids != null) {
				this.enabledModIds.addAll(ids);
			}
			return this;
		}

		public Builder addEnabledModId(final String modId) {
			String clean = normalizeModId(modId);
			if (!clean.isEmpty() && !this.enabledModIds.contains(clean)) {
				this.enabledModIds.add(clean);
			}
			return this;
		}

		public Builder updatedAt(final long updatedAt) {
			this.updatedAt = Math.min(Math.max(0L, updatedAt), MAX_UPDATED_AT);
			return this;
		}

		public WorldModProfile build() {
			return new WorldModProfile(
				this.modpackId, this.modpackSlug, this.modpackName, this.modpackVersion,
				this.modpackModFiles, this.enabledModFiles, this.enabledModIds, this.updatedAt);
		}
	}

	public static Builder builder() {
		return new Builder();
	}

	public static WorldModProfile empty() {
		return EMPTY;
	}

	/**
	 * Build the default {@link WorldModProfile} for a brand-new singleplayer world from the user's
	 * currently enabled mods / modpacks:
	 * <ul>
	 *   <li>If an installed Modpack is currently enabled (all of its installed toggleable mods are
	 *       enabled, or it has standalone datapacks with none disabled), selects that Modpack plus
	 *       any extra enabled non-client-only world mods outside the pack.</li>
	 *   <li>Otherwise selects all currently enabled non-client-only world-affecting mods.</li>
	 *   <li>Standalone client-side-only mods (e.g. Xaero's Minimap, Zoomify, Sodium, Iris) are
	 *       excluded unless part of an enabled Modpack; if no world-affecting mods or modpacks are
	 *       enabled, returns {@link #EMPTY} ({@code Mods: Off}).</li>
	 * </ul>
	 */
	public static WorldModProfile defaultForNewWorld() {
		List<ClientModState> states = snapshotCurrentClientStates(WebMods.listMods());
		List<WebMods.InstalledModpack> packs = WebMods.listModpacks();
		return defaultForNewWorld(states, packs);
	}

	/** Pure-Java testable overload of {@link #defaultForNewWorld()}. */
	public static WorldModProfile defaultForNewWorld(
			final Collection<ClientModState> installedMods,
			final Collection<WebMods.InstalledModpack> installedModpacks) {
		Map<String, ClientModState> byFileLower = new LinkedHashMap<>();
		if (installedMods != null) {
			for (ClientModState st : installedMods) {
				if (st != null && !st.filename.isEmpty()) {
					byFileLower.put(st.filename.toLowerCase(Locale.ROOT), st);
				}
			}
		}

		WebMods.InstalledModpack chosenPack = null;
		int bestWorldMods = -1;
		int bestEnabledMods = -1;
		if (installedModpacks != null && !installedModpacks.isEmpty()) {
			for (WebMods.InstalledModpack pack : installedModpacks) {
				if (pack == null) {
					continue;
				}
				int installedToggleable = 0;
				int enabledToggleable = 0;
				int enabledWorldMods = 0;
				if (pack.modFiles != null) {
					for (String pf : pack.modFiles) {
						if (pf == null || pf.isEmpty()) {
							continue;
						}
						ClientModState st = byFileLower.get(pf.toLowerCase(Locale.ROOT));
						if (st != null && st.toggleable) {
							installedToggleable++;
							if (st.enabled) {
								enabledToggleable++;
								if (!st.clientSideOnly) {
									enabledWorldMods++;
								}
							}
						}
					}
				}
				boolean hasStandaloneDataPacks = pack.dataPacks != null && !pack.dataPacks.isEmpty();
				boolean packEnabled = (installedToggleable > 0 && enabledToggleable == installedToggleable)
					|| (installedToggleable == 0 && hasStandaloneDataPacks);
				if (!packEnabled) {
					continue;
				}
				if (chosenPack == null
						|| enabledWorldMods > bestWorldMods
						|| (enabledWorldMods == bestWorldMods && enabledToggleable >= bestEnabledMods)) {
					chosenPack = pack;
					bestWorldMods = enabledWorldMods;
					bestEnabledMods = enabledToggleable;
				}
			}
		}

		Builder b = builder();
		Set<String> packFilesLower = new HashSet<>();
		if (chosenPack != null) {
			b.modpack(chosenPack);
			if (chosenPack.modFiles != null) {
				for (String pf : chosenPack.modFiles) {
					if (pf != null && !pf.isEmpty()) {
						packFilesLower.add(pf.toLowerCase(Locale.ROOT));
					}
				}
			}
		}

		boolean anyExtraWorldMod = false;
		if (installedMods != null) {
			for (ClientModState st : installedMods) {
				if (st == null || !st.enabled || !st.toggleable || st.clientSideOnly || st.filename.isEmpty()) {
					continue;
				}
				if (chosenPack != null && packFilesLower.contains(st.filename.toLowerCase(Locale.ROOT))) {
					continue;
				}
				b.addEnabledModFile(st.filename);
				if (!st.modId.isEmpty()) {
					b.addEnabledModId(st.modId);
				}
				anyExtraWorldMod = true;
			}
		}

		if (chosenPack == null && !anyExtraWorldMod) {
			return EMPTY;
		}
		return b.build();
	}

	public Builder toBuilder() {
		return new Builder(this);
	}

	public String modpackId() {
		return this.modpackId;
	}

	public String modpackSlug() {
		return this.modpackSlug;
	}

	public String modpackName() {
		return this.modpackName;
	}

	public String modpackVersion() {
		return this.modpackVersion;
	}

	public List<String> modpackModFiles() {
		return this.modpackModFiles;
	}

	public List<String> enabledModFiles() {
		return this.enabledModFiles;
	}

	public List<String> enabledModIds() {
		return this.enabledModIds;
	}

	public long updatedAt() {
		return this.updatedAt;
	}

	public boolean hasModpack() {
		return !this.modpackId.isEmpty() || !this.modpackName.isEmpty() || !this.modpackSlug.isEmpty();
	}

	public String displayModpackName() {
		if (!this.modpackName.isEmpty()) {
			return this.modpackName;
		}
		if (!this.modpackSlug.isEmpty()) {
			return this.modpackSlug;
		}
		return this.modpackId;
	}

	public boolean isEmpty() {
		return !this.hasModpack() && this.enabledModFiles.isEmpty() && this.enabledModIds.isEmpty();
	}

	/**
	 * Returns true iff this profile marks the world as Modded:
	 * either an explicit Modpack is selected OR &gt;= 1 non-client-side-only world mod is enabled.
	 */
	public boolean isModded() {
		return isModded(WorldModProfile::isClientSideOnlyFile, WorldModProfile::isKnownClientOnlyId);
	}

	/**
	 * Pure-Java testable overload allowing custom client-only predicates without requiring live
	 * {@link WebMods} storage.
	 */
	public boolean isModded(final Predicate<String> clientOnlyFileCheck, final Predicate<String> clientOnlyIdCheck) {
		if (this.hasModpack()) {
			return true;
		}
		return !effectiveWorldModKeys(clientOnlyFileCheck, clientOnlyIdCheck).isEmpty();
	}

	/**
	 * Returns the non-client-side-only enabled world mod filenames (and fallback mod IDs if no
	 * filename list was populated). Client-only mods are ALWAYS filtered out here.
	 */
	public List<String> getEffectiveWorldModFiles() {
		return effectiveWorldModKeys(WorldModProfile::isClientSideOnlyFile, WorldModProfile::isKnownClientOnlyId);
	}

	private List<String> effectiveWorldModKeys(
			final Predicate<String> clientOnlyFileCheck,
			final Predicate<String> clientOnlyIdCheck) {
		List<String> out = new ArrayList<>();
		Set<String> seenLower = new HashSet<>();
		for (String file : this.enabledModFiles) {
			if (clientOnlyFileCheck != null && clientOnlyFileCheck.test(file)) {
				continue;
			}
			String low = file.toLowerCase(Locale.ROOT);
			if (seenLower.add(low)) {
				out.add(file);
			}
		}
		if (out.isEmpty() && !this.enabledModIds.isEmpty()) {
			for (String id : this.enabledModIds) {
				if (clientOnlyIdCheck != null && clientOnlyIdCheck.test(id)) {
					continue;
				}
				String low = id.toLowerCase(Locale.ROOT);
				if (seenLower.add(low)) {
					out.add(id);
				}
			}
		}
		return out;
	}

	/** Count extra enabled non-client-only world mods beyond the selected modpack's mod list. */
	private int extraWorldModCount(
			final Predicate<String> clientOnlyFileCheck,
			final Predicate<String> clientOnlyIdCheck) {
		if (!this.hasModpack()) {
			return effectiveWorldModKeys(clientOnlyFileCheck, clientOnlyIdCheck).size();
		}
		Set<String> packLower = new HashSet<>();
		for (String f : this.modpackModFiles) {
			packLower.add(f.toLowerCase(Locale.ROOT));
		}
		int extra = 0;
		for (String f : effectiveWorldModKeys(clientOnlyFileCheck, clientOnlyIdCheck)) {
			if (!packLower.contains(f.toLowerCase(Locale.ROOT))) {
				extra++;
			}
		}
		return extra;
	}

	/**
	 * Concise world-list badge text: {@code ""} for vanilla or client-only-mod worlds,
	 * {@code "[Modpack: <name>]"} when a modpack is selected, or {@code "[Modded · N mods]"}.
	 */
	public String badgeText() {
		return badgeText(WorldModProfile::isClientSideOnlyFile, WorldModProfile::isKnownClientOnlyId);
	}

	public String badgeText(final Predicate<String> clientOnlyFileCheck, final Predicate<String> clientOnlyIdCheck) {
		if (!isModded(clientOnlyFileCheck, clientOnlyIdCheck)) {
			return "";
		}
		if (this.hasModpack()) {
			int extra = extraWorldModCount(clientOnlyFileCheck, clientOnlyIdCheck);
			String name = truncate(displayModpackName(), extra > 0 ? 14 : 18);
			if (extra > 0) {
				return "[Modpack: " + name + " +" + extra + "]";
			}
			return "[Modpack: " + name + "]";
		}
		int count = effectiveWorldModKeys(clientOnlyFileCheck, clientOnlyIdCheck).size();
		if (count <= 0) {
			return "[Modded]";
		}
		return count == 1 ? "[Modded · 1 mod]" : "[Modded · " + count + " mods]";
	}

	/** Label shown on the "Mods" button in {@code CreateWorldScreen}. */
	public String createButtonLabel() {
		if (!this.isModded()) {
			return "Mods: Off";
		}
		if (this.hasModpack()) {
			int extra = extraWorldModCount(WorldModProfile::isClientSideOnlyFile, WorldModProfile::isKnownClientOnlyId);
			String name = truncate(displayModpackName(), extra > 0 ? 15 : 20);
			return extra > 0 ? "Modpack: " + name + " (+" + extra + ")" : "Modpack: " + name;
		}
		int count = this.getEffectiveWorldModFiles().size();
		return "Mods: " + count;
	}

	/** Concise hover tooltip text for a world badge or Create World Mods button. */
	public String tooltipText() {
		if (!this.isModded()) {
			return "No world mods enabled.";
		}
		StringBuilder sb = new StringBuilder();
		if (this.hasModpack()) {
			WebMods.InstalledModpack livePack = resolveInstalledModpack(this);
			String ver = (livePack != null && livePack.version != null && !livePack.version.isEmpty())
				? livePack.version
				: this.modpackVersion;
			sb.append("Modpack: ").append(displayModpackName());
			if (!ver.isEmpty()) {
				sb.append(" (").append(ver).append(')');
			}
			int packCount = resolveModpackFiles(this).size();
			if (packCount > 0) {
				sb.append(" - ").append(packCount).append(packCount == 1 ? " mod" : " mods");
			}
		}
		List<String> effective = this.getEffectiveWorldModFiles();
		Set<String> packLower = new HashSet<>();
		if (this.hasModpack()) {
			for (String pf : resolveModpackFiles(this)) {
				packLower.add(pf.toLowerCase(Locale.ROOT));
			}
		}
		List<String> extras = new ArrayList<>();
		for (String f : effective) {
			if (!packLower.contains(f.toLowerCase(Locale.ROOT))) {
				extras.add(f);
			}
		}
		if (!extras.isEmpty()) {
			if (sb.length() > 0) {
				sb.append('\n');
			}
			sb.append(this.hasModpack() ? "Extra world mods (" : "World mods (")
				.append(extras.size()).append("): ");
			int shown = Math.min(extras.size(), 5);
			for (int i = 0; i < shown; i++) {
				if (i > 0) {
					sb.append(", ");
				}
				sb.append(friendlyNameForFile(extras.get(i)));
			}
			if (extras.size() > shown) {
				sb.append(" +").append(extras.size() - shown).append(" more");
			}
		}
		return sb.toString();
	}

	/** Serialize this profile to deterministic JSON suitable for {@code webcraft-world-mods.json}. */
	public String toJson() {
		StringBuilder sb = new StringBuilder(192);
		sb.append("{\"schemaVersion\":").append(SCHEMA_VERSION)
			.append(",\"updatedAt\":").append(this.updatedAt)
			.append(",\"modpackId\":\"").append(ModJarInspector.escapeJson(this.modpackId)).append('"')
			.append(",\"modpackSlug\":\"").append(ModJarInspector.escapeJson(this.modpackSlug)).append('"')
			.append(",\"modpackName\":\"").append(ModJarInspector.escapeJson(this.modpackName)).append('"')
			.append(",\"modpackVersion\":\"").append(ModJarInspector.escapeJson(this.modpackVersion)).append('"')
			.append(",\"modpackModFiles\":");
		appendJsonStringArray(sb, this.modpackModFiles);
		sb.append(",\"enabledModFiles\":");
		appendJsonStringArray(sb, this.enabledModFiles);
		sb.append(",\"enabledModIds\":");
		appendJsonStringArray(sb, this.enabledModIds);
		sb.append('}');
		return sb.toString();
	}

	/** Parse a {@link WorldModProfile} from JSON text; returns {@link #EMPTY} on invalid/empty input. */
	public static WorldModProfile fromJson(final String json) {
		if (json == null || json.trim().isEmpty() || json.length() > MAX_IMPORT_PROFILE_BYTES) {
			return EMPTY;
		}
		try {
			JsonElement rootEl = JsonParser.parseString(json);
			if (rootEl == null || !rootEl.isJsonObject()) {
				return EMPTY;
			}
			JsonObject obj = rootEl.getAsJsonObject();
			return new WorldModProfile(
				readString(obj, "modpackId"),
				readString(obj, "modpackSlug"),
				readString(obj, "modpackName"),
				readString(obj, "modpackVersion"),
				readStringArray(obj, "modpackModFiles"),
				readStringArray(obj, "enabledModFiles"),
				readStringArray(obj, "enabledModIds"),
				readLong(obj, "updatedAt"));
		} catch (Throwable ignored) {
			return EMPTY;
		}
	}

	/**
	 * Validate and sanitize raw {@code webcraft-world-mods.json} bytes from an imported world
	 * archive: enforces size cap, strips traversal/client-only stray entries, preserves modpack
	 * metadata, and returns clean UTF-8 JSON bytes (or {@code null} if invalid/empty).
	 */
	public static byte[] sanitizeImportedJson(final byte[] raw) {
		if (raw == null || raw.length == 0 || raw.length > MAX_IMPORT_PROFILE_BYTES) {
			return null;
		}
		WorldModProfile parsed = fromJson(new String(raw, StandardCharsets.UTF_8));
		if (parsed.isEmpty()) {
			return null;
		}
		List<String> cleanFiles = new ArrayList<>();
		Set<String> seenFiles = new HashSet<>();
		for (String f : parsed.enabledModFiles) {
			if (isKnownClientOnlyFilename(f)) {
				continue;
			}
			if (seenFiles.add(f.toLowerCase(Locale.ROOT))) {
				cleanFiles.add(f);
			}
		}
		List<String> cleanIds = new ArrayList<>();
		Set<String> seenIds = new HashSet<>();
		for (String id : parsed.enabledModIds) {
			if (isKnownClientOnlyId(id)) {
				continue;
			}
			if (seenIds.add(id)) {
				cleanIds.add(id);
			}
		}
		if (!parsed.hasModpack() && cleanFiles.isEmpty() && cleanIds.isEmpty()) {
			return null;
		}
		long now = System.currentTimeMillis();
		long stamp = parsed.updatedAt > 0L ? Math.min(parsed.updatedAt, now) : now;
		WorldModProfile clean = new WorldModProfile(
			parsed.modpackId, parsed.modpackSlug, parsed.modpackName, parsed.modpackVersion,
			parsed.modpackModFiles, cleanFiles, cleanIds, stamp);
		return clean.toJson().getBytes(StandardCharsets.UTF_8);
	}

	// =========================================================================
	// Client-Side-Only Classification
	// =========================================================================

	/**
	 * Returns true if {@code mod} is strictly client-side-only and must NEVER mark a world or LAN
	 * host as modded on its own.
	 */
	public static boolean isClientSideOnly(final WebMods.InstalledMod mod) {
		if (mod == null) {
			return true;
		}
		if (WebMods.isClientSideOnly(mod)) {
			return true;
		}
		ModJarInspector.ModInfo info = mod.info;
		String id = info == null ? "" : info.id;
		if (ModrinthClient.isModrinthServerUnsupported(mod.file, id)) {
			return true;
		}
		String env = info == null ? "*" : info.environment;
		int dataCount = info == null ? 0 : info.dataFileCount;
		List<String> eps = info == null ? Collections.emptyList() : info.entrypoints;
		String serverSide = ModrinthClient.getTrackedServerSide(mod.file);
		return classifyClientSideOnly(env, serverSide, id, mod.file, dataCount, eps);
	}

	/** Returns true if the installed or referenced mod filename is client-side-only. */
	public static boolean isClientSideOnlyFile(final String filename) {
		String clean = sanitizeFilenameEntry(filename);
		if (clean.isEmpty()) {
			return true;
		}
		WebMods.InstalledMod installed = findInstalledByFilename(clean);
		if (installed != null) {
			return isClientSideOnly(installed);
		}
		if (WebMods.isClientSideOnly(clean)) {
			return true;
		}
		if (ModrinthClient.isModrinthServerUnsupported(clean, "")) {
			return true;
		}
		return isKnownClientOnlyFilename(clean);
	}

	/**
	 * Pure-Java client-side-only classification rule (consulted by runtime helpers and unit tests).
	 */
	public static boolean classifyClientSideOnly(
			final String environment,
			final String modrinthServerSide,
			final String modId,
			final String filename,
			final int dataFileCount,
			final List<String> entrypoints) {
		String env = environment == null ? "" : environment.trim().toLowerCase(Locale.ROOT);
		String srv = modrinthServerSide == null ? "" : modrinthServerSide.trim().toLowerCase(Locale.ROOT);
		if ("client".equals(env)) {
			return true;
		}
		if ("unsupported".equals(srv)) {
			return true;
		}
		if ("server".equals(env) || "required".equals(srv)) {
			return false;
		}
		if (isKnownClientOnlyId(modId) || isKnownClientOnlyFilename(filename)) {
			return true;
		}
		if (dataFileCount <= 0 && entrypoints != null && !entrypoints.isEmpty()) {
			boolean hasClientEp = false;
			boolean hasMainOrServerEp = false;
			for (String ep : entrypoints) {
				if (ep == null) {
					continue;
				}
				String low = ep.trim().toLowerCase(Locale.ROOT);
				if (low.startsWith("client:") || low.startsWith("modmenu:") || low.startsWith("client_init:")
						|| low.startsWith("yumi:client_init:") || "client".equals(low) || "modmenu".equals(low)) {
					hasClientEp = true;
				} else if (low.startsWith("main:") || low.startsWith("server:") || low.startsWith("init:")
						|| low.startsWith("dedicated_server:") || low.startsWith("yumi:init:")
						|| low.startsWith("yumi:dedicated_server:") || "main".equals(low) || "server".equals(low)) {
					hasMainOrServerEp = true;
				}
			}
			if (hasClientEp && !hasMainOrServerEp) {
				return true;
			}
		}
		return false;
	}

	public static boolean isKnownClientOnlyId(final String modId) {
		String norm = normalizeModId(modId);
		if (norm.isEmpty()) {
			return false;
		}
		return KNOWN_CLIENT_ONLY_IDS.contains(norm)
			|| KNOWN_CLIENT_ONLY_IDS.contains(norm.replace('_', '-'))
			|| KNOWN_CLIENT_ONLY_IDS.contains(norm.replace('-', '_'));
	}

	private static boolean isKnownClientOnlyFilename(final String filename) {
		if (filename == null || filename.isEmpty()) {
			return false;
		}
		String low = filename.toLowerCase(Locale.ROOT);
		if (low.endsWith(".jar")) {
			low = low.substring(0, low.length() - 4);
		} else if (low.endsWith(".mcmod.zip")) {
			low = low.substring(0, low.length() - 10);
		} else if (low.endsWith(".zip")) {
			low = low.substring(0, low.length() - 4);
		} else if (low.endsWith(".js") || low.endsWith(".mjs")) {
			// Standalone client JS scripts without explicit server descriptor are client-side.
			return true;
		}
		if (KNOWN_CLIENT_ONLY_IDS.contains(low)) {
			return true;
		}
		String compact = low.replace('_', '-').replace(' ', '-');
		for (String known : KNOWN_CLIENT_ONLY_IDS) {
			String k = known.replace('_', '-');
			if (compact.equals(k) || compact.startsWith(k + "-") || compact.startsWith(k + "+")
					|| compact.startsWith(k + "_") || compact.startsWith(k + ".")
					|| matchesNormalizedStem(compact, k)) {
				return true;
			}
		}
		return false;
	}

	private static boolean matchesNormalizedStem(final String compact, final String known) {
		int kLen = 0;
		for (int i = 0; i < known.length(); i++) {
			char c = known.charAt(i);
			if (c != '-' && c != '_' && c != '.' && c != ' ') {
				kLen++;
			}
		}
		if (kLen < 5) {
			return false;
		}
		int ci = 0;
		int ki = 0;
		boolean matchedAny = false;
		while (ki < known.length()) {
			char kc = known.charAt(ki);
			if (kc == '-' || kc == '_' || kc == '.' || kc == ' ') {
				ki++;
				continue;
			}
			if (matchedAny) {
				while (ci < compact.length()) {
					char cc = compact.charAt(ci);
					if (cc == '-' || cc == '_' || cc == '.' || cc == ' ') {
						ci++;
					} else {
						break;
					}
				}
			}
			if (ci >= compact.length() || compact.charAt(ci) != kc) {
				return false;
			}
			ci++;
			ki++;
			matchedAny = true;
		}
		if (ci == compact.length()) {
			return true;
		}
		char next = compact.charAt(ci);
		return next == '-' || next == '+' || next == '_' || next == '.' || next == ' ';
	}

	/**
	 * Returns true if a mod filename (e.g. {@code waystones-26.3.0.jar} or {@code Farmers_Delight_1.2.jar})
	 * matches {@code modId} on a clean stem/separator boundary (used for version-upgrade resolution).
	 */
	public static boolean filenameMatchesModId(final String filename, final String modId) {
		if (filename == null || filename.isEmpty() || modId == null || modId.isEmpty()) {
			return false;
		}
		String low = filename.trim().toLowerCase(Locale.ROOT);
		if (low.endsWith(".jar")) {
			low = low.substring(0, low.length() - 4);
		} else if (low.endsWith(".mcmod.zip")) {
			low = low.substring(0, low.length() - 10);
		} else if (low.endsWith(".zip")) {
			low = low.substring(0, low.length() - 4);
		}
		String id = normalizeModId(modId).replace('_', '-').replace(' ', '-');
		if (id.isEmpty()) {
			return false;
		}
		String compact = low.replace('_', '-').replace(' ', '-');
		return compact.equals(id) || compact.startsWith(id + "-") || compact.startsWith(id + "+")
			|| compact.startsWith(id + ".") || matchesNormalizedStem(compact, id);
	}

	// =========================================================================
	// Per-World Storage & Cache APIs
	// =========================================================================

	public static boolean isValidWorldFolder(final String worldFolder) {
		return worldFolder != null && !worldFolder.isEmpty() && !worldFolder.startsWith(".")
			&& worldFolder.indexOf('/') < 0 && worldFolder.indexOf('\\') < 0
			&& !worldFolder.contains("..");
	}

	public static WorldModProfile loadForWorld(final String worldFolder) {
		if (!isValidWorldFolder(worldFolder)) {
			return EMPTY;
		}
		WorldModProfile cached = CACHE.get(worldFolder);
		if (cached != null) {
			return cached;
		}
		WorldModProfile fromConfig = readProfileAt(configPath(worldFolder));
		WorldModProfile fromSave = readProfileAt(savePath(worldFolder));
		WorldModProfile chosen;
		if (fromConfig == null && fromSave == null) {
			chosen = EMPTY;
		} else if (fromConfig == null) {
			chosen = fromSave;
		} else if (fromSave == null) {
			chosen = fromConfig;
		} else {
			chosen = fromSave.updatedAt > fromConfig.updatedAt ? fromSave : fromConfig;
		}
		CACHE.put(worldFolder, chosen);
		return chosen;
	}

	public static boolean saveForWorld(final String worldFolder, final WorldModProfile rawProfile) {
		if (!isValidWorldFolder(worldFolder)) {
			return false;
		}
		WorldModProfile existingSave = readProfileAt(savePath(worldFolder));
		WorldModProfile existingConfig = readProfileAt(configPath(worldFolder));
		long maxExisting = Math.max(
			existingSave == null ? 0L : existingSave.updatedAt,
			existingConfig == null ? 0L : existingConfig.updatedAt);
		long stamp = Math.min(Math.max(System.currentTimeMillis(), maxExisting + 1L), MAX_UPDATED_AT);
		WorldModProfile sanitized = sanitizeForSave(rawProfile, stamp);
		if (sanitized.isEmpty()) {
			boolean hadExisting = existingSave != null || existingConfig != null
				|| WebSaves.readFile(savePath(worldFolder)) != null
				|| WebSaves.readFile(configPath(worldFolder)) != null;
			deleteFileQuietly(savePath(worldFolder));
			WorldModProfile cleared = EMPTY;
			if (hadExisting && !WebWorkerTransport.inWorker()) {
				// Persist an explicit empty tombstone with a strictly newer timestamp so a shadowed
				// worker copy (e.g. from an imported modded world zip) cannot resurrect after reload.
				cleared = new WorldModProfile(
					"", "", "", "", Collections.emptyList(), Collections.emptyList(), Collections.emptyList(),
					stamp);
				try {
					WebSaves.writeFile(configPath(worldFolder), cleared.toJson().getBytes(StandardCharsets.UTF_8));
				} catch (IOException ignored) {
				}
			} else {
				deleteFileQuietly(configPath(worldFolder));
			}
			CACHE.put(worldFolder, cleared);
			if (worldFolder.equals(activeWorldFolder)) {
				activeProfile = cleared;
			}
			WebSaves.flush();
			return true;
		}
		CACHE.put(worldFolder, sanitized);
		if (worldFolder.equals(activeWorldFolder)) {
			activeProfile = sanitized;
		}
		byte[] bytes = sanitized.toJson().getBytes(StandardCharsets.UTF_8);
		boolean ok = false;
		if (!WebWorkerTransport.inWorker()) {
			try {
				WebSaves.writeFile(configPath(worldFolder), bytes);
				ok = true;
			} catch (IOException e) {
				System.out.println("[world-mods] failed to save config profile for " + worldFolder + ": " + e);
			}
		}
		try {
			WebSaves.writeFile(savePath(worldFolder), bytes);
			ok = true;
		} catch (IOException e) {
			System.out.println("[world-mods] failed to save world dir profile for " + worldFolder + ": " + e);
		}
		WebSaves.flush();
		return ok;
	}

	/**
	 * Helper for the integrated server worker to mirror a world's JSON profile into
	 * {@code /saves/<worldFolder>/webcraft-world-mods.json} so {@code .zip} exports carry it.
	 */
	public static void writeWorkerSaveFile(final String worldFolder, final String json) {
		if (!isValidWorldFolder(worldFolder)) {
			return;
		}
		if (json == null || json.trim().isEmpty()) {
			deleteFileQuietly(savePath(worldFolder));
			CACHE.remove(worldFolder);
			return;
		}
		try {
			WebSaves.writeFile(savePath(worldFolder), json.getBytes(StandardCharsets.UTF_8));
			CACHE.put(worldFolder, fromJson(json));
		} catch (IOException e) {
			System.out.println("[world-mods] worker could not write profile for " + worldFolder + ": " + e);
		}
	}

	/** Raw JSON for {@code worldFolder}, or {@code ""} if vanilla/empty. */
	public static String serializeForWorld(final String worldFolder) {
		WorldModProfile p = loadForWorld(worldFolder);
		return p.isModded() ? p.toJson() : "";
	}

	public static void deleteForWorld(final String worldFolder) {
		if (!isValidWorldFolder(worldFolder)) {
			return;
		}
		CACHE.remove(worldFolder);
		if (worldFolder.equals(activeWorldFolder)) {
			activeWorldFolder = "";
			activeProfile = null;
		}
		if (worldFolder.equals(missingToastShownForWorld)) {
			missingToastShownForWorld = "";
		}
		deleteFileQuietly(configPath(worldFolder));
		deleteFileQuietly(savePath(worldFolder));
		WebSaves.flush();
	}

	/**
	 * Remove any orphaned page-realm {@code /config/world-mods/<world>.json} file (e.g. before
	 * importing a fresh world archive or when worker stale-world cleanup removes a deleted world).
	 */
	static void deleteConfigOnly(final String worldFolder) {
		if (!isValidWorldFolder(worldFolder) || WebWorkerTransport.inWorker()) {
			return;
		}
		CACHE.remove(worldFolder);
		if (worldFolder.equals(missingToastShownForWorld)) {
			missingToastShownForWorld = "";
		}
		deleteFileQuietly(configPath(worldFolder));
	}

	public static void invalidateCache() {
		CACHE.clear();
		if (!activeWorldFolder.isEmpty()) {
			activeProfile = loadForWorld(activeWorldFolder);
		}
	}

	public static void invalidateWorld(final String worldFolder) {
		if (worldFolder == null) {
			return;
		}
		CACHE.remove(worldFolder);
		if (worldFolder.equals(activeWorldFolder)) {
			activeProfile = loadForWorld(worldFolder);
		}
	}

	// =========================================================================
	// Active World Profile APIs (for OpenToLanScreen / LanServers / Server Worker)
	// =========================================================================

	public static WorldModProfile getActiveWorldProfile() {
		if (activeProfile == null) {
			String liveId = WebWorkerLifecycle.currentWorldId();
			if (isValidWorldFolder(liveId)) {
				activeWorldFolder = liveId;
				activeProfile = loadForWorld(liveId);
			}
		}
		return activeProfile;
	}

	public static String getActiveWorldFolder() {
		if (activeWorldFolder.isEmpty()) {
			String liveId = WebWorkerLifecycle.currentWorldId();
			if (isValidWorldFolder(liveId)) {
				return liveId;
			}
		}
		return activeWorldFolder;
	}

	public static WorldModProfile setActiveWorldProfile(final String worldFolder) {
		if (!isValidWorldFolder(worldFolder)) {
			clearActiveWorldProfile();
			return EMPTY;
		}
		activeWorldFolder = worldFolder;
		activeProfile = loadForWorld(worldFolder);
		applyClientModsForWorld(worldFolder);
		return activeProfile;
	}

	public static void clearActiveWorldProfile() {
		activeWorldFolder = "";
		activeProfile = null;
		missingToastShownForWorld = "";
		restoreClientModsAfterWorld();
	}

	/**
	 * Pure-Java planner computing exact client {@code WebMods} enable/disable changes needed to
	 * enforce {@code profile} during a world session:
	 * <ul>
	 *   <li>Personal client-side-only mods are NEVER touched unless explicitly part of a selected
	 *       Modpack (in which case they are ensured enabled).</li>
	 *   <li>Non-client-only world/server mods belonging to {@code profile} are enabled; all other
	 *       non-client-only mods are temporarily disabled for the session.</li>
	 * </ul>
	 */
	public static Map<String, Boolean> planClientModChanges(
			final WorldModProfile profile,
			final Collection<ClientModState> installedMods,
			final Collection<String> resolvedModpackFiles) {
		Map<String, Boolean> delta = new LinkedHashMap<>();
		if (installedMods == null || installedMods.isEmpty()) {
			return delta;
		}
		WorldModProfile p = profile == null ? EMPTY : profile;
		Set<String> packFilesLower = new HashSet<>();
		if (p.hasModpack()) {
			Collection<String> src = (resolvedModpackFiles != null && !resolvedModpackFiles.isEmpty())
				? resolvedModpackFiles
				: p.modpackModFiles;
			for (String pf : src) {
				if (pf != null && !pf.isEmpty()) {
					packFilesLower.add(pf.toLowerCase(Locale.ROOT));
				}
			}
		}
		Set<String> worldFilesLower = new HashSet<>();
		for (String wf : p.enabledModFiles) {
			worldFilesLower.add(wf.toLowerCase(Locale.ROOT));
		}
		Set<String> worldIdsLower = new HashSet<>();
		for (String wid : p.enabledModIds) {
			worldIdsLower.add(wid.toLowerCase(Locale.ROOT));
		}

		for (ClientModState mod : installedMods) {
			if (mod == null || !mod.toggleable || mod.filename.isEmpty()) {
				continue;
			}
			String fnLow = mod.filename.toLowerCase(Locale.ROOT);
			if (mod.clientSideOnly) {
				if (p.hasModpack() && packFilesLower.contains(fnLow) && !mod.enabled) {
					delta.put(mod.filename, Boolean.TRUE);
				}
				continue;
			}
			boolean wanted = (p.hasModpack() && packFilesLower.contains(fnLow))
				|| worldFilesLower.contains(fnLow)
				|| (!mod.modId.isEmpty() && worldIdsLower.contains(mod.modId));
			if (wanted != mod.enabled) {
				delta.put(mod.filename, Boolean.valueOf(wanted));
			}
		}
		return delta;
	}

	/**
	 * Plan the reverse delta to restore global client mod enabled states after leaving a world or
	 * LAN session.
	 */
	public static Map<String, Boolean> planClientModRestore(
			final Map<String, Boolean> savedGlobalStates,
			final Collection<ClientModState> currentMods) {
		Map<String, Boolean> delta = new LinkedHashMap<>();
		if (savedGlobalStates == null || savedGlobalStates.isEmpty() || currentMods == null) {
			return delta;
		}
		for (ClientModState mod : currentMods) {
			if (mod == null || !mod.toggleable || mod.filename.isEmpty()) {
				continue;
			}
			Boolean orig = savedGlobalStates.get(mod.filename);
			if (orig != null && orig.booleanValue() != mod.enabled) {
				delta.put(mod.filename, orig);
			}
		}
		return delta;
	}

	/**
	 * Enforce {@code worldFolder}'s mod selection on the page-realm client mod runtime in ONE
	 * atomic batch, snapshotting global mod states so {@link #restoreClientModsAfterWorld()} puts
	 * everything back cleanly on exit. Also warns via toast if any world mods are missing locally.
	 */
	public static void applyClientModsForWorld(final String worldFolder) {
		if (WebWorkerTransport.inWorker() || !isValidWorldFolder(worldFolder)) {
			return;
		}
		WorldModProfile profile = loadForWorld(worldFolder);
		List<WebMods.InstalledMod> installed = WebMods.listMods();
		List<ClientModState> states = snapshotCurrentClientStates(installed);
		List<String> packFiles = resolveModpackFiles(profile);
		Map<String, Boolean> delta = planClientModChanges(profile, states, packFiles);
		applyClientModDeltaWithSnapshot(states, delta, "world '" + worldFolder + "'");

		List<String> missing = getMissingModFiles(worldFolder);
		if (!missing.isEmpty() && !worldFolder.equals(missingToastShownForWorld)) {
			missingToastShownForWorld = worldFolder;
			StringBuilder detail = new StringBuilder();
			int shown = Math.min(missing.size(), 3);
			for (int i = 0; i < shown; i++) {
				if (i > 0) {
					detail.append(", ");
				}
				detail.append(missing.get(i));
			}
			if (missing.size() > shown) {
				detail.append(" +").append(missing.size() - shown).append(" more");
			}
			WebMods.toast("Missing world mods (" + missing.size() + ")", detail.toString());
		}
	}

	/**
	 * Reusable temporary client-mod gating helper (shared by singleplayer worlds and Terraria-style
	 * LAN guest sessions): disables extra non-client-only mods not in {@code allowedFilenames},
	 * enables installed non-client-only mods in {@code allowedFilenames}, NEVER touches personal
	 * client-only mods, and snapshots prior global states once for {@link #restoreClientModOverride()}.
	 */
	public static void applyClientModOverride(final Collection<String> allowedFilenames) {
		applyClientModOverride(allowedFilenames, null);
	}

	/**
	 * Two-argument overload supporting explicit Modpack files ({@code allowedPackFiles}) whose
	 * bundled client mods should also be ensured enabled while leaving stray personal client-only
	 * mods untouched.
	 */
	public static void applyClientModOverride(
			final Collection<String> allowedWorldFiles,
			final Collection<String> allowedPackFiles) {
		if (WebWorkerTransport.inWorker()) {
			return;
		}
		Builder b = builder();
		if (allowedPackFiles != null && !allowedPackFiles.isEmpty()) {
			b.modpack("override", "override", "LAN Session", "", allowedPackFiles);
		}
		if (allowedWorldFiles != null) {
			b.enabledModFiles(allowedWorldFiles);
		}
		WorldModProfile synthetic = b.build();
		List<ClientModState> states = snapshotCurrentClientStates(WebMods.listMods());
		Map<String, Boolean> delta = planClientModChanges(synthetic, states, allowedPackFiles);
		applyClientModDeltaWithSnapshot(states, delta, "session override");
	}

	/**
	 * Preview currently enabled local non-client-only mods that are NOT in {@code allowedFilenames}
	 * (useful for displaying conflicting local world mods before temporarily disabling them on LAN).
	 */
	public static List<String> findConflictingLocalWorldMods(final Collection<String> allowedFilenames) {
		Set<String> allowedLower = new HashSet<>();
		if (allowedFilenames != null) {
			for (String f : allowedFilenames) {
				if (f != null && !f.isEmpty()) {
					allowedLower.add(f.toLowerCase(Locale.ROOT));
				}
			}
		}
		List<String> conflicts = new ArrayList<>();
		for (WebMods.InstalledMod mod : WebMods.listMods()) {
			if (mod == null || !mod.enabled || !mod.isToggleable() || isClientSideOnly(mod)) {
				continue;
			}
			if (!allowedLower.contains(mod.file.toLowerCase(Locale.ROOT))) {
				conflicts.add(mod.file);
			}
		}
		return conflicts;
	}

	/** Restore global client mod states snapshotted before entering a world or LAN session. */
	public static void restoreClientModsAfterWorld() {
		restoreClientModOverride();
	}

	public static void restoreClientModOverride() {
		if (WebWorkerTransport.inWorker() || !clientOverrideActive) {
			return;
		}
		Map<String, Boolean> saved = preSessionModStates;
		preSessionModStates = null;
		clientOverrideActive = false;
		if (saved == null || saved.isEmpty()) {
			return;
		}
		List<ClientModState> current = snapshotCurrentClientStates(WebMods.listMods());
		Map<String, Boolean> restore = planClientModRestore(saved, current);
		if (!restore.isEmpty()) {
			try {
				int changed = WebMods.applyEnabledChangesTransient(restore);
				System.out.println("[world-mods] restored " + changed + " global client mod state(s) after world exit");
			} catch (Throwable e) {
				System.out.println("[world-mods] failed to restore global client mods: " + e);
			}
		}
	}

	public static boolean hasActiveClientModOverride() {
		return clientOverrideActive;
	}

	private static List<ClientModState> snapshotCurrentClientStates(final List<WebMods.InstalledMod> installed) {
		if (installed == null || installed.isEmpty()) {
			return Collections.emptyList();
		}
		List<ClientModState> out = new ArrayList<>(installed.size());
		for (WebMods.InstalledMod mod : installed) {
			if (mod == null || mod.file == null || mod.file.isEmpty()) {
				continue;
			}
			String id = mod.info != null ? mod.info.id : "";
			out.add(new ClientModState(mod.file, id, mod.enabled, mod.isToggleable(), isClientSideOnly(mod)));
		}
		return out;
	}

	private static void applyClientModDeltaWithSnapshot(
			final List<ClientModState> currentStates,
			final Map<String, Boolean> delta,
			final String reason) {
		if (delta == null || delta.isEmpty()) {
			return;
		}
		if (!clientOverrideActive) {
			Map<String, Boolean> snap = new LinkedHashMap<>();
			for (ClientModState st : currentStates) {
				if (st.toggleable && !st.filename.isEmpty()) {
					snap.put(st.filename, Boolean.valueOf(st.enabled));
				}
			}
			preSessionModStates = snap;
			clientOverrideActive = true;
		}
		try {
			int changed = WebMods.applyEnabledChangesTransient(delta);
			System.out.println("[world-mods] applied " + changed + " per-world client mod toggle(s) for " + reason);
		} catch (Throwable e) {
			System.out.println("[world-mods] failed applying per-world client mods for " + reason + ": " + e);
		}
	}

	/**
	 * Returns mod filenames referenced by {@code worldFolder}'s profile that are NOT currently
	 * installed in {@code WebMods} (e.g. after importing a modded world archive).
	 */
	public static List<String> getMissingModFiles(final String worldFolder) {
		WorldModProfile profile = loadForWorld(worldFolder);
		if (!profile.isModded()) {
			return Collections.emptyList();
		}
		Set<String> installedFilesLower = new HashSet<>();
		Set<String> installedIdsLower = new HashSet<>();
		for (WebMods.InstalledMod mod : WebMods.listMods()) {
			if (mod != null && mod.file != null) {
				installedFilesLower.add(mod.file.toLowerCase(Locale.ROOT));
				if (mod.info != null && !mod.info.id.isEmpty()) {
					installedIdsLower.add(mod.info.id.toLowerCase(Locale.ROOT));
				}
			}
		}
		return findMissingModFiles(profile, installedFilesLower, installedIdsLower, resolveModpackFiles(profile));
	}

	/** Pure-Java testable helper returning missing mod filenames for a profile. */
	public static List<String> findMissingModFiles(
			final WorldModProfile profile,
			final Set<String> installedFilesLower,
			final Set<String> installedIdsLower,
			final Collection<String> resolvedModpackFiles) {
		if (profile == null || profile.isEmpty()) {
			return Collections.emptyList();
		}
		List<String> missing = new ArrayList<>();
		Set<String> seen = new HashSet<>();
		if (profile.hasModpack()) {
			Collection<String> packFiles = (resolvedModpackFiles != null && !resolvedModpackFiles.isEmpty())
				? resolvedModpackFiles
				: profile.modpackModFiles;
			for (String pf : packFiles) {
				String low = pf.toLowerCase(Locale.ROOT);
				if (!installedFilesLower.contains(low) && seen.add(low)) {
					missing.add(pf);
				}
			}
		}
		for (String wf : profile.enabledModFiles) {
			if (isKnownClientOnlyFilename(wf)) {
				continue;
			}
			String low = wf.toLowerCase(Locale.ROOT);
			if (installedFilesLower.contains(low)) {
				continue;
			}
			boolean satisfiedByUpgradedId = false;
			if (installedIdsLower != null && !installedIdsLower.isEmpty()) {
				for (String wid : profile.enabledModIds) {
					if (installedIdsLower.contains(wid.toLowerCase(Locale.ROOT)) && filenameMatchesModId(wf, wid)) {
						satisfiedByUpgradedId = true;
						break;
					}
				}
			}
			if (!satisfiedByUpgradedId && seen.add(low)) {
				missing.add(wf);
			}
		}
		if (missing.isEmpty() && profile.enabledModFiles.isEmpty()) {
			for (String wid : profile.enabledModIds) {
				if (isKnownClientOnlyId(wid)) {
					continue;
				}
				String low = wid.toLowerCase(Locale.ROOT);
				if (!installedIdsLower.contains(low) && seen.add(low)) {
					missing.add(wid);
				}
			}
		}
		return missing;
	}

	/**
	 * Returns the exact mod filenames whose extracted datapacks should be attached when creating
	 * {@code worldFolder} (for {@code WebMods.appendDataPacksTo(spec, allowedModFiles)}).
	 * Returns an EMPTY list for Vanilla / client-only worlds so global mod datapacks never leak
	 * into vanilla worlds!
	 */
	public static List<String> getAllowedDataPackModFiles(final String worldFolder) {
		WorldModProfile profile = loadForWorld(worldFolder);
		if (!profile.isModded()) {
			return Collections.emptyList();
		}
		List<String> allowed = new ArrayList<>();
		Set<String> seenLower = new HashSet<>();
		if (profile.hasModpack()) {
			for (String pf : resolveModpackFiles(profile)) {
				if (!pf.isEmpty() && seenLower.add(pf.toLowerCase(Locale.ROOT))) {
					allowed.add(pf);
				}
			}
			WebMods.InstalledModpack livePack = resolveInstalledModpack(profile);
			if (livePack != null && livePack.dataPacks != null) {
				for (String dp : livePack.dataPacks) {
					String clean = sanitizeFilenameEntry(dp);
					if (!clean.isEmpty() && seenLower.add(clean.toLowerCase(Locale.ROOT))) {
						allowed.add(clean);
					}
				}
			}
		}
		for (String f : getActiveServerModFiles(worldFolder)) {
			if (!f.isEmpty() && seenLower.add(f.toLowerCase(Locale.ROOT))) {
				allowed.add(f);
			}
		}
		for (String f : profile.enabledModFiles) {
			if (!isClientSideOnlyFile(f) && seenLower.add(f.toLowerCase(Locale.ROOT))) {
				allowed.add(f);
			}
		}
		return allowed;
	}

	public static boolean isWorldModded(final String worldFolder) {
		return loadForWorld(worldFolder).isModded();
	}

	public static boolean isActiveWorldModded() {
		WorldModProfile active = getActiveWorldProfile();
		return active != null && active.isModded();
	}

	public static String worldBadgeText(final String worldFolder) {
		return loadForWorld(worldFolder).badgeText();
	}

	public static String activeWorldBadgeText() {
		WorldModProfile active = getActiveWorldProfile();
		return active == null ? "" : active.badgeText();
	}

	// =========================================================================
	// LAN Manifest & Server-Worker Mod Lists
	// =========================================================================

	/**
	 * Build the required LAN sync mod list for {@code worldFolder}:
	 * <ul>
	 *   <li>Returns an EMPTY list for vanilla or client-only-mod worlds.</li>
	 *   <li>If a <strong>Modpack</strong> is selected for this world, returns ALL mods belonging
	 *       to that selected modpack (including client mods inside the pack) plus any extra enabled
	 *       non-client-only world mods — while still excluding stray personal client-only mods!</li>
	 *   <li>Otherwise returns ONLY enabled non-client-side-only world/server/common mods.</li>
	 * </ul>
	 */
	public static List<WebMods.LanModEntry> buildLanRequiredManifest(final String worldFolder) {
		return buildLanWorldManifest(worldFolder).mods;
	}

	public static List<WebMods.LanModEntry> buildActiveLanRequiredManifest() {
		String folder = getActiveWorldFolder();
		return folder.isEmpty() ? Collections.emptyList() : buildLanRequiredManifest(folder);
	}

	/** Full LAN manifest object (modpack metadata + filtered mods + JSON serializer). */
	public static LanWorldManifest buildLanWorldManifest(final String worldFolder) {
		WorldModProfile profile = loadForWorld(worldFolder);
		if (!profile.isModded()) {
			return new LanWorldManifest(false, worldFolder, "", "", "", "", "", Collections.emptyList());
		}
		List<WebMods.InstalledMod> installed = WebMods.listMods();
		List<WebMods.LanModEntry> available = new ArrayList<>(installed.size());
		for (WebMods.InstalledMod mod : installed) {
			WebMods.LanModEntry entry = WebMods.toLanModEntry(mod);
			if (entry != null) {
				available.add(entry);
			}
		}
		WebMods.InstalledModpack livePack = profile.hasModpack() ? resolveInstalledModpack(profile) : null;
		List<String> resolvedPackFiles = resolveModpackFiles(profile);
		List<WebMods.LanModEntry> selected = profile.filterLanManifest(available, resolvedPackFiles);
		boolean modded = profile.hasModpack() || !selected.isEmpty() || profile.isModded();
		String badge = modded ? profile.badgeText() : "";
		String packVersion = (livePack != null && livePack.version != null && !livePack.version.isEmpty())
			? livePack.version
			: profile.modpackVersion;
		return new LanWorldManifest(
			modded,
			worldFolder,
			profile.modpackId,
			profile.modpackSlug,
			profile.displayModpackName(),
			packVersion,
			badge,
			selected);
	}

	public static LanWorldManifest buildActiveLanWorldManifest() {
		String folder = getActiveWorldFolder();
		if (folder.isEmpty()) {
			return new LanWorldManifest(false, "", "", "", "", "", "", Collections.emptyList());
		}
		return buildLanWorldManifest(folder);
	}

	/**
	 * Pure-Java deterministic LAN manifest filter implementing the Client-Side-Only Exclusion Rule.
	 */
	public List<WebMods.LanModEntry> filterLanManifest(
			final Collection<WebMods.LanModEntry> availableMods,
			final Collection<String> resolvedModpackFiles) {
		if (availableMods == null || availableMods.isEmpty()) {
			return Collections.emptyList();
		}
		Map<String, WebMods.LanModEntry> byFileLower = new LinkedHashMap<>();
		Map<String, WebMods.LanModEntry> byIdLower = new LinkedHashMap<>();
		for (WebMods.LanModEntry entry : availableMods) {
			if (entry == null || entry.filename == null || entry.filename.isEmpty()) {
				continue;
			}
			byFileLower.put(entry.filename.toLowerCase(Locale.ROOT), entry);
			if (entry.id != null && !entry.id.isEmpty()) {
				byIdLower.putIfAbsent(entry.id.toLowerCase(Locale.ROOT), entry);
			}
		}

		List<WebMods.LanModEntry> out = new ArrayList<>();
		Set<String> addedFilesLower = new HashSet<>();

		// 1. If a Modpack is explicitly selected, include every mod in that modpack (including pack client mods).
		if (this.hasModpack()) {
			Collection<String> packFiles = (resolvedModpackFiles != null && !resolvedModpackFiles.isEmpty())
				? resolvedModpackFiles
				: this.modpackModFiles;
			for (String pf : packFiles) {
				if (pf == null || pf.isEmpty()) {
					continue;
				}
				String key = pf.toLowerCase(Locale.ROOT);
				WebMods.LanModEntry entry = byFileLower.get(key);
				if (entry != null && addedFilesLower.add(key)) {
					// When a Modpack is explicitly selected for this world, every non-server-only mod
					// inside that pack is required for LAN joiners so they receive the complete pack.
					if (!entry.serverOnly && (!entry.required || !entry.clientRequired)) {
						out.add(new WebMods.LanModEntry(
							entry.id, entry.name, entry.version, entry.filename,
							entry.sha1, entry.sha512, entry.projectId, entry.versionId,
							entry.downloadUrl, entry.environment, entry.serverSide,
							entry.fileSize, true, false, entry.clientSideOnly, true));
					} else {
						out.add(entry);
					}
				}
			}
		}

		// 2. Include enabled world/server/common mods — NEVER stray client-side-only mods.
		for (String file : this.enabledModFiles) {
			String key = file.toLowerCase(Locale.ROOT);
			if (addedFilesLower.contains(key)) {
				continue;
			}
			WebMods.LanModEntry entry = byFileLower.get(key);
			if (entry == null || isLanEntryClientOnly(entry)) {
				continue;
			}
			if (addedFilesLower.add(key)) {
				out.add(entry);
			}
		}

		// 3. Fallback matching by mod ID for non-client-only world mods (e.g. after version bump).
		for (String id : this.enabledModIds) {
			WebMods.LanModEntry entry = byIdLower.get(id.toLowerCase(Locale.ROOT));
			if (entry == null || isLanEntryClientOnly(entry)) {
				continue;
			}
			String key = entry.filename.toLowerCase(Locale.ROOT);
			if (addedFilesLower.add(key)) {
				out.add(entry);
			}
		}

		return out;
	}

	private static boolean isLanEntryClientOnly(final WebMods.LanModEntry entry) {
		if (entry == null) {
			return true;
		}
		if (entry.clientSideOnly) {
			return true;
		}
		return classifyClientSideOnly(entry.environment, entry.serverSide, entry.id, entry.filename, 0, Collections.emptyList());
	}

	/**
	 * Returns the list of installed non-client-only mod filenames that should run in the integrated
	 * server worker when opening {@code worldFolder}, with installed required transitive dependencies
	 * expanded and topologically ordered so libraries load before dependents (e.g. GlitchCore -&gt;
	 * TerraBlender -&gt; Biomes O' Plenty).
	 */
	public static List<String> getActiveServerModFiles(final String worldFolder) {
		WorldModProfile profile = loadForWorld(worldFolder);
		if (!profile.isModded()) {
			return Collections.emptyList();
		}
		Map<String, WebMods.InstalledMod> byFileLower = new LinkedHashMap<>();
		Map<String, WebMods.InstalledMod> byIdLower = new LinkedHashMap<>();
		for (WebMods.InstalledMod mod : WebMods.listMods()) {
			byFileLower.put(mod.file.toLowerCase(Locale.ROOT), mod);
			if (mod.info != null && !mod.info.id.isEmpty()) {
				byIdLower.putIfAbsent(mod.info.id.toLowerCase(Locale.ROOT), mod);
			}
		}
		Set<String> ordered = new LinkedHashSet<>();
		if (profile.hasModpack()) {
			for (String pf : resolveModpackFiles(profile)) {
				WebMods.InstalledMod mod = byFileLower.get(pf.toLowerCase(Locale.ROOT));
				if (mod != null && !isClientSideOnly(mod)) {
					ordered.add(mod.file);
				}
			}
		}
		for (String f : profile.enabledModFiles) {
			WebMods.InstalledMod mod = byFileLower.get(f.toLowerCase(Locale.ROOT));
			if (mod != null && !isClientSideOnly(mod)) {
				ordered.add(mod.file);
			}
		}
		for (String id : profile.enabledModIds) {
			WebMods.InstalledMod mod = byIdLower.get(id.toLowerCase(Locale.ROOT));
			if (mod != null && !isClientSideOnly(mod)) {
				ordered.add(mod.file);
			}
		}
		if (ordered.isEmpty()) {
			return Collections.emptyList();
		}
		Set<String> expandedFiles = new LinkedHashSet<>();
		for (String selectedFile : ordered) {
			Collection<String> deps = WebMods.getInstalledRequiredDepKeys(selectedFile);
			if (deps != null) {
				for (String depFile : deps) {
					if (depFile == null || depFile.isEmpty()) {
						continue;
					}
					WebMods.InstalledMod depMod = byFileLower.get(depFile.toLowerCase(Locale.ROOT));
					if (depMod != null && (!isClientSideOnly(depMod) || isRequiredServerDepAllowed(depMod))) {
						expandedFiles.add(depMod.file);
					}
				}
			}
			expandedFiles.add(selectedFile);
		}
		if (expandedFiles.size() <= 1) {
			return new ArrayList<>(expandedFiles);
		}
		List<WebMods.InstalledMod> resolvedMods = new ArrayList<>(expandedFiles.size());
		List<ModJarInspector.ModInfo> resolvedInfos = new ArrayList<>(expandedFiles.size());
		for (String f : expandedFiles) {
			WebMods.InstalledMod m = byFileLower.get(f.toLowerCase(Locale.ROOT));
			if (m != null) {
				resolvedMods.add(m);
				resolvedInfos.add(m.info);
			}
		}
		if (resolvedMods.size() <= 1) {
			return new ArrayList<>(expandedFiles);
		}
		List<Integer> sortedIdx = ModJarInspector.topoSortIndices(resolvedInfos);
		List<String> sortedFiles = new ArrayList<>(resolvedMods.size());
		Set<String> emitted = new HashSet<>();
		if (sortedIdx != null) {
			for (int idx : sortedIdx) {
				if (idx >= 0 && idx < resolvedMods.size()) {
					String fn = resolvedMods.get(idx).file;
					if (emitted.add(fn.toLowerCase(Locale.ROOT))) {
						sortedFiles.add(fn);
					}
				}
			}
		}
		for (WebMods.InstalledMod m : resolvedMods) {
			if (emitted.add(m.file.toLowerCase(Locale.ROOT))) {
				sortedFiles.add(m.file);
			}
		}
		return sortedFiles;
	}

	private static boolean isRequiredServerDepAllowed(final WebMods.InstalledMod depMod) {
		if (depMod == null || depMod.info == null) {
			return false;
		}
		if ("client".equalsIgnoreCase(depMod.info.environment)
				|| ModrinthClient.isModrinthServerUnsupported(depMod.file, depMod.info.id)) {
			return false;
		}
		String lowFile = depMod.file == null ? "" : depMod.file.toLowerCase(Locale.ROOT);
		return lowFile.endsWith(".jar") || lowFile.endsWith(".js") || lowFile.endsWith(".mjs");
	}

	public static List<String> getActiveServerModFiles() {
		String folder = getActiveWorldFolder();
		return folder.isEmpty() ? Collections.emptyList() : getActiveServerModFiles(folder);
	}

	/**
	 * Returns true if {@code filename} is allowed to run for the currently active world (used if
	 * filtering per-world datapacks). Client-only mods are always allowed locally.
	 */
	public static boolean isModAllowedInActiveWorld(final String filename) {
		WorldModProfile active = getActiveWorldProfile();
		if (active == null) {
			return true;
		}
		if (isClientSideOnlyFile(filename)) {
			return true;
		}
		if (!active.isModded()) {
			return false;
		}
		String clean = sanitizeFilenameEntry(filename);
		String low = clean.toLowerCase(Locale.ROOT);
		for (String f : active.enabledModFiles) {
			if (f.equalsIgnoreCase(low)) {
				return true;
			}
		}
		if (active.hasModpack()) {
			for (String pf : resolveModpackFiles(active)) {
				if (pf.equalsIgnoreCase(low)) {
					return true;
				}
			}
		}
		if (!active.enabledModIds.isEmpty()) {
			WebMods.InstalledMod installed = findInstalledByFilename(clean);
			if (installed != null && installed.info != null && !installed.info.id.isEmpty()) {
				String id = normalizeModId(installed.info.id);
				for (String wid : active.enabledModIds) {
					if (wid.equalsIgnoreCase(id)) {
						return true;
					}
				}
			}
		}
		return false;
	}

	// =========================================================================
	// Internal helpers
	// =========================================================================

	private static WebMods.InstalledModpack resolveInstalledModpack(final WorldModProfile profile) {
		if (profile == null || !profile.hasModpack()) {
			return null;
		}
		List<WebMods.InstalledModpack> packs = WebMods.listModpacks();
		if (packs == null || packs.isEmpty()) {
			return null;
		}
		if (!profile.modpackId.isEmpty()) {
			for (WebMods.InstalledModpack pack : packs) {
				if (pack != null && profile.modpackId.equalsIgnoreCase(pack.id)) {
					return pack;
				}
			}
		}
		if (!profile.modpackSlug.isEmpty()) {
			for (WebMods.InstalledModpack pack : packs) {
				if (pack != null && profile.modpackSlug.equalsIgnoreCase(pack.slug)) {
					return pack;
				}
			}
		}
		if (!profile.modpackName.isEmpty()) {
			for (WebMods.InstalledModpack pack : packs) {
				if (pack != null && profile.modpackName.equalsIgnoreCase(pack.name)) {
					return pack;
				}
			}
		}
		return null;
	}

	private static List<String> resolveModpackFiles(final WorldModProfile profile) {
		if (profile == null || !profile.hasModpack()) {
			return Collections.emptyList();
		}
		WebMods.InstalledModpack live = resolveInstalledModpack(profile);
		if (live != null && live.modFiles != null && !live.modFiles.isEmpty()) {
			// When the modpack is installed locally, its current modFiles list is authoritative so
			// upgrading a modpack never retains obsolete deleted pre-upgrade JAR filenames.
			LinkedHashSet<String> liveFiles = new LinkedHashSet<>();
			for (String f : live.modFiles) {
				String clean = sanitizeFilenameEntry(f);
				if (!clean.isEmpty()) {
					liveFiles.add(clean);
				}
			}
			if (!liveFiles.isEmpty()) {
				return new ArrayList<>(liveFiles);
			}
		}
		LinkedHashSet<String> saved = new LinkedHashSet<>();
		for (String f : profile.modpackModFiles) {
			String clean = sanitizeFilenameEntry(f);
			if (!clean.isEmpty()) {
				saved.add(clean);
			}
		}
		return new ArrayList<>(saved);
	}

	private static WorldModProfile sanitizeForSave(final WorldModProfile raw, final long stamp) {
		if (raw == null || raw.isEmpty()) {
			return EMPTY;
		}
		List<String> cleanFiles = new ArrayList<>();
		List<String> cleanIds = new ArrayList<>();
		Set<String> seenFiles = new HashSet<>();
		Set<String> seenIds = new HashSet<>();
		for (String f : raw.enabledModFiles) {
			if (isClientSideOnlyFile(f)) {
				continue;
			}
			String low = f.toLowerCase(Locale.ROOT);
			if (seenFiles.add(low)) {
				cleanFiles.add(f);
				WebMods.InstalledMod installed = findInstalledByFilename(f);
				if (installed != null && installed.info != null && !installed.info.id.isEmpty()) {
					String id = normalizeModId(installed.info.id);
					if (!id.isEmpty() && seenIds.add(id)) {
						cleanIds.add(id);
					}
				}
			}
		}
		for (String id : raw.enabledModIds) {
			if (isKnownClientOnlyId(id)) {
				continue;
			}
			if (seenIds.add(id)) {
				cleanIds.add(id);
			}
		}
		if (!raw.hasModpack() && cleanFiles.isEmpty() && cleanIds.isEmpty()) {
			return EMPTY;
		}
		WebMods.InstalledModpack livePack = raw.hasModpack() ? resolveInstalledModpack(raw) : null;
		String packVersion = (livePack != null && livePack.version != null && !livePack.version.isEmpty())
			? livePack.version
			: raw.modpackVersion;
		List<String> packFiles = raw.hasModpack() ? resolveModpackFiles(raw) : Collections.emptyList();
		return new WorldModProfile(
			raw.modpackId, raw.modpackSlug, raw.modpackName, packVersion,
			packFiles, cleanFiles, cleanIds, stamp);
	}

	private static WebMods.InstalledMod findInstalledByFilename(final String filename) {
		if (filename == null || filename.isEmpty()) {
			return null;
		}
		for (WebMods.InstalledMod mod : WebMods.listMods()) {
			if (filename.equalsIgnoreCase(mod.file)) {
				return mod;
			}
		}
		return null;
	}

	private static String friendlyNameForFile(final String filename) {
		WebMods.InstalledMod mod = findInstalledByFilename(filename);
		if (mod != null && mod.info != null && !mod.info.name.isEmpty()) {
			return mod.info.name;
		}
		String s = filename;
		if (s.toLowerCase(Locale.ROOT).endsWith(".jar")) {
			s = s.substring(0, s.length() - 4);
		}
		return s;
	}

	private static WorldModProfile readProfileAt(final String path) {
		byte[] bytes = WebSaves.readFile(path);
		if (bytes == null || bytes.length == 0 || bytes.length > (1 << 20)) {
			return null;
		}
		return fromJson(new String(bytes, StandardCharsets.UTF_8));
	}

	private static void deleteFileQuietly(final String path) {
		try {
			File file = new File(path);
			if (file.exists()) {
				file.delete();
			}
		} catch (Throwable ignored) {
		}
		try {
			if (WebSaves.readFile(path) != null) {
				WebSaves.writeFile(path, new byte[0]);
			}
		} catch (Throwable ignored) {
		}
	}

	static String savePath(final String worldFolder) {
		return WebSaves.SAVES + "/" + worldFolder + "/" + FILE_NAME;
	}

	static String configPath(final String worldFolder) {
		return CONFIG_DIR + "/" + encodeFolderKey(worldFolder) + ".json";
	}

	/** Reversible, collision-free filesystem-safe key for a world folder ID. */
	static String encodeFolderKey(final String worldFolder) {
		StringBuilder sb = new StringBuilder(worldFolder.length() + 8);
		for (int i = 0; i < worldFolder.length(); i++) {
			char c = worldFolder.charAt(i);
			if ((c >= 'a' && c <= 'z') || (c >= 'A' && c <= 'Z') || (c >= '0' && c <= '9')
					|| c == '-' || c == '_') {
				sb.append(c);
			} else {
				sb.append('%');
				String hex = Integer.toHexString(c & 0xFFFF);
				for (int z = hex.length(); z < 4; z++) {
					sb.append('0');
				}
				sb.append(hex);
			}
		}
		return sb.length() == 0 ? "world" : sb.toString();
	}

	private static String safeStr(final String s) {
		return s == null ? "" : s.trim();
	}

	private static String sanitizeFilenameEntry(final String s) {
		if (s == null) {
			return "";
		}
		String clean = s.trim();
		if (clean.isEmpty() || clean.length() > 160 || clean.contains("/") || clean.contains("\\")
				|| clean.contains("..") || clean.contains(":")) {
			return "";
		}
		return clean;
	}

	private static String normalizeModId(final String s) {
		if (s == null) {
			return "";
		}
		return s.trim().toLowerCase(Locale.ROOT);
	}

	private static List<String> sanitizeFileList(final Collection<String> input) {
		if (input == null || input.isEmpty()) {
			return Collections.emptyList();
		}
		List<String> out = new ArrayList<>();
		Set<String> seen = new HashSet<>();
		for (String item : input) {
			String clean = sanitizeFilenameEntry(item);
			if (!clean.isEmpty() && seen.add(clean.toLowerCase(Locale.ROOT))) {
				out.add(clean);
			}
		}
		return out;
	}

	private static List<String> sanitizeIdList(final Collection<String> input) {
		if (input == null || input.isEmpty()) {
			return Collections.emptyList();
		}
		List<String> out = new ArrayList<>();
		Set<String> seen = new HashSet<>();
		for (String item : input) {
			String clean = normalizeModId(item);
			if (!clean.isEmpty() && seen.add(clean)) {
				out.add(clean);
			}
		}
		return out;
	}

	private static void appendJsonStringArray(final StringBuilder sb, final List<String> list) {
		sb.append('[');
		for (int i = 0; i < list.size(); i++) {
			if (i > 0) {
				sb.append(',');
			}
			sb.append('"').append(ModJarInspector.escapeJson(list.get(i))).append('"');
		}
		sb.append(']');
	}

	private static String readString(final JsonObject obj, final String key) {
		if (!obj.has(key) || obj.get(key).isJsonNull()) {
			return "";
		}
		try {
			return obj.get(key).getAsString();
		} catch (Throwable ignored) {
			return "";
		}
	}

	private static long readLong(final JsonObject obj, final String key) {
		if (!obj.has(key) || obj.get(key).isJsonNull()) {
			return 0L;
		}
		try {
			return obj.get(key).getAsLong();
		} catch (Throwable ignored) {
			return 0L;
		}
	}

	private static List<String> readStringArray(final JsonObject obj, final String key) {
		if (!obj.has(key) || !obj.get(key).isJsonArray()) {
			return Collections.emptyList();
		}
		JsonArray arr = obj.getAsJsonArray(key);
		List<String> out = new ArrayList<>(arr.size());
		for (JsonElement el : arr) {
			if (el != null && el.isJsonPrimitive()) {
				try {
					out.add(el.getAsString());
				} catch (Throwable ignored) {
				}
			}
		}
		return out;
	}

	private static String truncate(final String value, final int maxChars) {
		if (value == null || value.length() <= maxChars) {
			return value == null ? "" : value;
		}
		if (maxChars <= 3) {
			return value.substring(0, maxChars);
		}
		return value.substring(0, maxChars - 3) + "...";
	}
}
