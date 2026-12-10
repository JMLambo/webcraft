package net.minecraft.world.item;

import java.util.List;
import java.util.Locale;
import java.util.function.Function;
import java.util.function.Supplier;
import net.minecraft.core.Holder;
import net.minecraft.core.registries.BuiltInRegistries;
import net.minecraft.network.chat.Component;
import net.minecraft.resources.Identifier;

/**
 * Package-level helper granting access to {@link CreativeModeTab.Output} (which is
 * package/protected in MC 26.3), cache invalidation, and vanilla-tab extra item injection
 * for dynamically registered mod creative tabs and items.
 */
public final class WebModCreativeTabHelper {

	private static volatile boolean extraHookInstalled;

	private WebModCreativeTabHelper() {
	}

	/** Invalidates cached CreativeModeTab contents so the next screen open or tick rebuilds all tabs and Search. */
	public static void invalidateTabCache() {
		CreativeModeTab.webInvalidateTabCache();
	}

	/** Installs the callback that appends dynamically injected mod items to vanilla (and search) creative tabs. */
	public static void installExtraItemsHook(final Function<Identifier, List<Identifier>> extraItemsLookup) {
		if (extraHookInstalled || extraItemsLookup == null) {
			return;
		}
		extraHookInstalled = true;
		CreativeModeTab.webSetExtraItemsHook((tab, output) -> {
			Identifier tabId = BuiltInRegistries.CREATIVE_MODE_TAB.getKey(tab);
			if (tabId == null) {
				return;
			}
			List<Identifier> extra = extraItemsLookup.apply(tabId);
			if (extra == null || extra.isEmpty()) {
				return;
			}
			CreativeModeTab.TabVisibility vis = tab.getType() == CreativeModeTab.Type.SEARCH
				? CreativeModeTab.TabVisibility.PARENT_TAB_ONLY
				: CreativeModeTab.TabVisibility.PARENT_AND_SEARCH_TABS;
			for (int i = 0; i < extra.size(); i++) {
				acceptItemSafely(output, extra.get(i), vis);
			}
		});
	}

	public static CreativeModeTab buildTab(
			final int column,
			final String title,
			final Supplier<ItemStack> iconSupplier,
			final Supplier<List<Identifier>> itemsSupplier) {
		return CreativeModeTab.builder(CreativeModeTab.Row.BOTTOM, column)
			.title(buildTabTitle(title))
			.icon(() -> safeIcon(iconSupplier))
			.displayItems((params, output) -> {
				List<Identifier> list = itemsSupplier.get();
				if (list != null) {
					for (int i = 0; i < list.size(); i++) {
						acceptItemSafely(output, list.get(i), CreativeModeTab.TabVisibility.PARENT_AND_SEARCH_TABS);
					}
				}
			})
			.build();
	}

	private static void acceptItemSafely(
			final CreativeModeTab.Output output,
			final Identifier itemLoc,
			final CreativeModeTab.TabVisibility vis) {
		if (itemLoc == null || !BuiltInRegistries.ITEM.containsKey(itemLoc)) {
			return;
		}
		Item it = BuiltInRegistries.ITEM.getValue(itemLoc);
		if (it == null || it == Items.AIR) {
			return;
		}
		Holder.Reference<Item> holder = it.builtInRegistryHolder();
		if (holder == null || !holder.areComponentsBound()) {
			return;
		}
		try {
			ItemStack stack = new ItemStack(it);
			if (!stack.isEmpty()) {
				output.webAcceptIfAbsent(stack, vis);
			}
		} catch (Throwable ignored) {
		}
	}

	private static ItemStack safeIcon(final Supplier<ItemStack> iconSupplier) {
		try {
			ItemStack stack = iconSupplier != null ? iconSupplier.get() : null;
			if (stack != null && !stack.isEmpty()) {
				return stack;
			}
		} catch (Throwable ignored) {
		}
		return new ItemStack(Items.BOOK);
	}

	private static Component buildTabTitle(final String raw) {
		if (raw == null || raw.isEmpty()) {
			return Component.literal("Modded Items");
		}
		if (raw.indexOf(' ') < 0 && raw.indexOf('.') > 0) {
			return Component.translatableWithFallback(raw, prettifyKey(raw));
		}
		return Component.literal(raw);
	}

	private static String prettifyKey(final String key) {
		String tail = key;
		int dot = tail.lastIndexOf('.');
		if (dot >= 0 && dot + 1 < tail.length()) {
			String suffix = tail.substring(dot + 1);
			if (("main".equals(suffix) || "tab".equals(suffix) || "items".equals(suffix) || "creative_tab".equals(suffix))
					&& dot > 0) {
				int prevDot = tail.lastIndexOf('.', dot - 1);
				tail = prevDot >= 0 ? tail.substring(prevDot + 1, dot) : tail.substring(0, dot);
			} else {
				tail = suffix;
			}
		}
		String[] parts = tail.split("[_\\-:.]+");
		StringBuilder sb = new StringBuilder(tail.length() + 4);
		for (String p : parts) {
			if (p.isEmpty()) {
				continue;
			}
			if (sb.length() > 0) {
				sb.append(' ');
			}
			sb.append(Character.toUpperCase(p.charAt(0)));
			if (p.length() > 1) {
				sb.append(p.substring(1).toLowerCase(Locale.ROOT));
			}
		}
		return sb.length() > 0 ? sb.toString() : key;
	}
}
