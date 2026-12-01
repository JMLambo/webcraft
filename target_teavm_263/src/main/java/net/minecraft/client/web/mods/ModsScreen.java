package net.minecraft.client.web.mods;

import java.util.ArrayList;
import java.util.HashSet;
import java.util.LinkedHashSet;
import java.util.List;
import java.util.Locale;
import java.util.Set;
import net.minecraft.client.Minecraft;
import net.minecraft.client.Options;
import net.minecraft.client.gui.GuiGraphicsExtractor;
import net.minecraft.client.gui.components.Button;
import net.minecraft.client.gui.components.EditBox;
import net.minecraft.client.gui.components.ObjectSelectionList;
import net.minecraft.client.gui.screens.ConfirmScreen;
import net.minecraft.client.gui.screens.Screen;
import net.minecraft.client.input.KeyEvent;
import net.minecraft.client.input.MouseButtonEvent;
import net.minecraft.client.renderer.RenderPipelines;
import net.minecraft.network.chat.CommonComponents;
import net.minecraft.network.chat.Component;
import net.minecraft.resources.Identifier;
import org.jspecify.annotations.Nullable;

/**
 * Native Minecraft 26.3 Mods Manager &amp; Modrinth Browser screen:
 * <ul>
 *   <li><b>Installed</b> tab: manages installed {@code .js}, {@code .mcmod.zip}, and {@code .jar}
 *       mods with offline JVM-to-JS translation status, compatibility badges, multi-select bulk
 *       enable/disable/remove (checkboxes, Ctrl+Click, Shift+Click, Ctrl+A), {@code Add Mod...},
 *       and {@code Extract Pack} / {@code Full Bake} / {@code Reload Now}.</li>
 *   <li><b>Browse Modrinth</b> tab: searches all Modrinth mods directly (with automatic fallback),
 *       showing crisp {@code 32x32} thumbnails, outdated MC version warnings with install
 *       confirmation, automatic recursive Fabric dependency installation, pagination with scroll
 *       auto-load, and {@link ModrinthProjectScreen} version details.</li>
 * </ul>
 */
public class ModsScreen extends Screen {
	private static final Component TITLE = Component.literal("Mods");
	private static final String EMPTY_HINT =
		"Drag & drop any .jar, .js, or .mcmod.zip mod here, or switch to Browse Modrinth";
	private static final String EMPTY_HINT_LINE_1 = "Drag & drop any .jar, .js, or .mcmod.zip mod";
	private static final String EMPTY_HINT_LINE_2 = "or switch to Browse Modrinth above";

	private static final int TAB_INSTALLED = 0;
	private static final int TAB_MODRINTH = 1;

	private static final int HEADER_H = 30;
	private static final int TOOLBAR_H = 26;
	private static final int FOOTER_H_INSTALLED = 76;
	private static final int FOOTER_H_MODRINTH = 54;
	private static final int PAGE_SIZE = 20;

	// Refined authentic Minecraft palette
	private static final int COLOR_SUCCESS = 0xFF7CE88C;
	private static final int COLOR_DISABLED = 0xFF9E9E9E;
	private static final int COLOR_MUTED = 0xFFA4A4A4;
	private static final int COLOR_LIGHT = 0xFFD0D0D0;
	private static final int COLOR_DIM = 0xFF828282;
	private static final int COLOR_WHITE = -1;
	private static final int COLOR_ERROR = 0xFFFF6B6B;
	private static final int COLOR_AMBER = 0xFFF5C156;
	private static final int COLOR_SKY = 0xFF7AD7F0;

	private static final String[] SORT_KEYS = { "downloads", "relevance", "updated", "newest" };
	private static final String[] SORT_LABELS = { "Downloads", "Relevance", "Updated", "Newest" };

	private final Screen lastScreen;

	// Shared top header controls (authentic Minecraft tab buttons)
	private int activeTab = TAB_INSTALLED;
	private @Nullable Button installedTabButton;
	private @Nullable Button modrinthTabButton;

	// Installed tab state
	private @Nullable ModList modList;
	private final Set<String> checkedFiles = new LinkedHashSet<>();
	private int lastCheckedIndex = -1;
	private @Nullable Button selectAllButton;
	private @Nullable Button clearSelectButton;
	private @Nullable Button enableButton;
	private @Nullable Button disableButton;
	private @Nullable Button actionButton;
	private @Nullable Button removeButton;
	private @Nullable String transientStatus;
	private final Runnable liveListener = this::onLiveUpdate;
	private int lastModListCount = -1;
	private String lastModListSignature = "";

	// Modrinth Browse tab state (persisted across resizes & sub-screens)
	private @Nullable EditBox searchBox;
	private @Nullable Button clearSearchButton;
	private @Nullable Button sortFilterButton;
	private @Nullable ModrinthList modrinthList;
	private @Nullable Button mrInstallButton;
	private @Nullable Button mrDetailsButton;
	private @Nullable Button mrRefreshButton;

	private String searchQuery = "";
	private String lastSearchedQuery = "";
	private int sortIdx;
	private boolean userPinnedSort;
	private int activeSearchGen;
	private final List<ModrinthClient.ProjectHit> browseHits = new ArrayList<>();
	private int browseTotalHits;
	private boolean browseHasMore;
	private boolean browseLoading;
	private boolean browseLoadingMore;
	private boolean browseLoadMoreFailed;
	private boolean browseInitialized;
	private String browseStatus = "";
	private int browseStatusColor = COLOR_MUTED;
	private int searchDebounceTicks = -1;
	private boolean mrInstalling;
	private int mrProgressLoaded;
	private int mrProgressTotal;
	private String mrInstallingTitle = "";

	public ModsScreen(final Screen lastScreen, final Options options) {
		super(TITLE);
		this.lastScreen = lastScreen;
	}

	/** Convenience factory matching {@code Function<Screen, Screen>} title-screen hooks. */
	public static ModsScreen create(final Screen lastScreen) {
		return new ModsScreen(lastScreen, Minecraft.getInstance().options);
	}

	@Override
	protected void init() {
		int tabGap = 6;
		int tab1W = 104;
		int tab2W = 114;
		int tabsTotalW = tab1W + tabGap + tab2W;
		int tabsLeft = Math.max(8, (this.width - tabsTotalW) / 2);

		int installedCount = WebMods.listMods().size();
		this.installedTabButton = this.addRenderableWidget(
			Button.builder(Component.literal("Installed (" + installedCount + ")"), b -> this.switchTab(TAB_INSTALLED))
				.bounds(tabsLeft, 6, tab1W, 20).build());
		this.modrinthTabButton = this.addRenderableWidget(
			Button.builder(Component.literal("Browse Modrinth"), b -> this.switchTab(TAB_MODRINTH))
				.bounds(tabsLeft + tab1W + tabGap, 6, tab2W, 20).build());

		// Clear stale tab widget pointers before constructing active tab
		this.modList = null;
		this.selectAllButton = null;
		this.clearSelectButton = null;
		this.enableButton = null;
		this.disableButton = null;
		this.actionButton = null;
		this.removeButton = null;
		this.searchBox = null;
		this.clearSearchButton = null;
		this.sortFilterButton = null;
		this.modrinthList = null;
		this.mrInstallButton = null;
		this.mrDetailsButton = null;
		this.mrRefreshButton = null;

		if (this.activeTab == TAB_INSTALLED) {
			this.initInstalledTab();
		} else {
			this.initModrinthTab();
		}
		this.updateTabStyles();
	}

	private void initInstalledTab() {
		int listTop = HEADER_H + 2;
		int listH = Math.max(48, this.height - listTop - FOOTER_H_INSTALLED);
		this.modList = new ModList(this.minecraft, this.width, listH, listTop);
		this.addRenderableWidget(this.modList);

		int row1Y = this.height - 48;
		int row2Y = this.height - 24;

		int gap = 4;
		int wSelectAll = 64;
		int wClear = 44;
		int wEnable = 74;
		int wDisable = 76;
		int wRemove = 78;
		int total1 = wSelectAll + gap + wClear + gap + wEnable + gap + wDisable + gap + wRemove;
		int x1 = Math.max(4, (this.width - total1) / 2);
		this.selectAllButton = this.addRenderableWidget(
			Button.builder(Component.literal("Select All"), b -> this.selectAllMods())
				.bounds(x1, row1Y, wSelectAll, 20).build());
		int rx = x1 + wSelectAll + gap;
		this.clearSelectButton = this.addRenderableWidget(
			Button.builder(Component.literal("Clear"), b -> this.clearCheckedMods())
				.bounds(rx, row1Y, wClear, 20).build());
		rx += wClear + gap;
		this.enableButton = this.addRenderableWidget(
			Button.builder(Component.literal("Enable"), b -> this.enableTargetMods())
				.bounds(rx, row1Y, wEnable, 20).build());
		rx += wEnable + gap;
		this.disableButton = this.addRenderableWidget(
			Button.builder(Component.literal("Disable"), b -> this.disableTargetMods())
				.bounds(rx, row1Y, wDisable, 20).build());
		rx += wDisable + gap;
		this.removeButton = this.addRenderableWidget(
			Button.builder(Component.literal("Remove"), b -> this.removeTargetMods())
				.bounds(rx, row1Y, wRemove, 20).build());

		int wAdd = 78;
		int wAction = 104;
		int wDone = 72;
		int total2 = wAdd + 6 + wAction + 6 + wDone;
		int x2 = Math.max(4, (this.width - total2) / 2);
		this.addRenderableWidget(
			Button.builder(Component.literal("Add Mod..."), b -> WebMods.chooseMod(this::onModAdded))
				.bounds(x2, row2Y, wAdd, 20).build());
		this.actionButton = this.addRenderableWidget(
			Button.builder(Component.literal("Extract Pack"), b -> this.onActionButton())
				.bounds(x2 + wAdd + 6, row2Y, wAction, 20).build());
		this.addRenderableWidget(
			Button.builder(CommonComponents.GUI_DONE, b -> this.onClose())
				.bounds(x2 + wAdd + 6 + wAction + 6, row2Y, wDone, 20).build());

		this.updateButtons();
	}

	private void initModrinthTab() {
		int barW = Math.min(this.width - 16, 448);
		int barL = (this.width - barW) / 2;
		int barY = HEADER_H + 3;

		int clearW = 18;
		int sortW = 76;
		int gap = 4;
		int searchW = Math.max(100, barW - (clearW + sortW + gap * 2));

		this.searchBox = new EditBox(this.font, barL, barY, searchW, 20, Component.literal("Search Modrinth"));
		this.searchBox.setMaxLength(120);
		this.searchBox.setValue(this.searchQuery);
		this.searchBox.setHint(Component.literal("Search Modrinth mods (Ctrl+F)...").withColor(COLOR_DIM));
		this.searchBox.setResponder(this::onSearchInputChanged);
		this.addRenderableWidget(this.searchBox);

		int bx = barL + searchW + gap;
		this.clearSearchButton = this.addRenderableWidget(
			Button.builder(Component.literal("X"), b -> this.clearSearch())
				.bounds(bx, barY, clearW, 20).build());
		this.clearSearchButton.active = !this.searchQuery.isEmpty();
		bx += clearW + gap;

		this.sortFilterButton = this.addRenderableWidget(
			Button.builder(Component.literal(SORT_LABELS[this.sortIdx]), b -> this.cycleSort())
				.bounds(bx, barY, sortW, 20).build());

		int listTop = HEADER_H + TOOLBAR_H + 2;
		int listH = Math.max(48, this.height - listTop - FOOTER_H_MODRINTH);
		this.modrinthList = new ModrinthList(this.minecraft, this.width, listH, listTop);
		this.addRenderableWidget(this.modrinthList);

		int btnY = this.height - 26;
		int totalW = 80 + 4 + 78 + 4 + 64 + 4 + 60;
		int x = (this.width - totalW) / 2;
		this.mrInstallButton = this.addRenderableWidget(
			Button.builder(Component.literal("Install"), b -> this.quickInstallSelected(false))
				.bounds(x, btnY, 80, 20).build());
		this.mrDetailsButton = this.addRenderableWidget(
			Button.builder(Component.literal("Details..."), b -> this.openSelectedDetails())
				.bounds(x + 84, btnY, 78, 20).build());
		this.mrRefreshButton = this.addRenderableWidget(
			Button.builder(Component.literal("Refresh"), b -> {
				ModrinthClient.clearFailedThumbnails();
				this.startModrinthSearch(false);
			})
				.bounds(x + 166, btnY, 64, 20).build());
		this.addRenderableWidget(
			Button.builder(CommonComponents.GUI_DONE, b -> this.onClose())
				.bounds(x + 234, btnY, 60, 20).build());

		if (!this.browseInitialized || !this.searchQuery.trim().equals(this.lastSearchedQuery)) {
			this.browseInitialized = true;
			this.startModrinthSearch(false);
		} else {
			this.modrinthList.rebuildFromState(false);
		}
		this.updateModrinthButtons();
	}

	private void switchTab(final int tab) {
		if (this.activeTab == tab) {
			return;
		}
		this.activeTab = tab;
		this.rebuildWidgets();
	}

	private void updateTabStyles() {
		int count = WebMods.listMods().size();
		if (this.installedTabButton != null) {
			this.installedTabButton.setMessage(Component.literal("Installed (" + count + ")"));
			this.installedTabButton.active = this.activeTab != TAB_INSTALLED;
		}
		if (this.modrinthTabButton != null) {
			this.modrinthTabButton.setMessage(Component.literal("Browse Modrinth"));
			this.modrinthTabButton.active = this.activeTab != TAB_MODRINTH;
		}
	}

	@Override
	public void added() {
		super.added();
		WebMods.setOnChanged(this.liveListener);
		WebMods.probeBuilderIfNeeded();
		this.updateTabStyles();
		if (this.activeTab == TAB_INSTALLED) {
			this.updateButtons();
		} else {
			this.updateModrinthButtons();
		}
	}

	@Override
	public void removed() {
		WebMods.clearOnChanged(this.liveListener);
		super.removed();
	}

	@Override
	public void tick() {
		super.tick();
		if (this.activeTab == TAB_MODRINTH && this.searchDebounceTicks > 0) {
			this.searchDebounceTicks--;
			if (this.searchDebounceTicks == 0) {
				this.searchDebounceTicks = -1;
				this.startModrinthSearch(false);
			}
		}
	}

	@Override
	public boolean keyPressed(final KeyEvent event) {
		if (this.activeTab == TAB_INSTALLED) {
			if (event.isSelectAll()) {
				List<WebMods.InstalledMod> all = WebMods.listMods();
				if (!all.isEmpty()) {
					if (this.checkedFiles.size() >= all.size()) {
						this.clearCheckedMods();
					} else {
						this.selectAllMods();
					}
					return true;
				}
			}
			if (event.key() == 32 && this.modList != null && this.getFocused() == this.modList) {
				ModList.Entry sel = this.modList.getSelected();
				if (sel != null && sel.mod != null) {
					int idx = this.modList.children().indexOf(sel);
					this.toggleCheckedMod(sel.mod.file, idx);
					return true;
				}
			}
		} else if (this.activeTab == TAB_MODRINTH) {
			// Ctrl+F focuses the Modrinth search bar
			if (event.hasControlDown() && event.key() == 70 && this.searchBox != null) {
				this.setFocused(this.searchBox);
				return true;
			}
			// Esc clears search text first when focused & non-empty
			if (event.isEscape() && this.searchBox != null && this.getFocused() == this.searchBox && !this.searchQuery.isEmpty()) {
				this.clearSearch();
				return true;
			}
			if (this.searchBox != null && this.getFocused() == this.searchBox && event.isConfirmation()) {
				this.searchDebounceTicks = -1;
				this.startModrinthSearch(false);
				return true;
			}
			if (event.isConfirmation() && !this.mrInstalling && (this.searchBox == null || this.getFocused() != this.searchBox) && this.selectedHit() != null) {
				this.openSelectedDetails();
				return true;
			}
		}
		return super.keyPressed(event);
	}

	@Override
	public void onClose() {
		WebMods.clearOnChanged(this.liveListener);
		this.minecraft.gui.setScreen(this.lastScreen);
	}

	@Override
	public void extractRenderState(final GuiGraphicsExtractor graphics, final int mouseX, final int mouseY, final float a) {
		super.extractRenderState(graphics, mouseX, mouseY, a);

		int maxStatusW = Math.max(40, Math.min(this.width - 16, 444));
		if (this.activeTab == TAB_INSTALLED) {
			Component st = this.statusText();
			String raw = st.getString();
			int color = st.getStyle().getColor() != null ? (0xFF000000 | st.getStyle().getColor().getValue()) : COLOR_MUTED;
			graphics.centeredText(this.font, fitText(raw, maxStatusW), this.width / 2, this.height - 64, color);
		} else {
			if (this.mrInstalling) {
				int barW = Math.min(maxStatusW - 24, 300);
				int barX = (this.width - barW) / 2;
				int barY = this.height - 35;
				graphics.fill(barX, barY, barX + barW, barY + 5, 0xFF202020);
				graphics.outline(barX, barY, barW, 5, 0xFF555555);
				if (this.mrProgressTotal > 0) {
					int fillW = (int) Math.min(barW - 2, ((long) this.mrProgressLoaded * (barW - 2)) / this.mrProgressTotal);
					if (fillW > 0) {
						graphics.fill(barX + 1, barY + 1, barX + 1 + fillW, barY + 4, COLOR_SUCCESS);
					}
				} else {
					int pulse = (int) ((System.currentTimeMillis() / 12L) % Math.max(1, barW - 40));
					int segW = Math.min(barW - 2, 36);
					graphics.fill(barX + 1 + pulse, barY + 1, Math.min(barX + barW - 1, barX + 1 + pulse + segW), barY + 4, COLOR_SUCCESS);
				}
				graphics.centeredText(this.font, fitText(this.browseStatus, maxStatusW), this.width / 2, this.height - 47, this.browseStatusColor);
			} else if (!this.browseStatus.isEmpty()) {
				graphics.centeredText(this.font, fitText(this.browseStatus, maxStatusW), this.width / 2, this.height - 43, this.browseStatusColor);
			}
		}
	}

	private void onSearchInputChanged(final String value) {
		String next = value == null ? "" : value;
		if (next.equals(this.searchQuery)) {
			return;
		}
		String prevTrimmed = this.searchQuery.trim();
		String nextTrimmed = next.trim();
		boolean wasEmpty = prevTrimmed.isEmpty();
		boolean nowEmpty = nextTrimmed.isEmpty();
		this.searchQuery = next;
		if (this.clearSearchButton != null) {
			this.clearSearchButton.active = !next.isEmpty();
		}
		// Auto-switch sort to Relevance when typing a query, and back to Downloads when cleared
		if (!this.userPinnedSort) {
			if (wasEmpty && !nowEmpty && this.sortIdx == 0) {
				this.sortIdx = 1; // Relevance
				if (this.sortFilterButton != null) {
					this.sortFilterButton.setMessage(Component.literal(SORT_LABELS[this.sortIdx]));
				}
			} else if (!wasEmpty && nowEmpty && this.sortIdx == 1) {
				this.sortIdx = 0; // Downloads
				if (this.sortFilterButton != null) {
					this.sortFilterButton.setMessage(Component.literal(SORT_LABELS[this.sortIdx]));
				}
			}
		}
		if (nowEmpty) {
			this.userPinnedSort = false;
		}
		if (!nextTrimmed.equals(prevTrimmed) || !nextTrimmed.equals(this.lastSearchedQuery)) {
			this.searchDebounceTicks = 6;
		}
	}

	private void clearSearch() {
		if (this.searchQuery.isEmpty()) {
			return;
		}
		this.searchQuery = "";
		this.userPinnedSort = false;
		if (this.sortIdx == 1) {
			this.sortIdx = 0;
			if (this.sortFilterButton != null) {
				this.sortFilterButton.setMessage(Component.literal(SORT_LABELS[this.sortIdx]));
			}
		}
		if (this.searchBox != null) {
			this.searchBox.setValue("");
		}
		if (this.clearSearchButton != null) {
			this.clearSearchButton.active = false;
		}
		this.searchDebounceTicks = -1;
		this.startModrinthSearch(false);
	}

	private void cycleSort() {
		this.sortIdx = (this.sortIdx + 1) % SORT_KEYS.length;
		this.userPinnedSort = true;
		if (this.sortFilterButton != null) {
			this.sortFilterButton.setMessage(Component.literal(SORT_LABELS[this.sortIdx]));
		}
		this.startModrinthSearch(false);
	}

	private void startModrinthSearch(final boolean loadMore) {
		if (loadMore && (this.browseLoading || this.browseLoadingMore || !this.browseHasMore)) {
			return;
		}
		final String q = this.searchQuery.trim();
		int offset = loadMore ? this.browseHits.size() : 0;
		final int gen = ModrinthClient.nextSearchGeneration();
		this.activeSearchGen = gen;
		this.searchDebounceTicks = -1;
		this.browseLoadMoreFailed = false;

		if (loadMore) {
			this.browseLoadingMore = true;
			this.browseStatus = "Loading more mods...";
			this.browseStatusColor = COLOR_MUTED;
			if (this.modrinthList != null) {
				this.modrinthList.rebuildFromState(false);
			}
		} else {
			this.lastSearchedQuery = q;
			this.browseLoading = true;
			this.browseLoadingMore = false;
			this.browseHits.clear();
			this.browseTotalHits = 0;
			this.browseHasMore = false;
			this.browseStatus = q.isEmpty() ? "Loading Modrinth mods..." : ("Searching Modrinth for \"" + q + "\"...");
			this.browseStatusColor = COLOR_MUTED;
			if (this.modrinthList != null) {
				this.modrinthList.rebuildFromState(true);
			}
		}
		this.updateModrinthButtons();

		String sortKey = SORT_KEYS[this.sortIdx];
		ModrinthClient.search(
			gen,
			q,
			"mod",
			"any",
			sortKey,
			offset,
			PAGE_SIZE,
			res -> {
				if (gen != this.activeSearchGen) {
					return;
				}
				this.browseLoading = false;
				this.browseLoadingMore = false;
				this.browseLoadMoreFailed = false;
				if (!loadMore) {
					this.browseHits.clear();
					this.browseHits.addAll(res.hits);
				} else {
					Set<String> seen = new HashSet<>(this.browseHits.size() + res.hits.size());
					for (ModrinthClient.ProjectHit existing : this.browseHits) {
						seen.add(existing.id);
					}
					for (ModrinthClient.ProjectHit incoming : res.hits) {
						if (seen.add(incoming.id)) {
							this.browseHits.add(incoming);
						}
					}
				}
				this.browseTotalHits = res.totalHits;
				this.browseHasMore = res.hasMore() && (!loadMore || !res.hits.isEmpty());

				if (this.browseHits.isEmpty()) {
					this.browseStatus = q.isEmpty() ? "No mods found" : ("No mods matched \"" + q + "\"");
					this.browseStatusColor = COLOR_AMBER;
				} else {
					this.browseStatus = "Showing " + this.browseHits.size() + " of "
						+ ModrinthClient.formatCount(this.browseTotalHits) + " mods";
					this.browseStatusColor = COLOR_MUTED;
				}
				if (this.modrinthList != null) {
					this.modrinthList.rebuildFromState(!loadMore);
				}
				this.updateTabStyles();
				this.updateModrinthButtons();
			},
			err -> {
				if (gen != this.activeSearchGen) {
					return;
				}
				this.browseLoading = false;
				this.browseLoadingMore = false;
				if (loadMore) {
					this.browseLoadMoreFailed = true;
				}
				this.browseStatus = err;
				this.browseStatusColor = COLOR_ERROR;
				if (this.modrinthList != null) {
					this.modrinthList.rebuildFromState(false);
				}
				this.updateTabStyles();
				this.updateModrinthButtons();
			});
	}

	private ModrinthClient.@Nullable ProjectHit selectedHit() {
		if (this.modrinthList == null || this.modrinthList.getSelected() == null) {
			return null;
		}
		return this.modrinthList.getSelected().hit;
	}

	private void openSelectedDetails() {
		ModrinthClient.ProjectHit hit = this.selectedHit();
		if (hit == null) {
			return;
		}
		this.minecraft.gui.setScreen(new ModrinthProjectScreen(this, hit));
	}

	private void quickInstallSelected(final boolean confirmedOutdated) {
		if (this.mrInstalling) {
			return;
		}
		ModrinthClient.ProjectHit hit = this.selectedHit();
		if (hit == null) {
			return;
		}
		final String title = hit.title.isEmpty() ? hit.slug : hit.title;
		final boolean isOutdated = hit.isOutdatedMcVersion();
		final String targetMc = hit.latestMcVersion();
		if (!confirmedOutdated && isOutdated) {
			this.minecraft.gui.setScreen(new ConfirmScreen(
				accepted -> {
					this.minecraft.gui.setScreen(this);
					if (accepted) {
						this.quickInstallSelected(true);
					}
				},
				Component.literal("Outdated MC Version").withColor(COLOR_AMBER),
				Component.literal(title + " targets MC " + targetMc
					+ " instead of 26.3 and may have compatibility issues. Install anyway?"),
				Component.literal("Install Anyway"),
				CommonComponents.GUI_CANCEL));
			return;
		}
		this.mrInstalling = true;
		this.mrProgressLoaded = 0;
		this.mrProgressTotal = 0;
		this.mrInstallingTitle = title;
		this.browseStatus = "Resolving dependencies for " + this.mrInstallingTitle + "...";
		this.browseStatusColor = COLOR_SKY;
		this.updateModrinthButtons();

		ModrinthClient.quickInstall(
			hit,
			(label, step, totalSteps, loaded, total) -> {
				this.mrProgressLoaded = loaded;
				this.mrProgressTotal = total;
				String stepTag = totalSteps > 1 ? ("[" + step + "/" + totalSteps + "] ") : "";
				if (step == 0) {
					this.browseStatus = label;
				} else if (total > 0) {
					int pct = (int) Math.min(100L, (loaded * 100L) / total);
					this.browseStatus = stepTag + "Downloading " + label + " (" + pct + "% - " + formatBytes(loaded) + ")";
				} else {
					this.browseStatus = stepTag + "Downloading " + label + " (" + formatBytes(loaded) + ")";
				}
			},
			(ok, msg) -> {
				this.mrInstalling = false;
				this.mrProgressLoaded = 0;
				this.mrProgressTotal = 0;
				if (ok && isOutdated) {
					this.browseStatus = msg + " (MC " + targetMc + " - may have issues)";
					this.browseStatusColor = COLOR_AMBER;
				} else {
					this.browseStatus = msg;
					this.browseStatusColor = ok ? COLOR_SUCCESS : COLOR_ERROR;
				}
				this.updateTabStyles();
				this.updateModrinthButtons();
			});
	}

	private void updateModrinthButtons() {
		ModrinthClient.ProjectHit hit = this.selectedHit();
		if (this.mrInstallButton != null) {
			if (this.mrInstalling) {
				this.mrInstallButton.setMessage(Component.literal("Installing..."));
				this.mrInstallButton.active = false;
			} else if (hit != null) {
				boolean installed = ModrinthClient.isInstalled(hit);
				this.mrInstallButton.setMessage(Component.literal(installed ? "Reinstall" : "Install"));
				this.mrInstallButton.active = true;
			} else {
				this.mrInstallButton.setMessage(Component.literal("Install"));
				this.mrInstallButton.active = false;
			}
		}
		if (this.mrDetailsButton != null) {
			this.mrDetailsButton.active = hit != null && !this.mrInstalling;
		}
		if (this.mrRefreshButton != null) {
			this.mrRefreshButton.active = !this.browseLoading && !this.mrInstalling;
		}
	}

	private WebMods.@Nullable InstalledMod selectedMod() {
		if (this.modList == null || this.modList.getSelected() == null) {
			return null;
		}
		return this.modList.getSelected().mod;
	}

	private void pruneCheckedFiles(final List<WebMods.InstalledMod> all) {
		if (this.checkedFiles.isEmpty()) {
			return;
		}
		Set<String> valid = new HashSet<>(all.size());
		for (WebMods.InstalledMod m : all) {
			valid.add(m.file);
		}
		this.checkedFiles.retainAll(valid);
		if (this.checkedFiles.isEmpty()) {
			this.lastCheckedIndex = -1;
		}
	}

	private void selectAllMods() {
		this.transientStatus = null;
		List<WebMods.InstalledMod> all = WebMods.listMods();
		this.checkedFiles.clear();
		for (WebMods.InstalledMod m : all) {
			this.checkedFiles.add(m.file);
		}
		this.lastCheckedIndex = all.isEmpty() ? -1 : all.size() - 1;
		this.updateButtons();
	}

	private void clearCheckedMods() {
		this.transientStatus = null;
		this.checkedFiles.clear();
		this.lastCheckedIndex = -1;
		this.updateButtons();
	}

	private void toggleCheckedMod(final String file, final int index) {
		this.transientStatus = null;
		if (!this.checkedFiles.remove(file)) {
			this.checkedFiles.add(file);
		}
		this.lastCheckedIndex = index;
		this.updateButtons();
	}

	private void selectModRange(final int fromIdx, final int toIdx) {
		if (this.modList == null) {
			return;
		}
		List<ModList.Entry> entries = this.modList.children();
		int lo = Math.max(0, Math.min(fromIdx, toIdx));
		int hi = Math.min(entries.size() - 1, Math.max(fromIdx, toIdx));
		this.transientStatus = null;
		for (int i = lo; i <= hi; i++) {
			WebMods.InstalledMod m = entries.get(i).mod;
			if (m != null) {
				this.checkedFiles.add(m.file);
			}
		}
		this.lastCheckedIndex = toIdx;
		this.updateButtons();
	}

	private void onModAdded() {
		this.transientStatus = WebMods.status();
		this.refreshInstalled(null);
	}

	private static String modListSignature(final List<WebMods.InstalledMod> all) {
		StringBuilder sig = new StringBuilder();
		for (WebMods.InstalledMod m : all) {
			sig.append(m.file).append(':')
				.append(m.enabled ? '1' : '0')
				.append(m.jvmTranslated ? 'J' : '-')
				.append(m.jvmHasUnsupportedMixins ? 'P' : '-')
				.append(m.runtimeError.isEmpty() ? '0' : 'E')
				.append('|');
		}
		return sig.toString();
	}

	private void onLiveUpdate() {
		List<WebMods.InstalledMod> all = WebMods.listMods();
		this.pruneCheckedFiles(all);
		String nextSig = modListSignature(all);
		if (all.size() != this.lastModListCount || !nextSig.equals(this.lastModListSignature)) {
			WebMods.InstalledMod cur = this.selectedMod();
			String keep = cur == null ? null : cur.file;
			this.lastModListCount = all.size();
			this.lastModListSignature = nextSig;
			if (this.modList != null) {
				this.modList.reload(keep);
			}
		}
		if (!WebMods.buildStatus().isEmpty()) {
			this.transientStatus = null;
		}
		this.updateTabStyles();
		this.updateButtons();
	}

	private void refreshInstalled(final @Nullable String keepFile) {
		if (this.modList != null) {
			this.modList.reload(keepFile);
		}
		this.updateTabStyles();
		this.updateButtons();
	}

	private void toggleSingleMod(final WebMods.InstalledMod mod) {
		if (!mod.isToggleable()) {
			return;
		}
		WebMods.setEnabled(mod.file, !mod.enabled);
		this.transientStatus = WebMods.status();
		this.refreshInstalled(mod.file);
	}

	private void enableTargetMods() {
		List<WebMods.InstalledMod> all = WebMods.listMods();
		this.pruneCheckedFiles(all);
		WebMods.InstalledMod cur = this.selectedMod();
		String keep = cur != null ? cur.file : null;
		if (!this.checkedFiles.isEmpty()) {
			List<String> targets = new ArrayList<>();
			for (WebMods.InstalledMod m : all) {
				if (this.checkedFiles.contains(m.file) && m.isToggleable() && !m.enabled) {
					targets.add(m.file);
				}
			}
			if (targets.isEmpty()) {
				return;
			}
			WebMods.setEnabledBatch(targets, true);
			this.transientStatus = WebMods.status();
			this.refreshInstalled(keep);
			return;
		}
		if (cur == null || !cur.isToggleable() || cur.enabled) {
			return;
		}
		WebMods.setEnabled(cur.file, true);
		this.transientStatus = WebMods.status();
		this.refreshInstalled(cur.file);
	}

	private void disableTargetMods() {
		List<WebMods.InstalledMod> all = WebMods.listMods();
		this.pruneCheckedFiles(all);
		WebMods.InstalledMod cur = this.selectedMod();
		String keep = cur != null ? cur.file : null;
		if (!this.checkedFiles.isEmpty()) {
			List<String> targets = new ArrayList<>();
			for (WebMods.InstalledMod m : all) {
				if (this.checkedFiles.contains(m.file) && m.isToggleable() && m.enabled) {
					targets.add(m.file);
				}
			}
			if (targets.isEmpty()) {
				return;
			}
			WebMods.setEnabledBatch(targets, false);
			this.transientStatus = WebMods.status();
			this.refreshInstalled(keep);
			return;
		}
		if (cur == null || !cur.isToggleable() || !cur.enabled) {
			return;
		}
		WebMods.setEnabled(cur.file, false);
		this.transientStatus = WebMods.status();
		this.refreshInstalled(cur.file);
	}

	private void onActionButton() {
		if (WebMods.buildReadyForReload() || WebMods.profileNeedsReload()) {
			WebMods.reloadNow();
			return;
		}
		if (WebMods.isBuilding()) {
			return;
		}
		WebMods.InstalledMod mod = this.selectedMod();
		if (mod != null && mod.canRunViaTranslator()) {
			if (WebMods.isBuilderConnected()) {
				this.rebuildMods();
				return;
			}
			if (mod.canExtractPack()) {
				this.extractSelected();
			}
			return;
		}
		if (mod != null && mod.canExtractPack()) {
			this.extractSelected();
			return;
		}
		if (WebMods.hasFabricMods() && WebMods.isBuilderConnected()) {
			this.rebuildMods();
		}
	}

	private void rebuildMods() {
		WebMods.triggerRebuild();
		this.transientStatus = WebMods.status();
		this.updateButtons();
	}

	private void extractSelected() {
		WebMods.InstalledMod mod = this.selectedMod();
		if (mod == null || !mod.canExtractPack()) {
			return;
		}
		WebMods.extractPack(mod.file);
		this.transientStatus = WebMods.status();
		this.refreshInstalled(mod.file);
	}

	private void removeTargetMods() {
		List<WebMods.InstalledMod> all = WebMods.listMods();
		this.pruneCheckedFiles(all);
		if (!this.checkedFiles.isEmpty()) {
			List<String> targets = new ArrayList<>(this.checkedFiles);
			this.checkedFiles.clear();
			this.lastCheckedIndex = -1;
			WebMods.removeBatch(targets);
			this.transientStatus = WebMods.status();
			this.refreshInstalled(null);
			return;
		}
		WebMods.InstalledMod mod = this.selectedMod();
		if (mod == null) {
			return;
		}
		WebMods.remove(mod.file);
		this.transientStatus = WebMods.status();
		this.refreshInstalled(null);
	}

	private void updateButtons() {
		List<WebMods.InstalledMod> all = WebMods.listMods();
		this.pruneCheckedFiles(all);
		WebMods.InstalledMod mod = this.selectedMod();
		int checkedCount = this.checkedFiles.size();

		if (this.selectAllButton != null) {
			this.selectAllButton.active = !all.isEmpty() && checkedCount < all.size();
		}
		if (this.clearSelectButton != null) {
			this.clearSelectButton.active = checkedCount > 0;
		}

		if (checkedCount > 0) {
			int canEnable = 0;
			int canDisable = 0;
			for (WebMods.InstalledMod m : all) {
				if (!this.checkedFiles.contains(m.file) || !m.isToggleable()) {
					continue;
				}
				if (m.enabled) {
					canDisable++;
				} else {
					canEnable++;
				}
			}
			if (this.enableButton != null) {
				this.enableButton.setMessage(Component.literal(canEnable > 0 ? ("Enable (" + canEnable + ")") : "Enable"));
				this.enableButton.active = canEnable > 0;
			}
			if (this.disableButton != null) {
				this.disableButton.setMessage(Component.literal(canDisable > 0 ? ("Disable (" + canDisable + ")") : "Disable"));
				this.disableButton.active = canDisable > 0;
			}
			if (this.removeButton != null) {
				this.removeButton.setMessage(Component.literal("Remove (" + checkedCount + ")"));
				this.removeButton.active = true;
			}
		} else {
			if (this.enableButton != null) {
				this.enableButton.setMessage(Component.literal("Enable"));
				this.enableButton.active = mod != null && mod.isToggleable() && !mod.enabled;
			}
			if (this.disableButton != null) {
				this.disableButton.setMessage(Component.literal("Disable"));
				this.disableButton.active = mod != null && mod.isToggleable() && mod.enabled;
			}
			if (this.removeButton != null) {
				this.removeButton.setMessage(Component.literal("Remove"));
				this.removeButton.active = mod != null;
			}
		}

		if (this.actionButton != null) {
			if (WebMods.buildReadyForReload() || WebMods.profileNeedsReload()) {
				boolean inWorld = this.minecraft != null && this.minecraft.level != null;
				String label = inWorld ? "Save & Reload" : "Reload Now";
				this.actionButton.setMessage(Component.literal(label).withColor(COLOR_SUCCESS));
				this.actionButton.active = true;
			} else if (WebMods.isBuilding()) {
				this.actionButton.setMessage(Component.literal("Building...").withColor(COLOR_AMBER));
				this.actionButton.active = false;
			} else if (mod != null && mod.canRunViaTranslator()) {
				if (WebMods.isBuilderConnected()) {
					this.actionButton.setMessage(Component.literal("Full Bake"));
					this.actionButton.active = true;
				} else if (mod.canExtractPack()) {
					this.actionButton.setMessage(Component.literal("Extract Pack"));
					this.actionButton.active = true;
				} else {
					this.actionButton.setMessage(Component.literal("Full Bake"));
					this.actionButton.active = false;
				}
			} else if (mod != null && mod.canExtractPack()) {
				this.actionButton.setMessage(Component.literal("Extract Pack"));
				this.actionButton.active = true;
			} else if (WebMods.hasFabricMods() && WebMods.isBuilderConnected()) {
				this.actionButton.setMessage(Component.literal("Full Bake"));
				this.actionButton.active = true;
			} else {
				this.actionButton.setMessage(Component.literal("Extract Pack"));
				this.actionButton.active = false;
			}
		}
	}

	private Component statusText() {
		String liveBuild = WebMods.buildStatus();
		if (WebMods.isBuilding()) {
			return Component.literal(liveBuild.isEmpty() ? "Building Fabric mods..." : liveBuild)
				.withColor(COLOR_AMBER);
		}
		if (WebMods.buildReadyForReload() || WebMods.profileNeedsReload()) {
			String readyMsg = !liveBuild.isEmpty()
				? liveBuild
				: (WebMods.selectedProfile().isEmpty()
					? "Switched to Vanilla - click Reload Now to apply"
					: "Baked WASM profile '" + WebMods.selectedProfile() + "' ready - click Reload Now");
			return Component.literal(readyMsg).withColor(COLOR_SUCCESS);
		}
		if (this.transientStatus != null && !this.transientStatus.isEmpty()) {
			return Component.literal(this.transientStatus).withColor(COLOR_MUTED);
		}
		if (!this.checkedFiles.isEmpty()) {
			int n = this.checkedFiles.size();
			return Component.literal(n + (n == 1 ? " mod selected" : " mods selected")
				+ " - use Enable, Disable, or Remove above (Shift+Click for range)").withColor(COLOR_AMBER);
		}
		WebMods.InstalledMod mod = this.selectedMod();
		if (mod != null) {
			if (!mod.runtimeError.isEmpty() && !mod.jvmTranslated) {
				String errPrefix = mod.canRunViaTranslator() ? "Java Error: " : "JS Error: ";
				return Component.literal(errPrefix + mod.runtimeError).withColor(COLOR_ERROR);
			}
			String buildErr = WebMods.modBuildError(mod.file);
			if (!buildErr.isEmpty() && !mod.jvmTranslated) {
				return Component.literal(buildErr).withColor(COLOR_ERROR);
			}
			StringBuilder sb = new StringBuilder();
			sb.append(resolveBadge(mod)).append(' ');
			int textColor = COLOR_MUTED;
			if (mod.canRunViaTranslator()) {
				if (!mod.enabled) {
					sb.append("Disabled - click Enable to run offline");
				} else if (WebMods.isModInBootedProfile(mod.file, mod.info.id)) {
					sb.append("Active in running WASM profile '").append(WebMods.bootedProfile()).append('\'');
					textColor = COLOR_SUCCESS;
				} else if (mod.jvmTranslated) {
					sb.append("Translated offline: ").append(mod.jvmSummary);
					if (mod.jvmHasUnsupportedMixins) {
						textColor = COLOR_AMBER;
						if (WebMods.isBuilderConnected()) {
							sb.append(" (click Full Bake for deep mixins)");
						}
					} else {
						textColor = COLOR_SUCCESS;
					}
				} else {
					sb.append(mod.info.compatibilitySummary);
				}
			} else {
				sb.append(mod.info.compatibilitySummary);
			}
			if (mod.hasExtractedPacks()) {
				sb.append(" [Extracted]");
			}
			return Component.literal(sb.toString()).withColor(textColor);
		}
		if (!liveBuild.isEmpty()) {
			return Component.literal(liveBuild).withColor(COLOR_MUTED);
		}
		String profile = WebMods.bootedProfile();
		String profileNote = profile.isEmpty() ? "Vanilla" : ("WASM: " + profile);
		String runtimeNote = WebMods.isBuilderConnected()
			? "Offline Java Translator: Ready | Full Bake: Online"
			: "Offline Java Translator: Ready";
		return Component.literal(runtimeNote + " | " + profileNote).withColor(COLOR_MUTED);
	}

	private static final class BadgeStyle {
		final String text;
		final int color;

		BadgeStyle(final String text, final int color) {
			this.text = text;
			this.color = color;
		}
	}

	private static String resolveBadge(final WebMods.InstalledMod mod) {
		return resolveBadgeStyle(mod).text;
	}

	private static BadgeStyle resolveBadgeStyle(final WebMods.InstalledMod mod) {
		if (!mod.canRunViaTranslator()) {
			return new BadgeStyle(mod.info.kind.badge(), mod.info.kind.badgeColor());
		}
		String st = WebMods.modBuildState(mod.file);
		if ("building".equals(st)) {
			return new BadgeStyle("[Building...]", COLOR_AMBER);
		}
		if ("ready".equals(st)) {
			return new BadgeStyle("[Ready - Reload]", COLOR_SKY);
		}
		if (!mod.enabled) {
			return new BadgeStyle("[Java - Off]", COLOR_DISABLED);
		}
		if (WebMods.isModInBootedProfile(mod.file, mod.info.id)) {
			return new BadgeStyle("[Baked / Active]", COLOR_SUCCESS);
		}
		if (mod.jvmTranslated) {
			return mod.jvmHasUnsupportedMixins
				? new BadgeStyle("[Java - Partial]", COLOR_AMBER)
				: new BadgeStyle("[Java - Live]", COLOR_SUCCESS);
		}
		if ("blocked".equals(st)) {
			return new BadgeStyle("[Blocked]", COLOR_ERROR);
		}
		if ("conflict".equals(st)) {
			return new BadgeStyle("[Conflict]", COLOR_ERROR);
		}
		if ("failed".equals(st)) {
			return new BadgeStyle("[Build Failed]", COLOR_ERROR);
		}
		if (!mod.runtimeError.isEmpty()) {
			return new BadgeStyle("[Java - Error]", COLOR_ERROR);
		}
		return new BadgeStyle("[Java - Staged]", COLOR_AMBER);
	}

	private static String categorySummary(final ModrinthClient.ProjectHit hit) {
		StringBuilder sb = new StringBuilder();
		int added = 0;
		for (String cat : hit.categories) {
			if ("fabric".equalsIgnoreCase(cat) || "quilt".equalsIgnoreCase(cat)
					|| "forge".equalsIgnoreCase(cat) || "neoforge".equalsIgnoreCase(cat)
					|| "iris".equalsIgnoreCase(cat) || "optifine".equalsIgnoreCase(cat)) {
				continue;
			}
			if (added > 0) {
				sb.append(" · ");
			}
			sb.append(capitalizeWord(cat));
			if (++added >= 2) {
				break;
			}
		}
		return sb.toString();
	}

	private static String capitalizeWord(final String s) {
		if (s == null || s.isEmpty()) {
			return "";
		}
		return Character.toUpperCase(s.charAt(0)) + s.substring(1).toLowerCase(Locale.ROOT);
	}

	private static void drawCheckbox(final GuiGraphicsExtractor graphics, final int x, final int y, final boolean checked, final boolean hovered) {
		int size = 12;
		graphics.fill(x, y, x + size, y + size, checked ? 0xFF2E2614 : 0xFF181818);
		graphics.outline(x, y, size, size, checked ? COLOR_AMBER : (hovered ? COLOR_WHITE : 0xFF7A7A7A));
		if (checked) {
			graphics.fill(x + 2, y + 6, x + 3, y + 8, COLOR_AMBER);
			graphics.fill(x + 3, y + 7, x + 4, y + 9, COLOR_AMBER);
			graphics.fill(x + 4, y + 8, x + 5, y + 10, COLOR_AMBER);
			graphics.fill(x + 5, y + 7, x + 6, y + 9, COLOR_AMBER);
			graphics.fill(x + 6, y + 6, x + 7, y + 8, COLOR_AMBER);
			graphics.fill(x + 7, y + 5, x + 8, y + 7, COLOR_AMBER);
			graphics.fill(x + 8, y + 4, x + 9, y + 6, COLOR_AMBER);
			graphics.fill(x + 9, y + 3, x + 10, y + 5, COLOR_AMBER);
		}
	}

	private String fitText(final String text, final int maxWidth) {
		if (text == null || text.isEmpty() || maxWidth <= 0) {
			return "";
		}
		if (this.font.width(text) <= maxWidth) {
			return text;
		}
		int ellipsisW = this.font.width("...");
		if (maxWidth <= ellipsisW) {
			return this.font.plainSubstrByWidth(text, maxWidth);
		}
		return this.font.plainSubstrByWidth(text, maxWidth - ellipsisW) + "...";
	}

	private static String formatBytes(final int bytes) {
		if (bytes >= 1024 * 1024) {
			int tenths = (int) ((bytes * 10L) / (1024L * 1024L));
			return (tenths / 10) + "." + (tenths % 10) + " MB";
		}
		return Math.max(1, bytes / 1024) + " KB";
	}

	private final class ModrinthList extends ObjectSelectionList<ModrinthList.Entry> {
		ModrinthList(final Minecraft minecraft, final int width, final int height, final int y) {
			super(minecraft, width, height, y, 42);
		}

		void rebuildFromState(final boolean resetScroll) {
			ModrinthClient.ProjectHit prev = ModsScreen.this.selectedHit();
			String prevId = prev == null ? null : prev.id;
			double prevScroll = resetScroll ? 0.0 : this.scrollAmount();
			this.clearEntries();

			if (ModsScreen.this.browseLoading && ModsScreen.this.browseHits.isEmpty()) {
				String loadingMsg = ModsScreen.this.browseStatus.isEmpty() ? "Loading Modrinth mods..." : ModsScreen.this.browseStatus;
				this.addEntry(new Entry(null, loadingMsg, COLOR_MUTED, false));
				this.setSelected(null);
				this.setScrollAmount(0.0);
				return;
			}
			if (ModsScreen.this.browseHits.isEmpty()) {
				String emptyMsg = !ModsScreen.this.browseStatus.isEmpty()
					? ModsScreen.this.browseStatus
					: "No mods found. Try another search term.";
				this.addEntry(new Entry(null, emptyMsg, ModsScreen.this.browseStatusColor, false));
				this.setSelected(null);
				this.setScrollAmount(0.0);
				return;
			}

			Entry pick = null;
			for (ModrinthClient.ProjectHit hit : ModsScreen.this.browseHits) {
				Entry e = new Entry(hit, null, COLOR_WHITE, false);
				this.addEntry(e);
				if (prevId != null && prevId.equals(hit.id)) {
					pick = e;
				}
			}
			if (ModsScreen.this.browseHasMore) {
				String moreLabel = ModsScreen.this.browseLoadingMore
					? "Loading more mods..."
					: ("Load More Mods (" + ModsScreen.this.browseHits.size() + " / "
						+ ModrinthClient.formatCount(ModsScreen.this.browseTotalHits) + ")");
				this.addEntry(new Entry(null, moreLabel, COLOR_SKY, true));
			}
			this.setSelected(pick != null ? pick : this.children().get(0));
			this.setScrollAmount(prevScroll);
		}

		@Override
		public boolean mouseScrolled(final double mouseX, final double mouseY, final double scrollX, final double scrollY) {
			boolean handled = super.mouseScrolled(mouseX, mouseY, scrollX, scrollY);
			if (scrollY < 0.0 && ModsScreen.this.browseHasMore
					&& !ModsScreen.this.browseLoading
					&& !ModsScreen.this.browseLoadingMore
					&& !ModsScreen.this.browseLoadMoreFailed) {
				int maxScroll = this.maxScrollAmount();
				if (maxScroll > 0 && this.scrollAmount() >= maxScroll - 28.0) {
					ModsScreen.this.startModrinthSearch(true);
				}
			}
			return handled;
		}

		@Override
		public void setSelected(final @Nullable Entry selected) {
			if (selected != null && selected.hit == null) {
				super.setSelected(null);
			} else {
				super.setSelected(selected);
			}
			ModsScreen.this.updateModrinthButtons();
		}

		@Override
		public int getRowWidth() {
			return Math.min(Math.max(180, ModsScreen.this.width - 28), 444);
		}

		final class Entry extends ObjectSelectionList.Entry<Entry> {
			final ModrinthClient.@Nullable ProjectHit hit;
			final @Nullable String message;
			final int messageColor;
			final boolean isLoadMore;
			private boolean cachedInstalled;
			private int cachedInstallRev = Integer.MIN_VALUE;

			Entry(final ModrinthClient.@Nullable ProjectHit hit, final @Nullable String message, final int messageColor, final boolean isLoadMore) {
				this.hit = hit;
				this.message = message;
				this.messageColor = messageColor;
				this.isLoadMore = isLoadMore;
			}

			private boolean isInstalledCached() {
				if (this.hit == null) {
					return false;
				}
				int rev = ModrinthClient.installRevision();
				if (this.cachedInstallRev != rev) {
					this.cachedInstallRev = rev;
					this.cachedInstalled = ModrinthClient.isInstalled(this.hit);
				}
				return this.cachedInstalled;
			}

			@Override
			public void extractContent(final GuiGraphicsExtractor graphics, final int mouseX, final int mouseY, final boolean hovered, final float a) {
				int x = this.getContentX();
				int y = this.getContentY();
				int w = this.getContentWidth();
				int h = this.getContentHeight();
				int clampedRight = Math.min(x + w - 4, ModsScreen.this.width - 14);
				int clampedW = Math.max(0, clampedRight - x);

				if (this.hit == null) {
					if (this.isLoadMore) {
						graphics.fill(x + 2, y + 4, Math.max(x + 2, clampedRight), y + h - 4, hovered ? 0x3AFFFFFF : 0x33000000);
						graphics.outline(x + 2, y + 4, Math.max(0, clampedRight - (x + 2)), h - 8, hovered ? 0xFFAAAAAA : 0xFF4A4A4A);
					}
					graphics.centeredText(
						ModsScreen.this.font,
						ModsScreen.this.fitText(this.message == null ? "" : this.message, Math.max(0, clampedW - 8)),
						x + clampedW / 2,
						this.getContentYMiddle() - 4,
						this.messageColor);
					return;
				}

				boolean isSelected = ModrinthList.this.getSelected() == this;
				graphics.fill(x, y, Math.min(x + w, ModsScreen.this.width - 10), y + h, hovered ? 0x26FFFFFF : (isSelected ? 0x32000000 : 0x20000000));

				int thumbX = x + 4;
				int thumbY = y + Math.max(2, (h - 32) / 2);
				int borderColor = (hovered || isSelected) ? 0xFF7A7A7A : 0xFF3E3E3E;
				graphics.fill(thumbX - 1, thumbY - 1, thumbX + 33, thumbY + 33, borderColor);
				graphics.fill(thumbX, thumbY, thumbX + 32, thumbY + 32, 0xFF181818);

				Identifier tex = ModrinthClient.getOrRequestThumbnail(this.hit.iconUrl, null);
				if (tex != null) {
					graphics.blit(
						RenderPipelines.GUI_TEXTURED, tex,
						thumbX, thumbY,
						0.0F, 0.0F,
						32, 32,
						ModrinthClient.THUMB_SIZE, ModrinthClient.THUMB_SIZE,
						ModrinthClient.THUMB_SIZE, ModrinthClient.THUMB_SIZE);
				} else {
					graphics.fill(thumbX, thumbY, thumbX + 32, thumbY + 32, this.hit.accentColor());
					graphics.centeredText(ModsScreen.this.font, this.hit.monogram(), thumbX + 16, thumbY + 12, COLOR_WHITE);
				}

				int tx = thumbX + 38;
				int rightEdge = clampedRight;
				int textW = Math.max(0, rightEdge - tx);
				if (textW <= 0) {
					return;
				}

				int rx = rightEdge;
				if (this.isInstalledCached()) {
					String inst = ModsScreen.this.fitText("[Installed]", Math.max(0, rx - tx));
					int iw = ModsScreen.this.font.width(inst);
					if (iw > 0 && rx - iw >= tx) {
						rx -= iw;
						graphics.text(ModsScreen.this.font, inst, rx, y + 3, COLOR_SUCCESS);
						rx -= 4;
					}
				}
				if (this.hit.supports263()) {
					String compat = ModsScreen.this.fitText("[26.3]", Math.max(0, rx - tx));
					int cw = ModsScreen.this.font.width(compat);
					if (cw > 0 && rx - cw >= tx) {
						rx -= cw;
						graphics.text(ModsScreen.this.font, compat, rx, y + 3, COLOR_SUCCESS);
						rx -= 5;
					}
				}

				String dlStr = this.hit.formattedDownloads() + " DL";
				int dlw = ModsScreen.this.font.width(dlStr);
				if (rx - dlw > tx + 56) {
					rx -= dlw;
					graphics.text(ModsScreen.this.font, dlStr, rx, y + 3, COLOR_LIGHT);
					rx -= 6;
				}

				int maxTitleW = Math.max(0, rx - tx);
				if (maxTitleW > 0) {
					String titleStr = this.hit.title.isEmpty() ? this.hit.slug : this.hit.title;
					int tw = ModsScreen.this.font.width(titleStr);
					if (tw <= maxTitleW) {
						graphics.text(ModsScreen.this.font, titleStr, tx, y + 3, COLOR_WHITE);
						if (!this.hit.author.isEmpty() && maxTitleW - tw > 26) {
							String by = " by " + this.hit.author;
							graphics.text(ModsScreen.this.font, ModsScreen.this.fitText(by, maxTitleW - tw), tx + tw, y + 3, COLOR_MUTED);
						}
					} else {
						graphics.text(ModsScreen.this.font, ModsScreen.this.fitText(titleStr, maxTitleW), tx, y + 3, COLOR_WHITE);
					}
				}

				String desc = this.hit.description.replace('\r', ' ').replace('\n', ' ').trim();
				graphics.text(ModsScreen.this.font, ModsScreen.this.fitText(desc, textW), tx, y + 15, COLOR_LIGHT);

				if (this.hit.isOutdatedMcVersion()) {
					String warn = ModsScreen.this.fitText(this.hit.outdatedWarningBadge(), textW);
					int warnW = ModsScreen.this.font.width(warn);
					if (warnW > 0) {
						graphics.fill(tx - 1, y + 26, Math.min(rightEdge, tx + warnW + 1), y + 36, 0x30F5C156);
						graphics.text(ModsScreen.this.font, warn, tx, y + 27, COLOR_AMBER);
					}
					int remW = textW - warnW - 6;
					if (remW > 36) {
						String cats = categorySummary(this.hit);
						if (!cats.isEmpty()) {
							graphics.text(ModsScreen.this.font, ModsScreen.this.fitText("· " + cats, remW), tx + warnW + 5, y + 27, COLOR_DIM);
						}
					}
				} else {
					String meta = this.hit.metaSummary();
					if (!meta.isEmpty()) {
						graphics.text(ModsScreen.this.font, ModsScreen.this.fitText(meta, textW), tx, y + 27, COLOR_DIM);
					}
				}
			}

			@Override
			public boolean mouseClicked(final MouseButtonEvent event, final boolean doubleClick) {
				if (this.isLoadMore) {
					ModsScreen.this.startModrinthSearch(true);
					return true;
				}
				if (this.hit == null) {
					return false;
				}
				ModrinthList.this.setSelected(this);
				if (doubleClick && !ModsScreen.this.mrInstalling) {
					ModsScreen.this.openSelectedDetails();
				}
				return super.mouseClicked(event, doubleClick);
			}

			@Override
			public Component getNarration() {
				if (this.hit == null) {
					return Component.literal(this.message == null ? "" : this.message);
				}
				return Component.translatable("narrator.select", Component.literal(this.hit.title));
			}
		}
	}

	private final class ModList extends ObjectSelectionList<ModList.Entry> {
		ModList(final Minecraft minecraft, final int width, final int height, final int y) {
			super(minecraft, width, height, y, 28);
			this.reload(null);
		}

		void reload(final @Nullable String selectFile) {
			double prevScroll = this.scrollAmount();
			this.clearEntries();
			List<WebMods.InstalledMod> all = WebMods.listMods();
			ModsScreen.this.pruneCheckedFiles(all);
			ModsScreen.this.lastModListCount = all.size();
			ModsScreen.this.lastModListSignature = modListSignature(all);
			if (all.isEmpty()) {
				this.addEntry(new Entry(null));
				this.setSelected(null);
				return;
			}
			Entry pick = null;
			for (WebMods.InstalledMod mod : all) {
				Entry entry = new Entry(mod);
				this.addEntry(entry);
				if (selectFile != null && selectFile.equals(mod.file)) {
					pick = entry;
				}
			}
			this.setSelected(pick != null ? pick : this.children().get(0));
			if (prevScroll > 0.0) {
				this.setScrollAmount(prevScroll);
			}
		}

		@Override
		public void setSelected(final @Nullable Entry selected) {
			super.setSelected(selected);
			ModsScreen.this.transientStatus = null;
			ModsScreen.this.updateButtons();
		}

		@Override
		public int getRowWidth() {
			return Math.min(Math.max(180, ModsScreen.this.width - 28), 444);
		}

		final class Entry extends ObjectSelectionList.Entry<Entry> {
			final WebMods.@Nullable InstalledMod mod;

			Entry(final WebMods.@Nullable InstalledMod mod) {
				this.mod = mod;
			}

			@Override
			public void extractContent(final GuiGraphicsExtractor graphics, final int mouseX, final int mouseY, final boolean hovered, final float a) {
				int x = this.getContentX();
				int y = this.getContentY();
				int w = this.getContentWidth();
				int h = this.getContentHeight();
				int contentRight = Math.min(x + w - 4, ModsScreen.this.width - 14);

				if (this.mod == null) {
					int emptyLeft = x + 2;
					int availW = Math.max(0, contentRight - emptyLeft);
					if (availW <= 0) {
						return;
					}
					int centerX = emptyLeft + availW / 2;
					if (ModsScreen.this.font.width(EMPTY_HINT) <= availW) {
						graphics.centeredText(
							ModsScreen.this.font,
							Component.literal(EMPTY_HINT).withColor(COLOR_MUTED),
							centerX,
							this.getContentYMiddle() - 4,
							COLOR_MUTED);
					} else {
						graphics.centeredText(
							ModsScreen.this.font,
							Component.literal(ModsScreen.this.fitText(EMPTY_HINT_LINE_1, availW)).withColor(COLOR_MUTED),
							centerX,
							y + 2,
							COLOR_MUTED);
						graphics.centeredText(
							ModsScreen.this.font,
							Component.literal(ModsScreen.this.fitText(EMPTY_HINT_LINE_2, availW)).withColor(COLOR_MUTED),
							centerX,
							y + 14,
							COLOR_MUTED);
					}
					return;
				}

				boolean checked = ModsScreen.this.checkedFiles.contains(this.mod.file);
				if (checked) {
					graphics.fill(x, y, Math.min(x + w, ModsScreen.this.width - 10), y + h, 0x26F5C156);
				}

				int boxX = x + 4;
				int boxY = y + Math.max(2, (h - 12) / 2);
				boolean boxHover = hovered && mouseX >= x && mouseX <= boxX + 17;
				drawCheckbox(graphics, boxX, boxY, checked, boxHover);

				int contentLeft = boxX + 18;
				int availW = Math.max(0, contentRight - contentLeft);
				if (availW <= 0) {
					return;
				}

				ModJarInspector.ModInfo info = this.mod.info;
				String stateTag;
				int stateColor;
				if (this.mod.canRunViaTranslator()) {
					String st = WebMods.modBuildState(this.mod.file);
					if ("building".equals(st)) {
						stateTag = "[..] ";
						stateColor = COLOR_AMBER;
					} else if ("ready".equals(st)) {
						stateTag = "[OK] ";
						stateColor = COLOR_SKY;
					} else if (!this.mod.enabled) {
						stateTag = "[OFF] ";
						stateColor = COLOR_DISABLED;
					} else if (WebMods.isModInBootedProfile(this.mod.file, info.id)) {
						stateTag = "[ON] ";
						stateColor = COLOR_SUCCESS;
					} else if (this.mod.jvmTranslated) {
						stateTag = "[ON] ";
						stateColor = this.mod.jvmHasUnsupportedMixins ? COLOR_AMBER : COLOR_SUCCESS;
					} else if ("blocked".equals(st) || "conflict".equals(st) || "failed".equals(st) || !this.mod.runtimeError.isEmpty()) {
						stateTag = "[ERR] ";
						stateColor = COLOR_ERROR;
					} else {
						stateTag = "[--] ";
						stateColor = COLOR_MUTED;
					}
				} else if (!this.mod.canRunInBrowser()) {
					stateTag = "[--] ";
					stateColor = COLOR_MUTED;
				} else if (!this.mod.runtimeError.isEmpty()) {
					stateTag = "[ERR] ";
					stateColor = COLOR_ERROR;
				} else if (this.mod.enabled) {
					stateTag = "[ON] ";
					stateColor = COLOR_SUCCESS;
				} else {
					stateTag = "[OFF] ";
					stateColor = COLOR_DISABLED;
				}
				stateTag = ModsScreen.this.fitText(stateTag, availW);
				int stateW = ModsScreen.this.font.width(stateTag);
				graphics.text(ModsScreen.this.font, stateTag, contentLeft, y + 2, stateColor);

				int maxBadgeW = Math.max(0, Math.min(availW / 2, availW - stateW - 8));
				BadgeStyle badgeStyle = resolveBadgeStyle(this.mod);
				String badge = ModsScreen.this.fitText(badgeStyle.text, maxBadgeW);
				int badgeColor = badgeStyle.color;
				int badgeW = ModsScreen.this.font.width(badge);
				int badgeX = contentRight - badgeW;

				int maxTitleW = Math.max(0, badgeX - (contentLeft + stateW) - 4);
				if (maxTitleW > 0) {
					String title = ModsScreen.this.fitText(info.displayTitle(), maxTitleW);
					graphics.text(ModsScreen.this.font, title, contentLeft + stateW, y + 2, this.mod.enabled ? COLOR_WHITE : COLOR_DISABLED);
				}
				if (badgeW > 0 && badgeX >= contentLeft + stateW) {
					graphics.text(ModsScreen.this.font, badge, badgeX, y + 2, badgeColor);
				}

				String subtitle = buildSubtitle(this.mod);
				boolean hasErr = (!this.mod.runtimeError.isEmpty() && !this.mod.jvmTranslated)
					|| (!WebMods.modBuildError(this.mod.file).isEmpty() && !this.mod.jvmTranslated);
				int subColor = hasErr ? COLOR_ERROR : COLOR_MUTED;
				graphics.text(ModsScreen.this.font, ModsScreen.this.fitText(subtitle, availW), contentLeft, y + 14, subColor);
			}

			@Override
			public boolean mouseClicked(final MouseButtonEvent event, final boolean doubleClick) {
				if (this.mod == null) {
					return false;
				}
				int myIdx = ModList.this.children().indexOf(this);
				if (event.hasShiftDown() && ModsScreen.this.lastCheckedIndex >= 0 && myIdx >= 0) {
					ModList.this.setSelected(this);
					ModsScreen.this.selectModRange(ModsScreen.this.lastCheckedIndex, myIdx);
					return true;
				}
				int hitRight = this.getContentX() + 21;
				if ((event.x() >= this.getContentX() && event.x() <= hitRight) || event.hasControlDown()) {
					ModList.this.setSelected(this);
					ModsScreen.this.toggleCheckedMod(this.mod.file, myIdx);
					return true;
				}
				ModList.this.setSelected(this);
				ModsScreen.this.lastCheckedIndex = myIdx;
				if (doubleClick && this.mod.isToggleable()) {
					ModsScreen.this.toggleSingleMod(this.mod);
				}
				return super.mouseClicked(event, doubleClick);
			}

			@Override
			public Component getNarration() {
				if (this.mod == null) {
					return Component.literal(EMPTY_HINT);
				}
				return Component.translatable("narrator.select", Component.literal(this.mod.info.name + " " + resolveBadge(this.mod)));
			}
		}

		private String buildSubtitle(final WebMods.InstalledMod mod) {
			if (!mod.runtimeError.isEmpty() && !mod.jvmTranslated) {
				return mod.file + " - " + mod.runtimeError;
			}
			String buildErr = WebMods.modBuildError(mod.file);
			if (!buildErr.isEmpty() && !mod.jvmTranslated) {
				return mod.file + " - " + buildErr;
			}
			StringBuilder sb = new StringBuilder(mod.file);
			ModJarInspector.ModInfo info = mod.info;
			if (info.isJavaScript()) {
				if (!info.description.isEmpty()) {
					sb.append(" - ").append(info.description);
				} else if (!info.author.isEmpty()) {
					sb.append(" - by ").append(info.author);
				}
			} else if (info.kind == ModJarInspector.ModKind.DATA_ASSET_MOD) {
				sb.append(" - ").append(info.assetFileCount).append(" assets, ").append(info.dataFileCount).append(" data");
				if (mod.hasExtractedPacks()) {
					sb.append(" (active)");
				}
			} else if (mod.canRunViaTranslator() && mod.jvmTranslated) {
				sb.append(" - ").append(mod.jvmClassesLoaded).append(" classes");
				if (mod.jvmEntrypointsRun > 0) {
					sb.append(", ").append(mod.jvmEntrypointsRun).append(mod.jvmEntrypointsRun == 1 ? " entrypoint" : " entrypoints");
				}
				if (mod.jvmMixinsAttached > 0) {
					sb.append(", ").append(mod.jvmMixinsAttached).append(mod.jvmMixinsAttached == 1 ? " mixin" : " mixins");
				}
				if (mod.jvmMixinsUnsupported > 0) {
					sb.append(" (").append(mod.jvmMixinsUnsupported).append(" unsupported)");
				}
				if (mod.hasExtractedPacks()) {
					sb.append(" (assets active)");
				}
			} else {
				sb.append(" - ").append(info.classCount).append(" classes");
				if (info.hasMixins) {
					sb.append(", mixins");
				}
				if (mod.hasExtractedPacks()) {
					sb.append(" (assets active)");
				} else if (info.hasAssets() || info.hasData()) {
					sb.append(" (pack extractable)");
				}
			}
			return sb.toString();
		}
	}
}
