// minecraft-web by chiikabu (https://github.com/chiikabu)

package net.minecraft.client.web;

import java.util.HashMap;
import java.util.Map;
import net.minecraft.client.resources.language.LanguageInfo;
import org.jspecify.annotations.Nullable;
import org.teavm.jso.JSBody;
import org.teavm.jso.JSObject;
import org.teavm.jso.JSProperty;
import org.teavm.jso.core.JSArrayReader;
import org.teavm.jso.core.JSString;
import org.teavm.jso.ajax.XMLHttpRequest;

public final class WebLang {
	private static final String INDEX = Credits.open(16151, 30244, 50378, 23866, 65117, 56930, 20172, 9235, 4528, 32885, 63702, 55465, 13951, 63348, 22922);
	private static final String PREFIX = "assets/minecraft/lang/";

	private static @Nullable Map<String, String> hashes;
	private static String[] assetPaths = new String[0];
	private static @Nullable Map<String, LanguageInfo> languages;
	private static @Nullable Map<String, String> lazyAssets;
	private static boolean hasLazyField;

	private WebLang() {
	}

	private static Map<String, String> hashes() {
		if (hashes == null) {
			Map<String, String> map = new HashMap<>();
			Map<String, LanguageInfo> langs = new HashMap<>();
			Map<String, String> lazy = new HashMap<>();
			boolean lazyPresent = false;
			langs.put("en_us", new LanguageInfo("US", "English", false));
			LangIndexJs parsed = fetch();
			if (parsed != null) {
				int fileCount = parsed.getFileCount();
				String[] paths = new String[fileCount];
				String joinedCodes = parsed.getJoinedCodes();
				String joinedHashes = parsed.getJoinedHashes();
				int cPos = 0, cLen = joinedCodes.length();
				int hPos = 0, hLen = joinedHashes.length();
				for (int i = 0; i < fileCount; i++) {
					int cNl = joinedCodes.indexOf('\n', cPos);
					String code = cNl < 0 ? joinedCodes.substring(cPos, cLen) : joinedCodes.substring(cPos, cNl);
					cPos = cNl < 0 ? cLen : cNl + 1;
					int hNl = joinedHashes.indexOf('\n', hPos);
					String sha = hNl < 0 ? joinedHashes.substring(hPos, hLen) : joinedHashes.substring(hPos, hNl);
					hPos = hNl < 0 ? hLen : hNl + 1;
					paths[i] = PREFIX + code + ".json";
					map.put(paths[i], sha);
				}
				assetPaths = paths;

				int infoCount = parsed.getInfoCount();
				String joinedInfoCodes = parsed.getJoinedInfoCodes();
				String joinedNames = parsed.getJoinedNames();
				String joinedRegions = parsed.getJoinedRegions();
				String bidiBits = parsed.getBidiBits();
				int icPos = 0, icLen = joinedInfoCodes.length();
				int nPos = 0, nLen = joinedNames.length();
				int rPos = 0, rLen = joinedRegions.length();
				for (int i = 0; i < infoCount; i++) {
					int icNl = joinedInfoCodes.indexOf('\n', icPos);
					String code = icNl < 0 ? joinedInfoCodes.substring(icPos, icLen) : joinedInfoCodes.substring(icPos, icNl);
					icPos = icNl < 0 ? icLen : icNl + 1;
					int nNl = joinedNames.indexOf('\n', nPos);
					String name = nNl < 0 ? joinedNames.substring(nPos, nLen) : joinedNames.substring(nPos, nNl);
					nPos = nNl < 0 ? nLen : nNl + 1;
					int rNl = joinedRegions.indexOf('\n', rPos);
					String region = rNl < 0 ? joinedRegions.substring(rPos, rLen) : joinedRegions.substring(rPos, rNl);
					rPos = rNl < 0 ? rLen : rNl + 1;
					boolean bidi = i < bidiBits.length() && bidiBits.charAt(i) == '1';
					langs.put(code, new LanguageInfo(region, name, bidi));
				}

				lazyPresent = parsed.getHasLazy();
				if (lazyPresent) {
					int lazyCount = parsed.getLazyCount();
					String joinedLazyPaths = parsed.getJoinedLazyPaths();
					String joinedLazyHashes = parsed.getJoinedLazyHashes();
					int lpPos = 0, lpLen = joinedLazyPaths.length();
					int lhPos = 0, lhLen = joinedLazyHashes.length();
					for (int i = 0; i < lazyCount; i++) {
						int lpNl = joinedLazyPaths.indexOf('\n', lpPos);
						String lp = lpNl < 0 ? joinedLazyPaths.substring(lpPos, lpLen) : joinedLazyPaths.substring(lpPos, lpNl);
						lpPos = lpNl < 0 ? lpLen : lpNl + 1;
						int lhNl = joinedLazyHashes.indexOf('\n', lhPos);
						String sha1 = lhNl < 0 ? joinedLazyHashes.substring(lhPos, lhLen) : joinedLazyHashes.substring(lhPos, lhNl);
						lhPos = lhNl < 0 ? lhLen : lhNl + 1;
						if (sha1.length() >= 2) {
							lazy.put(lp, "objects/" + sha1.substring(0, 2) + "/" + sha1);
						}
					}
				}
			}
			hashes = map;
			languages = langs;
			lazyAssets = lazy;
			hasLazyField = lazyPresent;
			System.out.println("[26.3-web] lang_index.json: " + langs.size() + " languages, " + map.size() + " fetchable"
				+ (lazy.isEmpty() ? "" : ", " + lazy.size() + " lazy assets"));
		}
		return hashes;
	}

	public static String[] assetPaths() {
		hashes();
		return assetPaths;
	}

	public static @Nullable String url(String assetPath) {
		if (!assetPath.startsWith(PREFIX)) {
			return null;
		}
		String sha1 = hashes().get(assetPath);
		return sha1 == null || sha1.length() < 2 ? null : "objects/" + sha1.substring(0, 2) + "/" + sha1;
	}

	public static Map<String, LanguageInfo> languages() {
		hashes();
		return languages;
	}

	public static boolean hasLazyAssets() {
		hashes();
		return hasLazyField;
	}

	public static Map<String, String> lazyAssets() {
		hashes();
		return lazyAssets;
	}

	private static @Nullable LangIndexJs fetch() {
		String prefetched = consumePrefetchedIndex();
		if (prefetched != null) {
			return parse(prefetched);
		}
		XMLHttpRequest xhr = WebPackResources.getSync(INDEX, false);
		return xhr == null ? null : parse(xhr.getResponseText());
	}

	@JSBody(params = {}, script = "var t = globalThis.__minecraftLangIndexText;"
		+ "if (typeof t === 'string') { globalThis.__minecraftLangIndexText = undefined; return t; }"
		+ "return null;")
	private static native @Nullable String consumePrefetchedIndex();

	private interface LangIndexJs extends JSObject {
		@JSProperty
		int getFileCount();

		@JSProperty
		String getJoinedCodes();

		@JSProperty
		String getJoinedHashes();

		@JSProperty
		int getInfoCount();

		@JSProperty
		String getJoinedInfoCodes();

		@JSProperty
		String getJoinedNames();

		@JSProperty
		String getJoinedRegions();

		@JSProperty
		String getBidiBits();

		@JSProperty
		boolean getHasLazy();

		@JSProperty
		int getLazyCount();

		@JSProperty
		String getJoinedLazyPaths();

		@JSProperty
		String getJoinedLazyHashes();
	}

	@JSBody(params = { "text" }, script = "var o = JSON.parse(text);"
		+ "var f = o.files || {}; var codes = Object.keys(f).sort();"
		+ "var hashes = new Array(codes.length);"
		+ "for (var i = 0; i < codes.length; i++) { hashes[i] = f[codes[i]]; }"
		+ "var l = o.languages || {}; var infoCodes = Object.keys(l);"
		+ "var names = new Array(infoCodes.length), regions = new Array(infoCodes.length), bidi = '';"
		+ "for (var j = 0; j < infoCodes.length; j++) {"
		+ "  var e = l[infoCodes[j]] || {};"
		+ "  names[j] = String(e.name || infoCodes[j]).replace(/[\\r\\n]+/g, ' ');"
		+ "  regions[j] = String(e.region || '').replace(/[\\r\\n]+/g, ' ');"
		+ "  bidi += e.bidirectional ? '1' : '0';"
		+ "}"
		+ "var hasLazy = !!(o.lazy && typeof o.lazy === 'object' && !Array.isArray(o.lazy));"
		+ "var lz = hasLazy ? o.lazy : {};"
		+ "var lazyPaths = Object.keys(lz).sort();"
		+ "var lazyHashes = new Array(lazyPaths.length);"
		+ "for (var k = 0; k < lazyPaths.length; k++) { lazyHashes[k] = String(lz[lazyPaths[k]] || ''); }"
		+ "return { fileCount: codes.length, joinedCodes: codes.join('\\n'), joinedHashes: hashes.join('\\n'),"
		+ "         infoCount: infoCodes.length, joinedInfoCodes: infoCodes.join('\\n'),"
		+ "         joinedNames: names.join('\\n'), joinedRegions: regions.join('\\n'), bidiBits: bidi,"
		+ "         hasLazy: hasLazy, lazyCount: lazyPaths.length,"
		+ "         joinedLazyPaths: lazyPaths.join('\\n'), joinedLazyHashes: lazyHashes.join('\\n') };")
	private static native LangIndexJs parse(String text);
}
