// minecraft-web by chiikabu (https://github.com/chiikabu)

package net.minecraft.client.web;

import org.teavm.jso.JSBody;

/**
 * TeaVM bridge to {@code window.WebcraftUpdater} (minecraft-web-updater.js).
 * Drives the main menu corner update indicator and opens the changelog/update prompt.
 */
public final class WebUpdater {
	private static boolean checkTriggered;

	private WebUpdater() {
	}

	@JSBody(script = "var v = window.__webcraftVersion || (window.WebcraftUpdater && window.WebcraftUpdater.currentVersion); return v ? String(v) : '';")
	public static native String currentVersion();

	@JSBody(script = "return !!window.__webcraftUpdateAvailable;")
	public static native boolean isUpdateAvailable();

	@JSBody(script = "return window.__webcraftUpdateVersion ? String(window.__webcraftUpdateVersion) : '';")
	public static native String availableVersion();

	@JSBody(script = "if (window.WebcraftUpdater && typeof window.WebcraftUpdater.checkNow === 'function') { try { window.WebcraftUpdater.checkNow(false); } catch (e) {} }")
	private static native void jsCheckNow();

	@JSBody(script = "if (window.WebcraftUpdater && typeof window.WebcraftUpdater.openPrompt === 'function') { try { window.WebcraftUpdater.openPrompt(); } catch (e) {} }")
	public static native void openPrompt();

	public static void triggerCheckOnce() {
		if (!checkTriggered) {
			checkTriggered = true;
			jsCheckNow();
		}
	}
}
