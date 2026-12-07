// minecraft-web by chiikabu (https://github.com/chiikabu)

package com.mojang.authlib.minecraft;

import java.net.InetAddress;
import java.util.UUID;

import com.mojang.authlib.GameProfile;
import com.mojang.authlib.exceptions.AuthenticationException;
import com.mojang.authlib.exceptions.AuthenticationUnavailableException;
import com.mojang.authlib.properties.Property;
import com.mojang.authlib.services.ProfileResult;
import net.minecraft.client.web.WebAccountVault;

public interface SessionService {
	String OFFICIAL_SESSION_JOIN_URL = "https://sessionserver.mojang.com/session/minecraft/join";

	void joinServer(UUID profileId, String authenticationToken, String serverId) throws AuthenticationException;

	/**
	 * Capability-scoped session join that delegates to {@link WebAccountVault} so real Mojang
	 * bearer tokens stay inside the sealed JS vault and are sent ONLY to Mojang's official session
	 * endpoint (or an authenticated relay).
	 */
	default void joinServerProtected(UUID profileId, String serverId) throws AuthenticationException {
		WebAccountVault.joinServerSyncOrThrow(profileId, serverId);
	}

	static boolean isAllowedSessionEndpoint(String url) {
		return WebAccountVault.isAllowedSessionEndpoint(url);
	}

	static String redactAuthenticationToken(String token) {
		if (token == null || token.isEmpty()) {
			return "";
		}
		if (token.startsWith(WebAccountVault.SENTINEL_PREFIX)) {
			return token;
		}
		return WebAccountVault.SENTINEL_PREFIX;
	}

	ProfileResult hasJoinedServer(String profileName, String serverId, InetAddress address)
			throws AuthenticationUnavailableException;

	Property getPackedTextures(GameProfile profile);

	MinecraftProfileTextures unpackTextures(Property packedTextures);

	default MinecraftProfileTextures getTextures(GameProfile profile) {
		Property packed = getPackedTextures(profile);
		return packed == null ? MinecraftProfileTextures.EMPTY : unpackTextures(packed);
	}

	ProfileResult fetchProfile(UUID profileId, boolean requireSecure);

	String getSecurePropertyValue(Property property) throws InsecurePublicKeyException;
}
