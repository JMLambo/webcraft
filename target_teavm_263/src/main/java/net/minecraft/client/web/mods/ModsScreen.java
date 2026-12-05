package net.minecraft.client.web.mods;

import com.google.gson.JsonElement;
import com.google.gson.JsonObject;
import com.google.gson.JsonParser;
import com.mojang.blaze3d.platform.InputConstants;
import com.mojang.blaze3d.platform.NativeImage;
import java.io.ByteArrayInputStream;
import java.io.ByteArrayOutputStream;
import java.nio.charset.StandardCharsets;
import java.util.ArrayList;
import java.util.HashSet;
import java.util.LinkedHashMap;
import java.util.List;
import java.util.Locale;
import java.util.Map;
import java.util.Set;
import java.util.function.Consumer;
import java.util.zip.ZipEntry;
import java.util.zip.ZipInputStream;
import net.minecraft.client.Minecraft;
import net.minecraft.client.Options;
import net.minecraft.client.gui.GuiGraphicsExtractor;
import net.minecraft.client.gui.components.AbstractWidget;
import net.minecraft.client.gui.components.Button;
import net.minecraft.client.gui.components.CycleButton;
import net.minecraft.client.gui.components.EditBox;
import net.minecraft.client.gui.components.ObjectSelectionList;
import net.minecraft.client.gui.components.TabButton;
import net.minecraft.client.gui.components.events.GuiEventListener;
import net.minecraft.client.gui.components.tabs.MenuTabBar;
import net.minecraft.client.gui.components.tabs.Tab;
import net.minecraft.client.gui.components.tabs.TabManager;
import net.minecraft.client.gui.layouts.FrameLayout;
import net.minecraft.client.gui.layouts.HeaderAndFooterLayout;
import net.minecraft.client.gui.layouts.Layout;
import net.minecraft.client.gui.layouts.LinearLayout;
import net.minecraft.client.gui.navigation.ScreenRectangle;
import net.minecraft.client.gui.screens.Screen;
import net.minecraft.client.gui.screens.worldselection.CreateWorldScreen;
import net.minecraft.client.input.KeyEvent;
import net.minecraft.client.input.MouseButtonEvent;
import net.minecraft.client.renderer.RenderPipelines;
import net.minecraft.client.renderer.texture.DynamicTexture;
import net.minecraft.client.resources.sounds.SimpleSoundInstance;
import net.minecraft.client.web.WebSaves;
import net.minecraft.network.chat.CommonComponents;
import net.minecraft.network.chat.Component;
import net.minecraft.resources.Identifier;
import net.minecraft.sounds.SoundEvents;
import net.minecraft.util.CommonColors;
import org.jspecify.annotations.Nullable;

/**
 * Authentic Minecraft 26.3 Mods Manager &amp; Modrinth Browser screen built on vanilla
 * {@link HeaderAndFooterLayout}, {@link MenuTabBar}, and {@link ObjectSelectionList}.
 * Enable/disable toggles are staged in memory with zero stutter and applied once on Done/Esc.
 */
public class ModsScreen extends Screen {
	private static final Component TITLE = Component.literal("Mods");
	private static final Component INSTALLED_SEARCH_HINT =
		Component.literal("Search installed mods...").withStyle(EditBox.SEARCH_HINT_STYLE);
	private static final Component MODRINTH_SEARCH_HINT =
		Component.literal("Search Modrinth mods...").withStyle(EditBox.SEARCH_HINT_STYLE);
	private static final String EMPTY_HINT =
		"Drop a .jar, .js, or .mcmod.zip here, or switch to Browse Modrinth";
	private static final String EMPTY_HINT_LINE_1 = "Drop a .jar, .js, or .mcmod.zip mod here";
	private static final String EMPTY_HINT_LINE_2 = "or switch to Browse Modrinth above";

	// Verified RGBA vanilla pack fallback icon (present in site/assets_index.json.gz)
	private static final Identifier DEFAULT_MOD_ICON =
		Identifier.withDefaultNamespace("textures/misc/unknown_pack.png");

	private static final int TAB_INSTALLED = 0;
	private static final int TAB_MODRINTH = 1;

	private static final int HEADER_H = 52;
	private static final int FOOTER_H_INSTALLED = 66;
	private static final int FOOTER_H_MODRINTH = 48;
	private static final int PAGE_SIZE = 20;

	private static final int COLOR_WHITE = CommonColors.WHITE;
	private static final int COLOR_TEXT_GRAY = CommonColors.TEXT_GRAY;
	private static final int COLOR_LIGHT_GRAY = CommonColors.LIGHT_GRAY;
	private static final int COLOR_MUTED = CommonColors.GRAY;
	private static final int COLOR_SUCCESS = 0xFF55FF55;
	private static final int COLOR_ACTIVE_SOFT = 0xFF7CE88C;
	private static final int COLOR_AMBER = 0xFFFFAA00;
	private static final int COLOR_AQUA = 0xFF55FFFF;
	private static final int COLOR_ERROR = CommonColors.SOFT_RED;

	// Lazy bounded LRU cache for 32x32 mod icons extracted from installed JARs
	private static final int MAX_MOD_ICONS = 64;
	private static final int MAX_ICON_BYTES = 2 * 1024 * 1024;
	private static final Map<String, Identifier> MOD_ICON_CACHE = new LinkedHashMap<>(32, 0.75F, true) {
		@Override
		protected boolean removeEldestEntry(final Map.Entry<String, Identifier> eldest) {
			if (this.size() > MAX_MOD_ICONS) {
				Identifier evicted = eldest.getValue();
				if (evicted != null && !DEFAULT_MOD_ICON.equals(evicted)) {
					Minecraft mc = Minecraft.getInstance();
					if (mc != null && mc.getTextureManager() != null) {
						try {
							mc.getTextureManager().release(evicted);
						} catch (Throwable ignored) {
						}
					}
				}
				return true;
			}
			return false;
		}
	};
	private static final Set<String> MOD_ICON_TRIED = new HashSet<>();

	private enum InstalledFilter {
		ALL("All"),
		ENABLED("Enabled"),
		DISABLED("Disabled");

		final String label;

		InstalledFilter(final String label) {
			this.label = label;
		}
	}

	private enum SortMode {
		DOWNLOADS("downloads", "Downloads"),
		RELEVANCE("relevance", "Relevance"),
		UPDATED("updated", "Updated"),
		NEWEST("newest", "Newest");

		final String key;
		final String label;

		SortMode(final String key, final String label) {
			this.key = key;
			this.label = label;
		}
	}

	private final Screen lastScreen;
	private HeaderAndFooterLayout layout = new HeaderAndFooterLayout(this, HEADER_H, FOOTER_H_INSTALLED);

	// Vanilla MenuTabBar navigation
	private int activeTab = TAB_INSTALLED;
	private boolean initializingTabs;
	private @Nullable MenuTabBar tabNavigationBar;
	private @Nullable Tab installedTabDef;
	private @Nullable Tab modrinthTabDef;

	// Installed tab state (enable/disable toggles staged here and committed once on Done/Esc)
	private final Map<String, Boolean> pendingEnabled = new LinkedHashMap<>();
	private @Nullable String selectedModFile;
	private String installedFilterQuery = "";
	private InstalledFilter installedFilterMode = InstalledFilter.ALL;
	private @Nullable EditBox installedSearchBox;
	private @Nullable CycleButton<InstalledFilter> installedFilterButton;
	private @Nullable ModList modList;
	private @Nullable Button toggleButton;
	private @Nullable Button configureButton;
	private @Nullable Button removeButton;
	private @Nullable Button addModButton;
	private @Nullable Button actionButton;
	private @Nullable Button doneButton;
	private @Nullable String transientStatus;
	private final Runnable liveListener = this::onLiveUpdate;
	private int lastModListCount = -1;
	private String lastModListSignature = "";
	private int diagnosticsRefreshTicks;
	private @Nullable String hoveredErrorTooltip;

	// Modrinth Browse tab state (persisted across resizes & sub-screens)
	private @Nullable EditBox searchBox;
	private @Nullable CycleButton<SortMode> sortButton;
	private @Nullable ModrinthList modrinthList;
	private @Nullable Button mrInstallButton;
	private @Nullable Button mrDetailsButton;
	private @Nullable Button mrRefreshButton;
	private @Nullable Button mrDoneButton;

	private String searchQuery = "";
	private String lastSearchedQuery = "";
	private SortMode sortMode = SortMode.DOWNLOADS;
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
		int footerH = this.activeTab == TAB_INSTALLED ? FOOTER_H_INSTALLED : FOOTER_H_MODRINTH;
		this.layout = new HeaderAndFooterLayout(this, HEADER_H, footerH);

		this.installedSearchBox = null;
		this.installedFilterButton = null;
		this.modList = null;
		this.toggleButton = null;
		this.configureButton = null;
		this.removeButton = null;
		this.addModButton = null;
		this.actionButton = null;
		this.doneButton = null;
		this.searchBox = null;
		this.sortButton = null;
		this.modrinthList = null;
		this.mrInstallButton = null;
		this.mrDetailsButton = null;
		this.mrRefreshButton = null;
		this.mrDoneButton = null;

		int installedCount = WebMods.listMods().size();
		this.installedTabDef = new StubTab(Component.literal("Installed Mods (" + installedCount + ")"));
		this.modrinthTabDef = new StubTab(Component.literal("Browse Modrinth"));
		TabManager tabManager = new TabManager(
			w -> {},
			w -> {},
			tab -> this.onTabSelected(tab),
			tab -> {});
		this.tabNavigationBar = MenuTabBar.builder(tabManager, this.width)
			.addTabs(this.installedTabDef, this.modrinthTabDef)
			.build();
		this.addRenderableWidget(this.tabNavigationBar);

		this.initializingTabs = true;
		try {
			this.tabNavigationBar.selectTab(this.activeTab, false);
		} finally {
			this.initializingTabs = false;
		}

		if (this.activeTab == TAB_INSTALLED) {
			this.initInstalledTab();
		} else {
			this.initModrinthTab();
		}

		this.layout.visitWidgets(this::addRenderableWidget);
		this.repositionElements();
	}

	private void initInstalledTab() {
		WebMods.refreshJvmDiagnostics();

		int barW = this.toolbarWidth();
		int filterW = Math.min(104, Math.max(76, barW / 3));
		int gap = 6;
		int searchW = Math.max(100, barW - filterW - gap);

		LinearLayout toolbar = this.layout.addToHeader(
			LinearLayout.horizontal().spacing(gap),
			s -> s.paddingTop(24).alignVerticallyMiddle());
		this.installedSearchBox = toolbar.addChild(
			new EditBox(this.font, 0, 0, searchW, 20, Component.literal("Search Installed Mods")));
		this.installedSearchBox.setMaxLength(100);
		this.installedSearchBox.setValue(this.installedFilterQuery);
		this.installedSearchBox.setHint(INSTALLED_SEARCH_HINT);
		this.installedSearchBox.setResponder(this::onInstalledFilterChanged);

		this.installedFilterButton = toolbar.addChild(
			CycleButton.<InstalledFilter>builder(m -> Component.literal(m.label), this.installedFilterMode)
				.withValues(InstalledFilter.values())
				.create(0, 0, filterW, 20, Component.literal("Show"), (b, v) -> {
					this.installedFilterMode = v;
					if (this.modList != null) {
						WebMods.InstalledMod cur = this.selectedMod();
						this.modList.reload(cur != null ? cur.file : null);
					}
					this.updateButtons();
				}));

		this.modList = this.layout.addToContents(
			new ModList(this.minecraft, this.width, this.layout.getContentHeight(), this.layout.getHeaderHeight()));

		int btnGap = 8;
		int bw = Math.min(100, Math.max(64, (this.width - 32) / 3));

		LinearLayout footer = this.layout.addToFooter(
			LinearLayout.vertical().spacing(4),
			s -> s.paddingTop(14).alignHorizontallyCenter());
		footer.defaultCellSetting().alignHorizontallyCenter();

		LinearLayout row1 = footer.addChild(LinearLayout.horizontal().spacing(btnGap));
		this.toggleButton = row1.addChild(
			Button.builder(Component.literal("Disable"), b -> this.toggleSelectedMod())
				.width(bw).build());
		this.configureButton = row1.addChild(
			Button.builder(Component.literal("Configure..."), b -> this.configureSelectedMod())
				.width(bw).build());
		this.removeButton = row1.addChild(
			Button.builder(Component.literal("Remove"), b -> this.removeSelectedMod())
				.width(bw).build());

		LinearLayout row2 = footer.addChild(LinearLayout.horizontal().spacing(btnGap));
		this.addModButton = row2.addChild(
			Button.builder(Component.literal("Add Mod..."), b -> WebMods.chooseMod(this::onModAdded))
				.width(bw).build());
		this.actionButton = row2.addChild(
			Button.builder(Component.literal("Extract Pack"), b -> this.onActionButton())
				.width(bw).build());
		this.doneButton = row2.addChild(
			Button.builder(CommonComponents.GUI_DONE, b -> this.onClose())
				.width(bw).build());

		this.updateButtons();
	}

	private void initModrinthTab() {
		int barW = this.toolbarWidth();
		int sortW = Math.min(118, Math.max(82, barW / 3));
		int gap = 6;
		int searchW = Math.max(100, barW - sortW - gap);

		LinearLayout toolbar = this.layout.addToHeader(
			LinearLayout.horizontal().spacing(gap),
			s -> s.paddingTop(24).alignVerticallyMiddle());
		this.searchBox = toolbar.addChild(
			new EditBox(this.font, 0, 0, searchW, 20, Component.literal("Search Modrinth")));
		this.searchBox.setMaxLength(120);
		this.searchBox.setValue(this.searchQuery);
		this.searchBox.setHint(MODRINTH_SEARCH_HINT);
		this.searchBox.setResponder(this::onSearchInputChanged);

		this.sortButton = toolbar.addChild(
			CycleButton.<SortMode>builder(m -> Component.literal(m.label), this.sortMode)
				.withValues(SortMode.values())
				.create(0, 0, sortW, 20, Component.literal("Sort"), (b, val) -> {
					this.sortMode = val;
					this.userPinnedSort = true;
					this.startModrinthSearch(false);
				}));

		this.modrinthList = this.layout.addToContents(
			new ModrinthList(this.minecraft, this.width, this.layout.getContentHeight(), this.layout.getHeaderHeight()));

		int btnGap = 8;
		int bw = Math.min(92, Math.max(58, (this.width - 40) / 4));
		LinearLayout footer = this.layout.addToFooter(
			LinearLayout.horizontal().spacing(btnGap),
			s -> s.paddingTop(18).alignHorizontallyCenter());

		this.mrInstallButton = footer.addChild(
			Button.builder(Component.literal("Install"), b -> this.quickInstallHit(this.selectedHit()))
				.width(bw).build());
		this.mrDetailsButton = footer.addChild(
			Button.builder(Component.literal("Details..."), b -> this.openSelectedDetails())
				.width(bw).build());
		this.mrRefreshButton = footer.addChild(
			Button.builder(Component.literal("Refresh"), b -> {
				ModrinthClient.clearFailedThumbnails();
				this.startModrinthSearch(false);
			}).width(bw).build());
		this.mrDoneButton = footer.addChild(
			Button.builder(CommonComponents.GUI_DONE, b -> this.onClose())
				.width(bw).build());

		if (!this.browseInitialized || !this.searchQuery.trim().equals(this.lastSearchedQuery)) {
			this.browseInitialized = true;
			this.startModrinthSearch(false);
		} else {
			this.modrinthList.rebuildFromState(false);
		}
		this.updateModrinthButtons();
	}

	private int toolbarWidth() {
		return Math.min(Math.max(200, this.width - 36), 380);
	}

	@Override
	protected void repositionElements() {
		if (this.tabNavigationBar != null) {
			this.tabNavigationBar.arrangeElements(this.width);
		}
		int barW = this.toolbarWidth();
		if (this.installedSearchBox != null && this.installedFilterButton != null) {
			int filterW = Math.min(104, Math.max(76, barW / 3));
			this.installedFilterButton.setWidth(filterW);
			this.installedSearchBox.setWidth(Math.max(100, barW - filterW - 6));
		}
		if (this.searchBox != null && this.sortButton != null) {
			int sortW = Math.min(118, Math.max(82, barW / 3));
			this.sortButton.setWidth(sortW);
			this.searchBox.setWidth(Math.max(100, barW - sortW - 6));
		}
		int bw3 = Math.min(100, Math.max(64, (this.width - 32) / 3));
		if (this.toggleButton != null) this.toggleButton.setWidth(bw3);
		if (this.configureButton != null) this.configureButton.setWidth(bw3);
		if (this.removeButton != null) this.removeButton.setWidth(bw3);
		if (this.addModButton != null) this.addModButton.setWidth(bw3);
		if (this.actionButton != null) this.actionButton.setWidth(bw3);
		if (this.doneButton != null) this.doneButton.setWidth(bw3);

		int bw4 = Math.min(92, Math.max(58, (this.width - 40) / 4));
		if (this.mrInstallButton != null) this.mrInstallButton.setWidth(bw4);
		if (this.mrDetailsButton != null) this.mrDetailsButton.setWidth(bw4);
		if (this.mrRefreshButton != null) this.mrRefreshButton.setWidth(bw4);
		if (this.mrDoneButton != null) this.mrDoneButton.setWidth(bw4);

		this.layout.arrangeElements();
		if (this.modList != null) {
			this.modList.updateSize(this.width, this.layout);
		}
		if (this.modrinthList != null) {
			this.modrinthList.updateSize(this.width, this.layout);
		}
	}

	@Override
	public void setFocused(final @Nullable GuiEventListener focused) {
		if (focused != null && !this.children().contains(focused)) {
			return;
		}
		super.setFocused(focused);
	}

	@Override
	public boolean mouseClicked(final MouseButtonEvent event, final boolean doubleClick) {
		int prevTab = this.activeTab;
		boolean handled = super.mouseClicked(event, doubleClick);
		if (this.activeTab != prevTab) {
			this.setDragging(false);
			this.setInitialFocus();
		}
		return handled;
	}

	@Override
	protected void setInitialFocus() {
		if (this.activeTab == TAB_MODRINTH && this.searchBox != null) {
			this.setInitialFocus(this.searchBox);
		}
	}

	private void onTabSelected(final Tab tab) {
		if (this.initializingTabs) {
			return;
		}
		int next = tab == this.modrinthTabDef ? TAB_MODRINTH : TAB_INSTALLED;
		this.switchTab(next);
	}

	private void switchTab(final int tab) {
		if (this.activeTab == tab) {
			return;
		}
		this.activeTab = tab;
		this.rebuildWidgets();
	}

	private void updateTabLabels() {
		if (this.tabNavigationBar == null) {
			return;
		}
		int count = WebMods.listMods().size();
		Component label = Component.literal("Installed Mods (" + count + ")");
		if (!this.tabNavigationBar.children().isEmpty()
				&& this.tabNavigationBar.children().get(0) instanceof TabButton btn) {
			btn.setMessage(label);
		}
	}

	private boolean isEffectiveEnabled(final WebMods.InstalledMod mod) {
		Boolean pending = this.pendingEnabled.get(mod.file);
		return pending != null ? pending : mod.enabled;
	}

	private void prunePendingEnabled(final List<WebMods.InstalledMod> all) {
		if (this.pendingEnabled.isEmpty()) {
			return;
		}
		Map<String, Boolean> currentMap = new LinkedHashMap<>(all.size());
		for (WebMods.InstalledMod m : all) {
			currentMap.put(m.file, m.enabled);
		}
		this.pendingEnabled.entrySet().removeIf(entry -> {
			Boolean cur = currentMap.get(entry.getKey());
			return cur == null || cur.equals(entry.getValue());
		});
	}

	private void commitPendingChanges() {
		if (this.pendingEnabled.isEmpty()) {
			return;
		}
		Map<String, Boolean> batch = new LinkedHashMap<>(this.pendingEnabled);
		this.pendingEnabled.clear();
		WebMods.applyEnabledChanges(batch);
	}

	@Override
	public void added() {
		super.added();
		WebMods.setOnChanged(this.liveListener);
		WebMods.probeBuilderIfNeeded();
		WebMods.refreshJvmDiagnostics();
		this.updateTabLabels();
		if (this.activeTab == TAB_INSTALLED) {
			if (this.modList != null) {
				WebMods.InstalledMod cur = this.selectedMod();
				this.modList.reload(cur != null ? cur.file : null);
			}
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
		if (this.activeTab == TAB_INSTALLED) {
			this.loadOnePendingModIcon();
			this.diagnosticsRefreshTicks++;
			if (this.diagnosticsRefreshTicks >= 20) {
				this.diagnosticsRefreshTicks = 0;
				WebMods.refreshJvmDiagnostics();
				List<WebMods.InstalledMod> all = WebMods.listMods();
				String nextSig = modListSignature(all);
				if (!nextSig.equals(this.lastModListSignature)) {
					this.lastModListSignature = nextSig;
					this.lastModListCount = all.size();
					this.updateButtons();
				}
			}
		} else if (this.activeTab == TAB_MODRINTH && this.searchDebounceTicks > 0) {
			this.searchDebounceTicks--;
			if (this.searchDebounceTicks == 0) {
				this.searchDebounceTicks = -1;
				this.startModrinthSearch(false);
			}
		}
	}

	@Override
	public boolean keyPressed(final KeyEvent event) {
		if (this.tabNavigationBar != null && this.tabNavigationBar.keyPressed(event)) {
			return true;
		}
		if (this.activeTab == TAB_INSTALLED) {
			if (event.hasControlDown() && event.key() == InputConstants.KEY_F && this.installedSearchBox != null) {
				this.setFocused(this.installedSearchBox);
				return true;
			}
			if (event.isEscape() && this.installedSearchBox != null
					&& this.getFocused() == this.installedSearchBox && !this.installedFilterQuery.isEmpty()) {
				this.installedFilterQuery = "";
				this.installedSearchBox.setValue("");
				return true;
			}
			if ((event.isSelection() || event.key() == InputConstants.KEY_SPACE)
					&& this.modList != null && this.getFocused() == this.modList) {
				WebMods.InstalledMod sel = this.selectedMod();
				if (sel != null && sel.isToggleable()) {
					this.playClickSound();
					this.stageToggleMod(sel);
					return true;
				}
			}
		} else if (this.activeTab == TAB_MODRINTH) {
			if (event.hasControlDown() && event.key() == InputConstants.KEY_F && this.searchBox != null) {
				this.setFocused(this.searchBox);
				return true;
			}
			if (event.isEscape() && this.searchBox != null
					&& this.getFocused() == this.searchBox && !this.searchQuery.isEmpty()) {
				this.clearSearch();
				return true;
			}
			if (this.searchBox != null && this.getFocused() == this.searchBox && event.isConfirmation()) {
				this.searchDebounceTicks = -1;
				this.startModrinthSearch(false);
				return true;
			}
			if (event.isConfirmation() && !this.mrInstalling
					&& (this.searchBox == null || this.getFocused() != this.searchBox)
					&& this.selectedHit() != null) {
				this.openSelectedDetails();
				return true;
			}
		}
		return super.keyPressed(event);
	}

	@Override
	public void onClose() {
		WebMods.clearOnChanged(this.liveListener);
		this.commitPendingChanges();
		this.minecraft.gui.setScreen(this.lastScreen);
	}

	@Override
	protected void extractMenuBackground(final GuiGraphicsExtractor graphics) {
		int tabBottom = this.tabNavigationBar != null ? this.tabNavigationBar.getRectangle().bottom() : 24;
		graphics.blit(RenderPipelines.GUI_TEXTURED, CreateWorldScreen.TAB_HEADER_BACKGROUND, 0, 0, 0.0F, 0.0F, this.width, tabBottom, 16, 16);
		this.extractMenuBackground(graphics, 0, tabBottom, this.width, this.height);
	}

	@Override
	public void extractRenderState(final GuiGraphicsExtractor graphics, final int mouseX, final int mouseY, final float a) {
		this.hoveredErrorTooltip = null;
		super.extractRenderState(graphics, mouseX, mouseY, a);

		int maxStatusW = Math.max(80, Math.min(this.width - 20, 420));
		if (this.activeTab == TAB_INSTALLED) {
			Component st = this.statusText();
			if (st != null) {
				String raw = st.getString();
				if (!raw.isEmpty()) {
					int color = st.getStyle().getColor() != null ? (0xFF000000 | st.getStyle().getColor().getValue()) : COLOR_MUTED;
					graphics.centeredText(this.font, fitText(raw, maxStatusW), this.width / 2, this.height - FOOTER_H_INSTALLED + 4, color);
				}
			}
			if (this.hoveredErrorTooltip != null && this.modList != null && this.modList.isMouseOver(mouseX, mouseY)) {
				graphics.setTooltipForNextFrame(this.font, Component.literal(this.hoveredErrorTooltip).withColor(COLOR_ERROR), mouseX, mouseY);
			}
		} else {
			if (this.mrInstalling) {
				int barW = Math.min(maxStatusW - 24, 280);
				int barX = (this.width - barW) / 2;
				int barY = this.height - 34;
				graphics.fill(barX, barY, barX + barW, barY + 4, 0xFF1A1A1A);
				graphics.outline(barX, barY, barW, 4, 0xFF606060);
				if (this.mrProgressTotal > 0) {
					int fillW = (int) Math.min(barW - 2, ((long) this.mrProgressLoaded * (barW - 2)) / this.mrProgressTotal);
					if (fillW > 0) {
						graphics.fill(barX + 1, barY + 1, barX + 1 + fillW, barY + 3, COLOR_SUCCESS);
					}
				} else {
					int span = Math.max(1, barW - 38);
					int pulse = (int) ((System.currentTimeMillis() / 12L) % span);
					int segW = Math.min(barW - 2, 36);
					graphics.fill(barX + 1 + pulse, barY + 1, Math.min(barX + barW - 1, barX + 1 + pulse + segW), barY + 3, COLOR_SUCCESS);
				}
				graphics.centeredText(this.font, fitText(this.browseStatus, maxStatusW), this.width / 2, this.height - 45, this.browseStatusColor);
			} else if (!this.browseStatus.isEmpty()) {
				graphics.centeredText(this.font, fitText(this.browseStatus, maxStatusW), this.width / 2, this.height - 41, this.browseStatusColor);
			}
		}
	}

	private void playClickSound() {
		if (this.minecraft != null) {
			this.minecraft.getSoundManager().play(SimpleSoundInstance.forUI(SoundEvents.UI_BUTTON_CLICK, 1.0F));
		}
	}

	private void onInstalledFilterChanged(final String value) {
		String next = value == null ? "" : value;
		if (next.equals(this.installedFilterQuery)) {
			return;
		}
		this.installedFilterQuery = next;
		if (this.modList != null) {
			WebMods.InstalledMod cur = this.selectedMod();
			this.modList.reload(cur != null ? cur.file : null);
		}
		this.updateButtons();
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
		if (!this.userPinnedSort) {
			if (wasEmpty && !nowEmpty && this.sortMode == SortMode.DOWNLOADS) {
				this.sortMode = SortMode.RELEVANCE;
				if (this.sortButton != null) {
					this.sortButton.setValue(this.sortMode);
				}
			} else if (!wasEmpty && nowEmpty && this.sortMode == SortMode.RELEVANCE) {
				this.sortMode = SortMode.DOWNLOADS;
				if (this.sortButton != null) {
					this.sortButton.setValue(this.sortMode);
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
		if (this.sortMode == SortMode.RELEVANCE) {
			this.sortMode = SortMode.DOWNLOADS;
			if (this.sortButton != null) {
				this.sortButton.setValue(this.sortMode);
			}
		}
		if (this.searchBox != null) {
			this.searchBox.setValue("");
		}
		this.searchDebounceTicks = -1;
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

		ModrinthClient.search(
			gen,
			q,
			"mod",
			"any",
			this.sortMode.key,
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
					this.browseStatus = "";
					this.browseStatusColor = COLOR_MUTED;
				}
				if (this.modrinthList != null) {
					this.modrinthList.rebuildFromState(!loadMore);
				}
				this.updateTabLabels();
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
				this.updateTabLabels();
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

	private void quickInstallHit(final ModrinthClient.@Nullable ProjectHit hit) {
		if (this.mrInstalling || hit == null) {
			return;
		}
		final String title = hit.title.isEmpty() ? hit.slug : hit.title;

		this.mrInstalling = true;
		this.mrProgressLoaded = 0;
		this.mrProgressTotal = 0;
		this.mrInstallingTitle = title;
		this.browseStatus = "Resolving dependencies for " + this.mrInstallingTitle + "...";
		this.browseStatusColor = COLOR_AQUA;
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
				this.browseStatus = msg;
				this.browseStatusColor = ok ? COLOR_ACTIVE_SOFT : COLOR_ERROR;
				this.updateTabLabels();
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

	private void onModAdded() {
		MOD_ICON_TRIED.clear();
		this.transientStatus = null;
		this.refreshInstalled(null);
	}

	private static String modListSignature(final List<WebMods.InstalledMod> all) {
		StringBuilder sig = new StringBuilder();
		sig.append(WebMods.isNativeLodEnabled() ? "LOD1|" : "LOD0|");
		for (WebMods.InstalledMod m : all) {
			sig.append(m.file).append(':')
				.append(m.enabled ? '1' : '0')
				.append(m.jvmTranslated ? 'J' : '-')
				.append(m.jvmRuntimeStatus).append(':')
				.append(m.runtimeError.isEmpty() ? '0' : 'E')
				.append('|');
		}
		return sig.toString();
	}

	private void onLiveUpdate() {
		WebMods.refreshJvmDiagnostics();
		List<WebMods.InstalledMod> all = WebMods.listMods();
		this.prunePendingEnabled(all);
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
		this.updateTabLabels();
		this.updateButtons();
	}

	private void refreshInstalled(final @Nullable String keepFile) {
		if (this.modList != null) {
			this.modList.reload(keepFile);
		}
		this.updateTabLabels();
		this.updateButtons();
	}

	/** Stages an enable/disable flip in memory with 0 reloads until leaving ModsScreen. */
	private void stageToggleMod(final WebMods.InstalledMod mod) {
		if (!mod.isToggleable()) {
			return;
		}
		boolean next = !this.isEffectiveEnabled(mod);
		this.setPendingEnabled(mod, next);
		if (next) {
			Set<String> reqDeps = WebMods.getInstalledRequiredDepKeys(mod.file);
			if (reqDeps != null && !reqDeps.isEmpty()) {
				for (WebMods.InstalledMod candidate : WebMods.listMods()) {
					if (reqDeps.contains(candidate.file)
							&& candidate.isToggleable()
							&& !this.isEffectiveEnabled(candidate)) {
						this.setPendingEnabled(candidate, true);
					}
				}
			}
		}
		this.transientStatus = null;
		this.updateButtons();
	}

	private void setPendingEnabled(final WebMods.InstalledMod mod, final boolean desired) {
		if (desired == mod.enabled) {
			this.pendingEnabled.remove(mod.file);
		} else {
			this.pendingEnabled.put(mod.file, desired);
		}
	}

	private void toggleSelectedMod() {
		WebMods.InstalledMod mod = this.selectedMod();
		if (mod != null && mod.isToggleable()) {
			this.stageToggleMod(mod);
		}
	}

	private void onActionButton() {
		if (WebMods.buildReadyForReload() || WebMods.profileNeedsReload()) {
			this.commitPendingChanges();
			WebMods.reloadNow();
			return;
		}
		if (WebMods.isBuilding()) {
			return;
		}
		WebMods.InstalledMod mod = this.selectedMod();
		if (mod != null && mod.canRunViaTranslator()) {
			if (WebMods.isBuilderConnected()) {
				this.commitPendingChanges();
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
			this.commitPendingChanges();
			this.rebuildMods();
		}
	}

	private void configureSelectedMod() {
		WebMods.InstalledMod mod = this.selectedMod();
		if (mod == null || isLodBacked(mod) || !this.isEffectiveEnabled(mod) || !WebMods.hasModConfigScreen(mod)) {
			return;
		}
		this.commitPendingChanges();
		if (this.minecraft != null && this.minecraft.gui != null) {
			this.minecraft.gui.setScreen(null);
		}
		if (!WebMods.openModConfigScreen(mod)) {
			if (this.minecraft != null && this.minecraft.gui != null) {
				this.minecraft.gui.setScreen(this);
			}
			this.transientStatus = "Could not open config screen for " + mod.info.name;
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

	private void removeSelectedMod() {
		WebMods.InstalledMod mod = this.selectedMod();
		if (mod == null) {
			return;
		}
		this.pendingEnabled.remove(mod.file);
		MOD_ICON_TRIED.remove(mod.file);
		MOD_ICON_CACHE.remove(mod.file);
		WebMods.remove(mod.file);
		this.transientStatus = null;
		this.refreshInstalled(null);
	}

	private void updateButtons() {
		WebMods.InstalledMod mod = this.selectedMod();
		boolean effectiveOn = mod != null && this.isEffectiveEnabled(mod);

		if (this.toggleButton != null) {
			if (mod != null && mod.isToggleable()) {
				this.toggleButton.setMessage(Component.literal(effectiveOn ? "Disable" : "Enable"));
				this.toggleButton.active = true;
			} else {
				this.toggleButton.setMessage(Component.literal("Enable"));
				this.toggleButton.active = false;
			}
		}

		if (this.configureButton != null) {
			this.configureButton.active = mod != null
				&& !isLodBacked(mod)
				&& effectiveOn
				&& WebMods.hasModConfigScreen(mod);
		}

		if (this.removeButton != null) {
			this.removeButton.active = mod != null;
		}

		if (this.actionButton != null) {
			if (WebMods.buildReadyForReload() || WebMods.profileNeedsReload()) {
				boolean inWorld = this.minecraft != null && this.minecraft.level != null;
				String label = inWorld ? "Save & Reload" : "Reload Now";
				this.actionButton.setMessage(Component.literal(label).withColor(COLOR_ACTIVE_SOFT));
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

	private @Nullable Component statusText() {
		String liveBuild = WebMods.buildStatus();
		if (WebMods.isBuilding()) {
			return Component.literal(liveBuild.isEmpty() ? "Building..." : liveBuild).withColor(COLOR_AMBER);
		}
		if (WebMods.buildReadyForReload() || WebMods.profileNeedsReload()) {
			return Component.literal("Reload required to apply changes").withColor(COLOR_ACTIVE_SOFT);
		}
		if (!this.pendingEnabled.isEmpty()) {
			int n = this.pendingEnabled.size();
			String msg = n == 1 ? "1 pending change (applied on Done)" : (n + " pending changes (applied on Done)");
			return Component.literal(msg).withColor(COLOR_AMBER);
		}
		if (this.transientStatus != null && !this.transientStatus.isEmpty()) {
			return Component.literal(this.transientStatus).withColor(COLOR_LIGHT_GRAY);
		}
		return null;
	}

	private static boolean isLodBacked(final WebMods.InstalledMod mod) {
		return mod != null && (WebMods.isNativeLodMod(mod) || WebMods.isNativeLodActiveFor(mod));
	}

	private static @Nullable String realModError(final WebMods.InstalledMod mod) {
		if (mod == null || isLodBacked(mod)) {
			return null;
		}
		if (!mod.runtimeError.isEmpty() && !mod.jvmTranslated) {
			return mod.runtimeError;
		}
		String buildErr = WebMods.modBuildError(mod.file);
		if (!buildErr.isEmpty() && !mod.jvmTranslated) {
			return buildErr;
		}
		if (mod.jvmTranslated && "error".equals(mod.jvmRuntimeStatus)) {
			if (!mod.jvmRuntimeReason.isEmpty()) {
				return mod.jvmRuntimeReason;
			}
			if (!mod.jvmLastHookError.isEmpty()) {
				return mod.jvmLastHookError;
			}
			return "Failed to initialize";
		}
		return null;
	}

	// Lazily extract at most 1 mod icon per tick so opening ModsScreen never hitches
	private void loadOnePendingModIcon() {
		if (this.minecraft == null) {
			return;
		}
		List<WebMods.InstalledMod> all = WebMods.listMods();
		for (WebMods.InstalledMod mod : all) {
			if (MOD_ICON_TRIED.contains(mod.file) || MOD_ICON_CACHE.containsKey(mod.file)) {
				continue;
			}
			MOD_ICON_TRIED.add(mod.file);
			Identifier icon = loadModIconFromStorage(mod);
			if (icon != null) {
				MOD_ICON_CACHE.put(mod.file, icon);
			}
			break;
		}
	}

	private static Identifier getModIcon(final WebMods.InstalledMod mod) {
		Identifier cached = MOD_ICON_CACHE.get(mod.file);
		return cached != null ? cached : DEFAULT_MOD_ICON;
	}

	private @Nullable Identifier loadModIconFromStorage(final WebMods.InstalledMod mod) {
		if (mod == null || mod.info.isJavaScript()) {
			return null;
		}
		byte[] archive = WebSaves.readFile(WebMods.DIR + "/" + mod.file);
		if (archive == null || archive.length < 22
				|| archive[0] != 0x50 || archive[1] != 0x4B) {
			return null;
		}
		byte[] png = extractIconPngFromZip(archive, mod.info.id);
		if (png == null || png.length < 16 || !isPngMagic(png)) {
			return null;
		}
		try {
			NativeImage image = NativeImage.read(new ByteArrayInputStream(png));
			if (image.getWidth() <= 0 || image.getHeight() <= 0) {
				image.close();
				return null;
			}
			String key = Integer.toHexString(mod.file.hashCode()) + "_" + Integer.toHexString(png.length);
			Identifier loc = Identifier.fromNamespaceAndPath("minecraft_web", "mod/icon/" + key);
			this.minecraft.getTextureManager().register(loc, new DynamicTexture(() -> "mod_icon_" + key, image));
			return loc;
		} catch (Throwable ignored) {
			return null;
		}
	}

	private static boolean isPngMagic(final byte[] b) {
		return b.length >= 8
			&& (b[0] & 0xFF) == 0x89 && b[1] == 0x50 && b[2] == 0x4E && b[3] == 0x47
			&& b[4] == 0x0D && b[5] == 0x0A && b[6] == 0x1A && b[7] == 0x0A;
	}

	private static @Nullable byte[] extractIconPngFromZip(final byte[] archive, final String modId) {
		String declaredIcon = null;
		byte[] fallbackAssetsIcon = null;
		byte[] fallbackRootIcon = null;
		String expectedAssetIcon = (modId != null && !modId.isEmpty())
			? ("assets/" + modId.toLowerCase(Locale.ROOT) + "/icon.png")
			: null;

		try (ZipInputStream zis = new ZipInputStream(new ByteArrayInputStream(archive))) {
			ZipEntry entry;
			while ((entry = zis.getNextEntry()) != null) {
				if (entry.isDirectory()) {
					continue;
				}
				String name = entry.getName();
				String low = name.toLowerCase(Locale.ROOT);
				if ("fabric.mod.json".equals(low) && declaredIcon == null) {
					byte[] jsonBytes = readZipEntryBounded(zis, 128 * 1024);
					if (jsonBytes != null) {
						declaredIcon = parseIconPathFromFabricJson(jsonBytes);
					}
					continue;
				}
				if (!low.endsWith(".png")) {
					continue;
				}
				if (declaredIcon != null && low.equals(declaredIcon.toLowerCase(Locale.ROOT))) {
					byte[] png = readZipEntryBounded(zis, MAX_ICON_BYTES);
					if (png != null && isPngMagic(png)) {
						return png;
					}
				} else if (expectedAssetIcon != null && low.equals(expectedAssetIcon)) {
					byte[] png = readZipEntryBounded(zis, MAX_ICON_BYTES);
					if (png != null && isPngMagic(png)) {
						fallbackAssetsIcon = png;
					}
				} else if ("icon.png".equals(low) || "pack.png".equals(low)) {
					byte[] png = readZipEntryBounded(zis, MAX_ICON_BYTES);
					if (png != null && isPngMagic(png)) {
						fallbackRootIcon = png;
					}
				} else if (fallbackAssetsIcon == null && low.startsWith("assets/") && low.endsWith("/icon.png")) {
					byte[] png = readZipEntryBounded(zis, MAX_ICON_BYTES);
					if (png != null && isPngMagic(png)) {
						fallbackAssetsIcon = png;
					}
				}
			}
		} catch (Throwable ignored) {
		}
		if (declaredIcon != null && fallbackAssetsIcon == null && fallbackRootIcon == null) {
			String wantLow = declaredIcon.toLowerCase(Locale.ROOT);
			try (ZipInputStream zis = new ZipInputStream(new ByteArrayInputStream(archive))) {
				ZipEntry entry;
				while ((entry = zis.getNextEntry()) != null) {
					if (!entry.isDirectory() && entry.getName().toLowerCase(Locale.ROOT).equals(wantLow)) {
						byte[] png = readZipEntryBounded(zis, MAX_ICON_BYTES);
						if (png != null && isPngMagic(png)) {
							return png;
						}
						break;
					}
				}
			} catch (Throwable ignored) {
			}
		}
		return fallbackAssetsIcon != null ? fallbackAssetsIcon : fallbackRootIcon;
	}

	private static @Nullable byte[] readZipEntryBounded(final ZipInputStream zis, final int maxBytes) {
		try {
			ByteArrayOutputStream baos = new ByteArrayOutputStream(2048);
			byte[] buf = new byte[4096];
			int total = 0;
			int n;
			while ((n = zis.read(buf)) > 0) {
				total += n;
				if (total > maxBytes) {
					return null;
				}
				baos.write(buf, 0, n);
			}
			return baos.toByteArray();
		} catch (Throwable ignored) {
			return null;
		}
	}

	private static @Nullable String parseIconPathFromFabricJson(final byte[] jsonBytes) {
		try {
			JsonElement root = JsonParser.parseString(new String(jsonBytes, StandardCharsets.UTF_8));
			if (root == null || !root.isJsonObject()) {
				return null;
			}
			JsonObject obj = root.getAsJsonObject();
			JsonElement iconEl = obj.get("icon");
			if (iconEl == null || iconEl.isJsonNull()) {
				return null;
			}
			if (iconEl.isJsonPrimitive()) {
				String p = iconEl.getAsString().trim();
				return p.isEmpty() ? null : stripLeadingSlash(p);
			}
			if (iconEl.isJsonObject()) {
				JsonObject sizes = iconEl.getAsJsonObject();
				String best = null;
				int bestScore = Integer.MAX_VALUE;
				for (Map.Entry<String, JsonElement> e : sizes.entrySet()) {
					if (e.getValue() == null || !e.getValue().isJsonPrimitive()) {
						continue;
					}
					String path = stripLeadingSlash(e.getValue().getAsString().trim());
					if (path.isEmpty()) {
						continue;
					}
					int sz = 64;
					try {
						sz = Integer.parseInt(e.getKey());
					} catch (NumberFormatException ignored) {
					}
					int score = Math.abs(sz - 64);
					if (score < bestScore) {
						bestScore = score;
						best = path;
					}
				}
				return best;
			}
		} catch (Throwable ignored) {
		}
		return null;
	}

	private static String stripLeadingSlash(final String p) {
		return p.startsWith("/") ? p.substring(1) : p;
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

	private static final class StubTab implements Tab {
		private final Component title;
		private final FrameLayout emptyLayout = new FrameLayout();

		StubTab(final Component title) {
			this.title = title;
		}

		@Override
		public Component getTabTitle() {
			return this.title;
		}

		@Override
		public Component getTabExtraNarration() {
			return Component.empty();
		}

		@Override
		public void visitChildren(final Consumer<AbstractWidget> consumer) {
		}

		@Override
		public void doLayout(final ScreenRectangle rectangle) {
		}

		@Override
		public Layout getLayout() {
			return this.emptyLayout;
		}
	}

	private final class ModrinthList extends ObjectSelectionList<ModrinthList.Entry> {
		ModrinthList(final Minecraft minecraft, final int width, final int height, final int y) {
			super(minecraft, width, height, y, 44);
			this.centerListVertically = false;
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
					: "No mods found.";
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
					: ("Load More (" + ModsScreen.this.browseHits.size() + " / "
						+ ModrinthClient.formatCount(ModsScreen.this.browseTotalHits) + ")");
				this.addEntry(new Entry(null, moreLabel, COLOR_AQUA, true));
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
			return Math.min(Math.max(200, ModsScreen.this.width - 36), 380);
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

				if (this.hit == null) {
					if (this.isLoadMore && hovered) {
						graphics.fill(x, y + 2, x + w, y + h - 2, 0x22FFFFFF);
					}
					graphics.centeredText(
						ModsScreen.this.font,
						ModsScreen.this.fitText(this.message == null ? "" : this.message, Math.max(0, w - 8)),
						x + w / 2,
						this.getContentYMiddle() - 4,
						this.messageColor);
					return;
				}

				if (hovered && ModrinthList.this.getSelected() != this) {
					graphics.fill(x, y, x + w, y + h, 0x16FFFFFF);
				}

				int thumbX = x + 2;
				int thumbY = y + Math.max(2, (h - 32) / 2);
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

				int tx = thumbX + 36;
				int rightEdge = x + w - 4;
				int textW = Math.max(0, rightEdge - tx);
				if (textW <= 0) {
					return;
				}

				int rx = rightEdge;
				if (this.isInstalledCached()) {
					String inst = "Installed";
					int iw = ModsScreen.this.font.width(inst);
					if (rx - iw > tx + 44) {
						rx -= iw;
						graphics.text(ModsScreen.this.font, inst, rx, y + 3, COLOR_ACTIVE_SOFT);
						rx -= 6;
					}
				}

				String dlStr = this.hit.formattedDownloads();
				int dlw = ModsScreen.this.font.width(dlStr);
				if (rx - dlw > tx + 48) {
					rx -= dlw;
					graphics.text(ModsScreen.this.font, dlStr, rx, y + 3, COLOR_LIGHT_GRAY);
					rx -= 6;
				}

				int maxTitleW = Math.max(0, rx - tx);
				if (maxTitleW > 0) {
					String titleStr = this.hit.title.isEmpty() ? this.hit.slug : this.hit.title;
					int tw = ModsScreen.this.font.width(titleStr);
					if (tw <= maxTitleW) {
						graphics.text(ModsScreen.this.font, titleStr, tx, y + 3, COLOR_WHITE);
						if (!this.hit.author.isEmpty() && maxTitleW - tw > 28) {
							String by = " by " + this.hit.author;
							graphics.text(ModsScreen.this.font, ModsScreen.this.fitText(by, maxTitleW - tw), tx + tw, y + 3, COLOR_MUTED);
						}
					} else {
						graphics.text(ModsScreen.this.font, ModsScreen.this.fitText(titleStr, maxTitleW), tx, y + 3, COLOR_WHITE);
					}
				}

				String desc = this.hit.description.replace('\r', ' ').replace('\n', ' ').trim();
				graphics.text(ModsScreen.this.font, ModsScreen.this.fitText(desc, textW), tx, y + 15, COLOR_TEXT_GRAY);

				if (this.hit.isOutdatedMcVersion()) {
					String mcNote = "MC " + this.hit.latestMcVersion();
					int mcW = ModsScreen.this.font.width(mcNote);
					graphics.text(ModsScreen.this.font, mcNote, tx, y + 27, COLOR_AMBER);
					int remW = textW - mcW - 6;
					if (remW > 36) {
						String cats = categorySummary(this.hit);
						if (!cats.isEmpty()) {
							graphics.text(ModsScreen.this.font, ModsScreen.this.fitText("· " + cats, remW), tx + mcW + 5, y + 27, COLOR_MUTED);
						}
					}
				} else {
					String meta = this.hit.metaSummary();
					if (!meta.isEmpty()) {
						graphics.text(ModsScreen.this.font, ModsScreen.this.fitText(meta, textW), tx, y + 27, COLOR_MUTED);
					}
				}
			}

			@Override
			public boolean mouseClicked(final MouseButtonEvent event, final boolean doubleClick) {
				if (this.isLoadMore) {
					ModsScreen.this.playClickSound();
					ModsScreen.this.startModrinthSearch(true);
					return true;
				}
				if (this.hit == null) {
					return false;
				}
				ModrinthList.this.setSelected(this);
				if (doubleClick && !ModsScreen.this.mrInstalling) {
					ModsScreen.this.playClickSound();
					ModsScreen.this.openSelectedDetails();
					return true;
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
			super(minecraft, width, height, y, 36);
			this.centerListVertically = false;
			this.reload(ModsScreen.this.selectedModFile);
		}

		void reload(final @Nullable String selectFile) {
			double prevScroll = this.scrollAmount();
			this.clearEntries();
			List<WebMods.InstalledMod> all = WebMods.listMods();
			ModsScreen.this.prunePendingEnabled(all);
			ModsScreen.this.lastModListCount = all.size();
			ModsScreen.this.lastModListSignature = modListSignature(all);

			if (all.isEmpty()) {
				this.addEntry(new Entry(null, true));
				this.setSelected(null);
				return;
			}

			String q = ModsScreen.this.installedFilterQuery.trim().toLowerCase(Locale.ROOT);
			InstalledFilter mode = ModsScreen.this.installedFilterMode;
			Entry pick = null;
			int shown = 0;
			for (WebMods.InstalledMod mod : all) {
				boolean effOn = ModsScreen.this.isEffectiveEnabled(mod);
				if (mode == InstalledFilter.ENABLED && !effOn) {
					continue;
				}
				if (mode == InstalledFilter.DISABLED && effOn) {
					continue;
				}
				if (!q.isEmpty() && !matchesFilter(mod, q)) {
					continue;
				}
				Entry entry = new Entry(mod, false);
				this.addEntry(entry);
				shown++;
				if (selectFile != null && selectFile.equals(mod.file)) {
					pick = entry;
				}
			}
			if (shown == 0) {
				this.addEntry(new Entry(null, false));
				this.setSelected(null);
				this.setScrollAmount(0.0);
				return;
			}
			this.setSelected(pick != null ? pick : this.children().get(0));
			if (prevScroll > 0.0) {
				this.setScrollAmount(Math.min(prevScroll, this.maxScrollAmount()));
			}
		}

		private boolean matchesFilter(final WebMods.InstalledMod mod, final String q) {
			if (mod.info.name.toLowerCase(Locale.ROOT).contains(q)) {
				return true;
			}
			if (mod.info.id.toLowerCase(Locale.ROOT).contains(q)) {
				return true;
			}
			if (mod.file.toLowerCase(Locale.ROOT).contains(q)) {
				return true;
			}
			if (mod.info.author.toLowerCase(Locale.ROOT).contains(q)) {
				return true;
			}
			return mod.info.description.toLowerCase(Locale.ROOT).contains(q);
		}

		@Override
		public void setSelected(final @Nullable Entry selected) {
			if (selected != null && selected.mod == null) {
				super.setSelected(null);
				ModsScreen.this.selectedModFile = null;
			} else {
				super.setSelected(selected);
				ModsScreen.this.selectedModFile = selected != null && selected.mod != null ? selected.mod.file : null;
			}
			ModsScreen.this.transientStatus = null;
			ModsScreen.this.updateButtons();
		}

		@Override
		public int getRowWidth() {
			return Math.min(Math.max(200, ModsScreen.this.width - 36), 380);
		}

		final class Entry extends ObjectSelectionList.Entry<Entry> {
			final WebMods.@Nullable InstalledMod mod;
			final boolean emptyInstallList;

			Entry(final WebMods.@Nullable InstalledMod mod, final boolean emptyInstallList) {
				this.mod = mod;
				this.emptyInstallList = emptyInstallList;
			}

			@Override
			public void extractContent(final GuiGraphicsExtractor graphics, final int mouseX, final int mouseY, final boolean hovered, final float a) {
				int x = this.getContentX();
				int y = this.getContentY();
				int w = this.getContentWidth();
				int h = this.getContentHeight();

				if (this.mod == null) {
					int availW = Math.max(0, w - 8);
					int centerX = x + w / 2;
					if (!this.emptyInstallList) {
						graphics.centeredText(
							ModsScreen.this.font,
							ModsScreen.this.fitText("No mods match the current filter.", availW),
							centerX,
							this.getContentYMiddle() - 4,
							COLOR_MUTED);
						return;
					}
					if (ModsScreen.this.font.width(EMPTY_HINT) <= availW) {
						graphics.centeredText(ModsScreen.this.font, EMPTY_HINT, centerX, this.getContentYMiddle() - 4, COLOR_MUTED);
					} else {
						graphics.centeredText(ModsScreen.this.font, ModsScreen.this.fitText(EMPTY_HINT_LINE_1, availW), centerX, y + 4, COLOR_MUTED);
						graphics.centeredText(ModsScreen.this.font, ModsScreen.this.fitText(EMPTY_HINT_LINE_2, availW), centerX, y + 17, COLOR_MUTED);
					}
					return;
				}

				if (hovered && ModList.this.getSelected() != this) {
					graphics.fill(x, y, x + w, y + h, 0x16FFFFFF);
				}

				boolean effEnabled = ModsScreen.this.isEffectiveEnabled(this.mod);
				String errMsg = realModError(this.mod);
				if (hovered && errMsg != null) {
					ModsScreen.this.hoveredErrorTooltip = errMsg.length() > 96 ? (errMsg.substring(0, 93) + "...") : errMsg;
				}

				// Left 32x32 mod icon (pure vanilla blit, no duplicate hover overlay)
				int iconX = x + 2;
				int iconY = y + Math.max(0, (h - 32) / 2);
				Identifier iconTex = getModIcon(this.mod);
				graphics.blit(RenderPipelines.GUI_TEXTURED, iconTex, iconX, iconY, 0.0F, 0.0F, 32, 32, 32, 32);
				if (!effEnabled) {
					graphics.fill(iconX, iconY, iconX + 32, iconY + 32, 0x70000000);
				}

				int textX = iconX + 36;
				int rightEdge = x + w - 6;
				int textW = Math.max(0, rightEdge - textX);
				if (textW <= 0) {
					return;
				}

				// Simple vanilla right-aligned ON / OFF (or Error) state text
				String stateLabel;
				int stateColor;
				if (!this.mod.isToggleable()) {
					stateLabel = "Unsupported";
					stateColor = COLOR_MUTED;
				} else if (errMsg != null && effEnabled) {
					stateLabel = "Error";
					stateColor = COLOR_ERROR;
				} else if (effEnabled) {
					stateLabel = "ON";
					stateColor = COLOR_SUCCESS;
				} else {
					stateLabel = "OFF";
					stateColor = COLOR_MUTED;
				}

				int stateW = ModsScreen.this.font.width(stateLabel);
				int titleRight = rightEdge;
				if (textW > stateW + 32) {
					graphics.text(ModsScreen.this.font, stateLabel, rightEdge - stateW, y + 4, stateColor);
					titleRight = rightEdge - stateW - 8;
				}

				// Line 1: Mod Name + muted version
				int maxTitleW = Math.max(0, titleRight - textX);
				if (maxTitleW > 0) {
					String name = this.mod.info.name.isEmpty() ? this.mod.file : this.mod.info.name;
					int nameColor = effEnabled ? COLOR_WHITE : COLOR_LIGHT_GRAY;
					int nw = ModsScreen.this.font.width(name);
					if (nw <= maxTitleW) {
						graphics.text(ModsScreen.this.font, name, textX, y + 4, nameColor);
						if (!this.mod.info.version.isEmpty() && maxTitleW - nw > 28) {
							String ver = " " + this.mod.info.version;
							graphics.text(ModsScreen.this.font, ModsScreen.this.fitText(ver, maxTitleW - nw), textX + nw, y + 4, COLOR_MUTED);
						}
					} else {
						graphics.text(ModsScreen.this.font, ModsScreen.this.fitText(name, maxTitleW), textX, y + 4, nameColor);
					}
				}

				// Line 2: Clean 1-line summary (or concise error if genuinely broken)
				String summary = buildRowSummary(this.mod, errMsg);
				if (!summary.isEmpty()) {
					int subColor = (errMsg != null && effEnabled) ? COLOR_ERROR : COLOR_MUTED;
					graphics.text(ModsScreen.this.font, ModsScreen.this.fitText(summary, textW), textX, y + 17, subColor);
				}
			}

			@Override
			public boolean mouseClicked(final MouseButtonEvent event, final boolean doubleClick) {
				if (this.mod == null) {
					return false;
				}
				ModList.this.setSelected(this);
				return super.mouseClicked(event, doubleClick);
			}

			@Override
			public Component getNarration() {
				if (this.mod == null) {
					return Component.literal(this.emptyInstallList ? EMPTY_HINT : "No mods match filter");
				}
				boolean on = ModsScreen.this.isEffectiveEnabled(this.mod);
				return Component.translatable("narrator.select",
					Component.literal(this.mod.info.name + (on ? " ON" : " OFF")));
			}
		}

		private String buildRowSummary(final WebMods.InstalledMod mod, final @Nullable String errMsg) {
			if (errMsg != null && ModsScreen.this.isEffectiveEnabled(mod)) {
				return errMsg;
			}
			ModJarInspector.ModInfo info = mod.info;
			if (!info.description.isEmpty()) {
				return info.description.replace('\r', ' ').replace('\n', ' ').trim();
			}
			if (!info.author.isEmpty()) {
				return "by " + info.author;
			}
			return "";
		}
	}
}
