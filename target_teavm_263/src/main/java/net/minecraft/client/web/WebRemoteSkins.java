// minecraft-web by chiikabu (https://github.com/chiikabu)

package net.minecraft.client.web;

import com.mojang.authlib.GameProfile;
import com.mojang.authlib.properties.Property;
import com.mojang.blaze3d.platform.NativeImage;
import java.util.Base64;
import java.util.HashMap;
import java.util.HashSet;
import java.util.Iterator;
import java.util.LinkedHashMap;
import java.util.Map;
import java.util.Set;
import java.util.UUID;
import net.minecraft.client.Minecraft;
import net.minecraft.client.renderer.texture.DynamicTexture;
import net.minecraft.client.renderer.texture.SkinTextureDownloader;
import net.minecraft.client.resources.DefaultPlayerSkin;
import net.minecraft.core.ClientAsset;
import net.minecraft.resources.Identifier;
import net.minecraft.world.entity.player.PlayerModelType;
import net.minecraft.world.entity.player.PlayerSkin;
import org.jspecify.annotations.Nullable;
import org.teavm.jso.JSBody;
import org.teavm.jso.JSFunctor;
import org.teavm.jso.JSObject;
import org.teavm.jso.typedarrays.Int8Array;

public final class WebRemoteSkins {
	private WebRemoteSkins() {
	}

	private static final class Entry {
		final int packedHash;
		final PlayerSkin skin;
		final @Nullable Identifier textureId;

		Entry(final int packedHash, final PlayerSkin skin, final @Nullable Identifier textureId) {
			this.packedHash = packedHash;
			this.skin = skin;
			this.textureId = textureId;
		}
	}

	private static final int MAX_CACHED_SKINS = 256;
	private static final LinkedHashMap<UUID, Entry> RESOLVED = new LinkedHashMap<>(64, 0.75F, true);
	private static final Set<String> INFLIGHT = new HashSet<>();
	private static final Map<String, Long> RETRY_AT = new HashMap<>();
	private static final Map<String, Integer> ATTEMPTS = new HashMap<>();
	private static final int MAX_ATTEMPTS = 6;
	private static final PlayerSkin NONE = DefaultPlayerSkin.getDefaultSkin();

	private static void putResolved(final UUID id, final int packedHash, final PlayerSkin skin, final @Nullable Identifier textureId) {
		Entry prev = RESOLVED.put(id, new Entry(packedHash, skin, textureId));
		if (prev != null && prev.textureId != null && !prev.textureId.equals(textureId)) {
			releaseTexture(prev.textureId);
		}
		if (RESOLVED.size() > MAX_CACHED_SKINS) {
			Iterator<Map.Entry<UUID, Entry>> it = RESOLVED.entrySet().iterator();
			while (RESOLVED.size() > MAX_CACHED_SKINS && it.hasNext()) {
				Entry eldest = it.next().getValue();
				it.remove();
				if (eldest.textureId != null) {
					releaseTexture(eldest.textureId);
				}
			}
		}
	}

	private static void releaseTexture(final Identifier textureId) {
		try {
			Minecraft mc = Minecraft.getInstance();
			if (mc != null && mc.getTextureManager() != null) {
				mc.getTextureManager().release(textureId);
			}
		} catch (Throwable ignored) {
		}
	}

	public static void clear() {
		for (Entry entry : RESOLVED.values()) {
			if (entry.textureId != null) {
				releaseTexture(entry.textureId);
			}
		}
		RESOLVED.clear();
		INFLIGHT.clear();
		RETRY_AT.clear();
		ATTEMPTS.clear();
	}

	@Nullable
	public static PlayerSkin get(final GameProfile profile) {
		UUID id = profile.id();
		String packed = packedTextures(profile);
		int packedHash = packed.isEmpty() ? 0 : packed.hashCode();
		Entry have = RESOLVED.get(id);
		if (have != null && have.packedHash == packedHash) {
			return have.skin == NONE ? null : have.skin;
		}
		String key = keyOf(id, packed, packedHash);
		Long retryAt = RETRY_AT.get(key);
		if (retryAt != null && System.currentTimeMillis() < retryAt) {
			return null;
		}
		if (INFLIGHT.add(key)) {
			fetch(profile, packed, packedHash, key);
		}
		return null;
	}

	public static boolean pending(final GameProfile profile) {
		UUID id = profile.id();
		String packed = packedTextures(profile);
		int packedHash = packed.isEmpty() ? 0 : packed.hashCode();
		Entry have = RESOLVED.get(id);
		return have == null || have.packedHash != packedHash;
	}

	private static boolean transient_(final int status) {
		return status == 0 || status == 408 || status == 429 || status >= 500;
	}

	private static void clearRequestState(final String key) {
		INFLIGHT.remove(key);
		RETRY_AT.remove(key);
		ATTEMPTS.remove(key);
	}

	private static void deferRetry(final String key, final UUID id, final int packedHash, final int status) {
		int attempt = ATTEMPTS.merge(key, 1, Integer::sum);
		INFLIGHT.remove(key);
		if (attempt >= MAX_ATTEMPTS) {
			System.out.println("[26.3-web] remote skin: giving up on " + id + " after " + attempt + " attempts (relay HTTP " + status + ")");
			clearRequestState(key);
			putResolved(id, packedHash, NONE, null);
			return;
		}
		long delayMs = 2000L << (attempt - 1);
		RETRY_AT.put(key, System.currentTimeMillis() + delayMs);
		System.out.println("[26.3-web] remote skin: retry " + id + " in " + delayMs + " ms (relay HTTP " + status + ", attempt " + attempt + ")");
	}

	private static String keyOf(final UUID id, final String packed, final int packedHash) {
		return id + "|" + (packed.isEmpty() ? "-" : Integer.toHexString(packedHash));
	}

	private static void fetch(final GameProfile profile, final String packed, final int packedHash, final String key) {
		UUID id = profile.id();
		String hint = packed.isEmpty() ? "" : decodeTextures(packed);
		String url = "";
		String model = "";
		int tab = hint.indexOf('\t');
		if (tab >= 0) {
			url = hint.substring(0, tab);
			model = hint.substring(tab + 1);
		}
		if (url.isEmpty() && id.version() != 4) {
			System.out.println("[26.3-web] remote skin: skipped " + id + " (no textures, uuid v" + id.version() + ")");
			clearRequestState(key);
			putResolved(id, packedHash, NONE, null);
			return;
		}
		final String knownModel = model;
		String relay = WebRelayAuth.relayUrl();
		if (relay == null || relay.isEmpty()) {
			fetchDirect(id, packedHash, key, knownModel);
			return;
		}
		StringBuilder body = new StringBuilder("{\"uuid\":\"");
		body.append(undash(id)).append('"');
		if (!url.isEmpty()) {
			body.append(",\"url\":\"").append(escape(url)).append('"');
		}
		body.append('}');
		WebRelayRpc.post("/auth/skin-uuid", body.toString(), (status, text) -> {
			if (status == 0) {
				fetchDirect(id, packedHash, key, knownModel);
				return;
			}
			apply(id, packedHash, key, status, text, knownModel);
		});
	}

	private static void fetchDirect(final UUID id, final int packedHash, final String key, final String knownModel) {
		String rawId = undash(id);
		fetchDirectPngJs("https://mc-heads.net/skin/" + rawId, "https://minotar.net/skin/" + rawId, (ok, pngBytes) -> {
			NativeImage image = null;
			try {
				if (!ok || pngBytes == null || pngBytes.getLength() == 0) {
					putResolved(id, packedHash, NONE, null);
					return;
				}
				PlayerModelType model = PlayerModelType.byLegacyServicesName(knownModel.isEmpty() ? "classic" : knownModel);
				image = NativeImage.read(pngBytes.copyToJavaArray());
				image = SkinTextureDownloader.processLegacySkin(image, "direct skin " + id);
				Identifier tex = Identifier.fromNamespaceAndPath("minecraft_web", "skins/remote/" + rawId + "-" + Integer.toHexString(key.hashCode()));
				Minecraft.getInstance().getTextureManager().register(tex, new DynamicTexture(() -> "minecraft_web remote skin", image));
				NativeImage registered = image;
				image = null;
				putResolved(id, packedHash, new PlayerSkin(new ClientAsset.ResourceTexture(tex, tex), null, null, model, false), tex);
				System.out.println("[26.3-web] direct remote skin applied for " + id + " (" + registered.getWidth() + "x" + registered.getHeight() + ")");
			} catch (Throwable e) {
				if (image != null) {
					try {
						image.close();
					} catch (Throwable ignored) {
					}
				}
				System.out.println("[26.3-web] direct remote skin failed for " + id + ": " + e);
				putResolved(id, packedHash, NONE, null);
			} finally {
				clearRequestState(key);
			}
		});
	}

	@JSFunctor
	private interface DirectSkinCallback extends JSObject {
		void done(boolean ok, Int8Array pngBytes);
	}

	@JSBody(params = { "primaryUrl", "fallbackUrl", "cb" }, script = ""
		+ "var load = function(u) {"
		+ "  return fetch(u, { mode: 'cors', credentials: 'omit' }).then(function(r) {"
		+ "    if (!r.ok) { throw new Error('HTTP ' + r.status); }"
		+ "    return r.arrayBuffer();"
		+ "  }).then(function(ab) { return new Int8Array(ab); });"
		+ "};"
		+ "load(primaryUrl).catch(function() { return load(fallbackUrl); })"
		+ ".then(function(b) { cb(true, b); }, function() { cb(false, null); });")
	private static native void fetchDirectPngJs(String primaryUrl, String fallbackUrl, DirectSkinCallback cb);

	private static void apply(final UUID id, final int packedHash, final String key, final int status, final String text, final String knownModel) {
		NativeImage image = null;
		boolean deferred = false;
		try {
			if (transient_(status)) {
				deferRetry(key, id, packedHash, status);
				deferred = true;
				return;
			}
			String parsed = status == 200 ? parseRelaySkinPayload(text) : "";
			int nl = parsed.indexOf('\n');
			String relayModel = nl >= 0 ? parsed.substring(0, nl) : "";
			String pngB64 = nl >= 0 ? parsed.substring(nl + 1) : "";
			if (pngB64.isEmpty()) {
				System.out.println("[26.3-web] remote skin: none for " + id + " (relay HTTP " + status + "): " + (text == null ? "" : text.substring(0, Math.min(160, text.length()))));
				putResolved(id, packedHash, NONE, null);
				return;
			}
			String modelName = knownModel.isEmpty() ? relayModel : knownModel;
			PlayerModelType model = PlayerModelType.byLegacyServicesName(modelName);
			image = NativeImage.read(Base64.getDecoder().decode(pngB64));
			image = SkinTextureDownloader.processLegacySkin(image, "relay skin " + id);
			Identifier tex = Identifier.fromNamespaceAndPath("minecraft_web", "skins/remote/" + undash(id) + "-" + Integer.toHexString(key.hashCode()));
			Minecraft.getInstance().getTextureManager().register(tex, new DynamicTexture(() -> "minecraft_web remote skin", image));
			NativeImage registered = image;
			image = null;
			putResolved(id, packedHash, new PlayerSkin(new ClientAsset.ResourceTexture(tex, tex), null, null, model, false), tex);
			System.out.println("[26.3-web] remote skin applied for " + id + " (" + registered.getWidth() + "x" + registered.getHeight() + ", " + model + ")");
		} catch (Throwable e) {
			if (image != null) {
				try {
					image.close();
				} catch (Throwable ignored) {
				}
			}
			System.out.println("[26.3-web] remote skin failed for " + id + ": " + e);
			putResolved(id, packedHash, NONE, null);
		} finally {
			if (!deferred) {
				clearRequestState(key);
			}
		}
	}

	private static String packedTextures(final GameProfile profile) {
		for (Property property : profile.properties().get("textures")) {
			if (property != null && property.value() != null && !property.value().isEmpty()) {
				return property.value();
			}
		}
		return "";
	}

	private static String undash(final UUID id) {
		return id.toString().replace("-", "");
	}

	private static String escape(final String raw) {
		StringBuilder out = new StringBuilder(raw.length());
		for (int i = 0; i < raw.length(); i++) {
			char c = raw.charAt(i);
			if (c == '"' || c == '\\') {
				out.append('\\');
			}
			if (c >= ' ') {
				out.append(c);
			}
		}
		return out.toString();
	}

	@JSBody(params = { "b64" }, script = "try {"
		+ "  var o = JSON.parse(atob(b64));"
		+ "  var s = o && o.textures && o.textures.SKIN;"
		+ "  if (!s || !s.url) { return ''; }"
		+ "  var m = (s.metadata && s.metadata.model === 'slim') ? 'slim' : 'classic';"
		+ "  return String(s.url) + '\\t' + m;"
		+ "} catch (e) { return ''; }")
	private static native String decodeTextures(String b64);

	@JSBody(params = { "text" }, script = "try {"
		+ "  var o = JSON.parse(text);"
		+ "  if (!o) { return ''; }"
		+ "  var p = typeof o.skinPng === 'string' ? o.skinPng : '';"
		+ "  if (!p) { return ''; }"
		+ "  var m = typeof o.model === 'string' ? o.model : '';"
		+ "  return m + '\\n' + p;"
		+ "} catch (e) { return ''; }")
	private static native String parseRelaySkinPayload(String text);
}
