// minecraft-web by chiikabu (https://github.com/chiikabu)

package net.minecraft.client.web.shaderpack;

import com.mojang.blaze3d.webgpu.WebGpuBackend;
import java.util.ArrayList;
import java.util.List;
import net.minecraft.client.Minecraft;
import net.minecraft.client.Options;
import net.minecraft.client.gui.GuiGraphicsExtractor;
import net.minecraft.client.gui.components.Button;
import net.minecraft.client.gui.components.EditBox;
import net.minecraft.client.gui.components.ObjectSelectionList;
import net.minecraft.client.gui.screens.Screen;
import net.minecraft.client.input.KeyEvent;
import net.minecraft.client.input.MouseButtonEvent;
import net.minecraft.client.renderer.RenderPipelines;
import net.minecraft.client.web.RelaysScreen;
import net.minecraft.client.web.WebSaves;
import net.minecraft.client.web.mods.ModrinthClient;
import net.minecraft.client.web.mods.ModrinthProjectScreen;
import net.minecraft.network.chat.CommonComponents;
import net.minecraft.network.chat.Component;
import net.minecraft.resources.Identifier;
import org.jspecify.annotations.Nullable;
import org.teavm.jso.JSBody;

/**
 * Shader Packs manager &amp; Modrinth Shader Browser screen:
 * <ul>
 *   <li><b>Installed</b> tab: select, configure, add, or remove installed shader packs and adjust render scale.</li>
 *   <li><b>Browse Modrinth</b> tab: search, browse, preview, and 1-click install Iris/OptiFine shader packs
 *       directly from Modrinth (works directly over HTTPS without a relay, or through configured relays).</li>
 * </ul>
 */
public class ShaderPackScreen extends Screen {
	private static final Component TITLE = Component.literal("Shader Packs");
	private static final Component OFF = Component.literal("(Off)");
	private static final String EMPTY_HINT =
		"Open Browse Modrinth above to install shaders, or drop a .zip";

	private static final float[] RENDER_SCALES = { 1.0F, 0.85F, 0.75F, 0.67F, 0.50F };

	private static final int TAB_INSTALLED = 0;
	private static final int TAB_MODRINTH = 1;

	private static final int HEADER_H = 30;
	private static final int TOOLBAR_H = 26;
	private static final int FOOTER_H_INSTALLED = 76;
	private static final int FOOTER_H_MODRINTH = 54;
	private static final int PAGE_SIZE = 20;

	private static final int COLOR_SUCCESS = 0xFF7CE88C;
	private static final int COLOR_ACTIVE = 0xFFFFFF55;
	private static final int COLOR_MUTED = 0xFFA4A4A4;
	private static final int COLOR_LIGHT = 0xFFD0D0D0;
	private static final int COLOR_DIM = 0xFF828282;
	private static final int COLOR_WHITE = -1;
	private static final int COLOR_ERROR = 0xFFFF6B6B;
	private static final int COLOR_AMBER = 0xFFF5C156;
	private static final int COLOR_SKY = 0xFF7AD7F0;

	private static final String[] SORT_KEYS = { "downloads", "relevance", "updated", "newest" };
	private static final String[] SORT_LABELS = { "Downloads", "Relevance", "Updated", "Newest" };

	private static final String[] MC_KEYS = { "any", "26.3", "26.x" };
	private static final String[] MC_LABELS = { "MC: Any", "MC: 26.3", "MC: 26.x" };

	private final Screen lastScreen;
	private final Options options;

	// Shared top header controls
	private int activeTab = TAB_INSTALLED;
	private @Nullable Button installedTabButton;
	private @Nullable Button modrinthTabButton;
	private @Nullable Button routeButton;

	// Installed tab state
	private @Nullable PackList packList;
	private @Nullable Button optionsButton;
	private @Nullable Button renderScaleButton;
	private @Nullable Button applyReloadButton;
	private @Nullable Button removeButton;
	private boolean reloading;

	// Modrinth Browse Shaders tab state (persisted across resizes & Details sub-screen)
	private @Nullable EditBox searchBox;
	private @Nullable Button clearSearchButton;
	private @Nullable Button sortFilterButton;
	private @Nullable Button mcFilterButton;
	private @Nullable ModrinthList modrinthList;
	private @Nullable Button mrInstallButton;
	private @Nullable Button mrDetailsButton;
	private @Nullable Button mrRefreshButton;

	private String searchQuery = "";
	private int sortIdx;
	private boolean userPinnedSort;
	private int mcIdx; // 0 = MC: Any (shader packs are version-independent)
	private final List<ModrinthClient.ProjectHit> browseHits = new ArrayList<>();
	private int browseTotalHits;
	private boolean browseHasMore;
	private boolean browseLoading;
	private boolean browseLoadingMore;
	private boolean browseInitialized;
	private boolean browseHadNoRelayError;
	private String browseStatus = "";
	private int browseStatusColor = COLOR_MUTED;
	private int searchDebounceTicks = -1;
	private boolean mrInstalling;
	private int mrProgressLoaded;
	private int mrProgressTotal;

	public ShaderPackScreen(final Screen lastScreen, final Options options) {
		super(TITLE);
		this.lastScreen = lastScreen;
		this.options = options;
	}

	@Override
	protected void init() {
		int tabGap = 6;
		int tab1W = 104;
		int tab2W = 114;
		int tabsTotalW = tab1W + tabGap + tab2W;
		int tabsLeft = Math.max(8, (this.width - tabsTotalW) / 2);

		int installedCount = ShaderPacks.list().size();
		this.installedTabButton = this.addRenderableWidget(
			Button.builder(Component.literal("Installed (" + installedCount + ")"), b -> this.switchTab(TAB_INSTALLED))
				.bounds(tabsLeft, 6, tab1W, 20).build());
		this.modrinthTabButton = this.addRenderableWidget(
			Button.builder(Component.literal("Browse Modrinth"), b -> this.switchTab(TAB_MODRINTH))
				.bounds(tabsLeft + tab1W + tabGap, 6, tab2W, 20).build());

		int routeW = 88;
		int routeX = Math.max(tabsLeft + tabsTotalW + 8, this.width - routeW - 8);
		if (routeX + routeW <= this.width - 2) {
			this.routeButton = this.addRenderableWidget(
				Button.builder(routeButtonText(), b -> this.onRouteButtonClicked())
					.bounds(routeX, 6, routeW, 20).build());
		} else {
			this.routeButton = null;
		}

		// Clear stale pointers before building active tab
		this.packList = null;
		this.optionsButton = null;
		this.renderScaleButton = null;
		this.applyReloadButton = null;
		this.removeButton = null;
		this.searchBox = null;
		this.clearSearchButton = null;
		this.sortFilterButton = null;
		this.mcFilterButton = null;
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
		this.packList = new PackList(this.minecraft, this.width, listH, listTop);
		this.addRenderableWidget(this.packList);

		int row1Y = this.height - 48;
		int row2Y = this.height - 24;
		boolean showReload = !WebGpuBackend.live() || !ShaderPacks.webgpuShadersEnabled();
		if (showReload) {
			int total1 = 156 + 6 + 156;
			int x1 = (this.width - total1) / 2;
			this.renderScaleButton = this.addRenderableWidget(
				Button.builder(renderScaleLabel(), b -> this.onCycleRenderScale()).bounds(x1, row1Y, 156, 20).build());
			this.applyReloadButton = this.addRenderableWidget(
				Button.builder(Component.literal("Apply & Reload"), b -> this.onApplyAndReload()).bounds(x1 + 162, row1Y, 156, 20).build());
		} else {
			this.renderScaleButton = this.addRenderableWidget(
				Button.builder(renderScaleLabel(), b -> this.onCycleRenderScale()).bounds((this.width - 156) / 2, row1Y, 156, 20).build());
			this.applyReloadButton = null;
		}

		int total2 = 75 + 6 + 75 + 6 + 75 + 6 + 75;
		int x2 = (this.width - total2) / 2;
		this.addRenderableWidget(
			Button.builder(Component.literal("Add Pack..."), b -> ShaderPacks.choosePack(this::refreshInstalled))
				.bounds(x2, row2Y, 75, 20).build());
		this.optionsButton = this.addRenderableWidget(
			Button.builder(Component.literal("Options..."), b -> this.openOptions())
				.bounds(x2 + 81, row2Y, 75, 20).build());
		this.removeButton = this.addRenderableWidget(
			Button.builder(Component.literal("Remove"), b -> this.removeSelected())
				.bounds(x2 + 162, row2Y, 75, 20).build());
		this.addRenderableWidget(
			Button.builder(CommonComponents.GUI_DONE, b -> this.onDone())
				.bounds(x2 + 243, row2Y, 75, 20).build());

		this.updateSelectionState();
	}

	private void initModrinthTab() {
		int barW = Math.min(this.width - 16, 448);
		int barL = (this.width - barW) / 2;
		int barY = HEADER_H + 3;

		int clearW = 18;
		int sortW = 72;
		int mcW = 62;
		int gap = 4;
		int searchW = Math.max(90, barW - (clearW + sortW + mcW + gap * 3));

		this.searchBox = new EditBox(this.font, barL, barY, searchW, 20, Component.literal("Search Shaders"));
		this.searchBox.setMaxLength(120);
		this.searchBox.setValue(this.searchQuery);
		this.searchBox.setHint(Component.literal("Search Modrinth shaders (Ctrl+F)...").withColor(COLOR_DIM));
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
		bx += sortW + gap;
		this.mcFilterButton = this.addRenderableWidget(
			Button.builder(Component.literal(MC_LABELS[this.mcIdx]), b -> this.cycleMcVersion())
				.bounds(bx, barY, mcW, 20).build());

		int listTop = HEADER_H + TOOLBAR_H + 2;
		int listH = Math.max(48, this.height - listTop - FOOTER_H_MODRINTH);
		this.modrinthList = new ModrinthList(this.minecraft, this.width, listH, listTop);
		this.addRenderableWidget(this.modrinthList);

		int btnY = this.height - 26;
		int totalW = 84 + 4 + 78 + 4 + 64 + 4 + 60;
		int x = (this.width - totalW) / 2;
		this.mrInstallButton = this.addRenderableWidget(
			Button.builder(Component.literal("Install"), b -> this.onModrinthPrimaryAction())
				.bounds(x, btnY, 84, 20).build());
		this.mrDetailsButton = this.addRenderableWidget(
			Button.builder(Component.literal("Details..."), b -> this.openSelectedDetails())
				.bounds(x + 88, btnY, 78, 20).build());
		this.mrRefreshButton = this.addRenderableWidget(
			Button.builder(Component.literal("Refresh"), b -> {
				ModrinthClient.clearFailedThumbnails();
				this.startModrinthSearch(false);
			})
				.bounds(x + 170, btnY, 64, 20).build());
		this.addRenderableWidget(
			Button.builder(CommonComponents.GUI_DONE, b -> this.onDone())
				.bounds(x + 238, btnY, 60, 20).build());

		if (!this.browseInitialized) {
			this.browseInitialized = true;
			this.startModrinthSearch(false);
		} else if (this.browseHadNoRelayError && !ModrinthClient.relayInfo().needsRelaySetup()) {
			this.browseHadNoRelayError = false;
			this.startModrinthSearch(false);
		} else {
			this.modrinthList.rebuildFromState();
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

	private void onRouteButtonClicked() {
		ModrinthClient.RelayInfo ri = ModrinthClient.relayInfo();
		if (ri.needsRelaySetup()) {
			this.minecraft.gui.setScreen(new RelaysScreen(this));
			return;
		}
		if (ri.relayCount <= 0) {
			this.minecraft.gui.setScreen(new RelaysScreen(this));
			return;
		}
		ModrinthClient.cycleRouteMode();
		this.updateTabStyles();
		if (this.activeTab == TAB_MODRINTH) {
			this.startModrinthSearch(false);
		}
	}

	private void updateTabStyles() {
		int count = ShaderPacks.list().size();
		if (this.installedTabButton != null) {
			this.installedTabButton.setMessage(Component.literal("Installed (" + count + ")"));
			this.installedTabButton.active = this.activeTab != TAB_INSTALLED;
		}
		if (this.modrinthTabButton != null) {
			this.modrinthTabButton.setMessage(Component.literal("Browse Modrinth"));
			this.modrinthTabButton.active = this.activeTab != TAB_MODRINTH;
		}
		if (this.routeButton != null) {
			this.routeButton.setMessage(routeButtonText());
		}
	}

	private static Component routeButtonText() {
		ModrinthClient.RelayInfo ri = ModrinthClient.relayInfo();
		String label = ri.routeButtonLabel();
		if (ri.needsRelaySetup()) {
			return Component.literal(label).withColor(COLOR_AMBER);
		}
		return Component.literal(label);
	}

	@Override
	public void added() {
		super.added();
		this.updateTabStyles();
		if (this.activeTab == TAB_INSTALLED) {
			if (this.packList != null) {
				this.packList.reload();
			}
			this.updateSelectionState();
		} else {
			if (this.browseHadNoRelayError && !ModrinthClient.relayInfo().needsRelaySetup()) {
				this.browseHadNoRelayError = false;
				this.startModrinthSearch(false);
			}
			this.updateModrinthButtons();
		}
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
		if (this.activeTab == TAB_MODRINTH) {
			if (event.hasControlDown() && event.key() == 70 && this.searchBox != null) {
				this.setFocused(this.searchBox);
				return true;
			}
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

	// ---- Installed Tab Actions ----

	private static Component renderScaleLabel() {
		int pct = Math.round(ShaderPacks.renderScale() * 100.0F);
		return Component.literal("Render Scale: " + pct + "%");
	}

	private void onCycleRenderScale() {
		float cur = ShaderPacks.renderScale();
		float next = RENDER_SCALES[0];
		for (int i = 0; i < RENDER_SCALES.length; i++) {
			if (RENDER_SCALES[i] < cur - 0.01F) {
				next = RENDER_SCALES[i];
				break;
			}
		}
		ShaderPacks.setRenderScale(next);
		if (this.renderScaleButton != null) {
			this.renderScaleButton.setMessage(renderScaleLabel());
		}
	}

	private @Nullable String pickedFile() {
		return this.packList != null && this.packList.getSelected() != null && !this.packList.getSelected().isHint
			? this.packList.getSelected().file : ShaderPacks.selected();
	}

	private static boolean canSwitchToWebGpu() {
		return !WebGpuBackend.live() && WebGpuBackend.override() >= 0 && hasWebGpuJs();
	}

	private boolean needsBackendReload() {
		String picked = this.pickedFile();
		if (WebGpuBackend.live()) {
			return picked != null && !ShaderPacks.webgpuShadersEnabled();
		}
		return picked == null && canSwitchToWebGpu();
	}

	private void updateSelectionState() {
		String picked = this.pickedFile();
		if (this.optionsButton != null) {
			this.optionsButton.active = picked != null && !this.reloading;
		}
		if (this.removeButton != null) {
			this.removeButton.active = picked != null && !this.reloading;
		}
		if (this.renderScaleButton != null) {
			this.renderScaleButton.active = !this.reloading;
			this.renderScaleButton.setMessage(renderScaleLabel());
		}
		if (this.applyReloadButton != null) {
			boolean show = this.needsBackendReload();
			this.applyReloadButton.visible = show;
			this.applyReloadButton.active = show && !this.reloading;
		}
	}

	private void openOptions() {
		if (this.packList == null || this.packList.getSelected() == null || this.packList.getSelected().file == null) {
			return;
		}
		ShaderOptionsScreen screen = ShaderOptionsScreen.open(this, this.options, this.packList.getSelected().file);
		if (screen != null) {
			this.minecraft.gui.setScreen(screen);
		}
	}

	private Component statusText() {
		if (this.reloading) {
			return Component.literal("Reloading...").withColor(0xFFFFD866);
		}
		String picked = this.pickedFile();
		if (WebGpuBackend.live() && picked != null && !ShaderPacks.webgpuShadersEnabled()) {
			String name = stripZip(picked);
			return Component.literal("Click 'Apply & Reload' to apply " + name + ".").withColor(0xFFFFD866);
		}
		if (!WebGpuBackend.live() && picked == null && canSwitchToWebGpu()) {
			return Component.literal("Shaders are off.").withColor(0xFFA0A0A0);
		}
		String selected = ShaderPacks.selected();
		boolean differs = picked == null ? selected != null : !picked.equals(selected);
		if (differs) {
			if (picked != null) {
				return Component.literal("Click Done to apply " + stripZip(picked) + ".").withColor(0xFFA0E0FF);
			}
			return Component.literal("Click Done to turn shaders off.").withColor(0xFFA0E0FF);
		}
		if (selected == null) {
			return Component.literal("Shaders are off.").withColor(0xFFA0A0A0);
		}
		String name = stripZip(selected);
		String s = ShaderPacks.status();
		if (s.isEmpty() || "Active".equals(s)) {
			return Component.literal(name).withColor(0xFFA0A0A0);
		}
		return Component.literal(name + ": " + s).withColor(0xFFA0A0A0);
	}

	private void refreshInstalled() {
		if (this.packList != null) {
			this.packList.reload();
		}
		this.updateTabStyles();
		this.updateSelectionState();
	}

	private void removeSelected() {
		if (this.packList != null && this.packList.getSelected() != null && this.packList.getSelected().file != null) {
			ShaderPacks.remove(this.packList.getSelected().file);
			this.packList.reload();
			this.updateTabStyles();
			this.updateSelectionState();
		}
	}

	private void onApplyAndReload() {
		if (this.reloading) {
			return;
		}
		this.reloading = true;
		if (this.packList != null && this.packList.getSelected() != null && !this.packList.getSelected().isHint) {
			ShaderPacks.select(this.packList.getSelected().file);
		}
		WebSaves.flush();
		this.updateSelectionState();
		reloadPageSoon();
	}

	private void onDone() {
		if (this.activeTab == TAB_INSTALLED && this.packList != null && this.packList.getSelected() != null && !this.packList.getSelected().isHint) {
			ShaderPacks.select(this.packList.getSelected().file);
		}
		this.minecraft.gui.setScreen(this.lastScreen);
	}

	@Override
	public void onClose() {
		this.onDone();
	}

	// ---- Modrinth Shader Browser Actions ----

	private void onSearchInputChanged(final String value) {
		String next = value == null ? "" : value;
		if (next.equals(this.searchQuery)) {
			return;
		}
		boolean wasEmpty = this.searchQuery.trim().isEmpty();
		boolean nowEmpty = next.trim().isEmpty();
		this.searchQuery = next;
		if (this.clearSearchButton != null) {
			this.clearSearchButton.active = !next.isEmpty();
		}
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
		this.searchDebounceTicks = 8;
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

	private void cycleMcVersion() {
		this.mcIdx = (this.mcIdx + 1) % MC_KEYS.length;
		if (this.mcFilterButton != null) {
			this.mcFilterButton.setMessage(Component.literal(MC_LABELS[this.mcIdx]));
		}
		this.startModrinthSearch(false);
	}

	private void startModrinthSearch(final boolean loadMore) {
		if (loadMore && (this.browseLoading || this.browseLoadingMore || !this.browseHasMore)) {
			return;
		}
		int offset = loadMore ? this.browseHits.size() : 0;
		int gen = ModrinthClient.nextSearchGeneration();
		this.searchDebounceTicks = -1;
		this.browseHadNoRelayError = false;

		if (loadMore) {
			this.browseLoadingMore = true;
			this.browseStatus = "Loading more shaders...";
			this.browseStatusColor = COLOR_MUTED;
		} else {
			this.browseLoading = true;
			this.browseLoadingMore = false;
			this.browseHits.clear();
			this.browseTotalHits = 0;
			this.browseHasMore = false;
			this.browseStatus = "Searching Modrinth shaders...";
			this.browseStatusColor = COLOR_MUTED;
			if (this.modrinthList != null) {
				this.modrinthList.rebuildFromState();
			}
		}
		this.updateModrinthButtons();

		ModrinthClient.search(
			gen,
			this.searchQuery.trim(),
			"shader",
			MC_KEYS[this.mcIdx],
			SORT_KEYS[this.sortIdx],
			offset,
			PAGE_SIZE,
			res -> {
				this.browseLoading = false;
				this.browseLoadingMore = false;
				if (!loadMore) {
					this.browseHits.clear();
				}
				this.browseHits.addAll(res.hits);
				this.browseTotalHits = res.totalHits;
				this.browseHasMore = res.hasMore();

				if (this.browseHits.isEmpty()) {
					this.browseStatus = "No shaders matched (" + MC_LABELS[this.mcIdx] + ")";
					this.browseStatusColor = COLOR_AMBER;
				} else {
					this.browseStatus = "Showing " + this.browseHits.size() + " of "
						+ ModrinthClient.formatCount(this.browseTotalHits) + " shaders";
					this.browseStatusColor = COLOR_MUTED;
				}
				if (this.modrinthList != null) {
					this.modrinthList.rebuildFromState();
				}
				this.updateTabStyles();
				this.updateModrinthButtons();
			},
			err -> {
				this.browseLoading = false;
				this.browseLoadingMore = false;
				this.browseHadNoRelayError = err.contains("No Relay");
				this.browseStatus = err;
				this.browseStatusColor = this.browseHadNoRelayError ? COLOR_AMBER : COLOR_ERROR;
				if (this.modrinthList != null) {
					this.modrinthList.rebuildFromState();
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

	private void onModrinthPrimaryAction() {
		if (this.mrInstalling) {
			return;
		}
		ModrinthClient.ProjectHit hit = this.selectedHit();
		if (hit == null) {
			return;
		}
		String installedFile = ModrinthClient.findInstalledShaderFile(hit);
		String current = ShaderPacks.selected();
		if (installedFile != null && !installedFile.equals(current)) {
			ShaderPacks.select(installedFile);
			String title = hit.title.isEmpty() ? hit.slug : hit.title;
			this.browseStatus = "Selected " + title + " - click Done to apply";
			this.browseStatusColor = COLOR_SUCCESS;
			this.updateModrinthButtons();
			return;
		}
		this.quickInstallSelected(hit);
	}

	private void quickInstallSelected(final ModrinthClient.ProjectHit hit) {
		this.mrInstalling = true;
		this.mrProgressLoaded = 0;
		this.mrProgressTotal = 0;
		String title = hit.title.isEmpty() ? hit.slug : hit.title;
		this.browseStatus = "Fetching latest version of " + title + "...";
		this.browseStatusColor = COLOR_SKY;
		this.updateModrinthButtons();

		ModrinthClient.quickInstall(
			hit,
			(label, step, totalSteps, loaded, total) -> {
				this.mrProgressLoaded = loaded;
				this.mrProgressTotal = total;
				if (step == 0) {
					this.browseStatus = label;
				} else if (total > 0) {
					int pct = (int) Math.min(100L, (loaded * 100L) / total);
					this.browseStatus = "Downloading " + label + " (" + pct + "% - " + formatBytes(loaded) + ")";
				} else {
					this.browseStatus = "Downloading " + label + " (" + formatBytes(loaded) + ")";
				}
			},
			(ok, msg) -> {
				this.mrInstalling = false;
				this.mrProgressLoaded = 0;
				this.mrProgressTotal = 0;
				if (ok) {
					String storedFile = ModrinthClient.findInstalledShaderFile(hit);
					if (storedFile != null) {
						ShaderPacks.select(storedFile);
						this.browseStatus = "Installed & selected " + title + " - click Done to apply";
					} else {
						this.browseStatus = "Installed " + title;
					}
					this.browseStatusColor = COLOR_SUCCESS;
				} else {
					this.browseStatus = msg;
					this.browseStatusColor = COLOR_ERROR;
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
				String installedFile = ModrinthClient.findInstalledShaderFile(hit);
				if (installedFile != null) {
					boolean active = installedFile.equals(ShaderPacks.selected());
					this.mrInstallButton.setMessage(Component.literal(active ? "Reinstall" : "Apply"));
				} else {
					this.mrInstallButton.setMessage(Component.literal("Install"));
				}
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

	// ---- Helpers ----

	private static String stripZip(final String file) {
		return file.endsWith(".zip") ? file.substring(0, file.length() - 4) : file;
	}

	private String fitText(final String text, final int maxWidth) {
		if (text == null || text.isEmpty() || maxWidth <= 0) {
			return "";
		}
		if (this.font.width(text) <= maxWidth) {
			return text;
		}
		String ellipsis = "...";
		int ew = this.font.width(ellipsis);
		if (maxWidth <= ew) {
			return "";
		}
		return this.font.plainSubstrByWidth(text, maxWidth - ew) + ellipsis;
	}

	private static String formatBytes(final int bytes) {
		if (bytes >= 1024 * 1024) {
			int tenths = (bytes * 10) / (1024 * 1024);
			return (tenths / 10) + "." + (tenths % 10) + " MB";
		}
		return Math.max(1, bytes / 1024) + " KB";
	}

	@JSBody(script = "return !!(typeof navigator !== 'undefined' && navigator.gpu && navigator.gpu.requestAdapter);")
	private static native boolean hasWebGpuJs();

	@JSBody(script = "setTimeout(function() { window.location.reload(); }, 150);")
	private static native void reloadPageSoon();

	// ---- Installed Shader Packs List ----

	private final class PackList extends ObjectSelectionList<PackList.Entry> {
		PackList(final Minecraft minecraft, final int width, final int height, final int y) {
			super(minecraft, width, height, y, 18);
			this.reload();
		}

		void reload() {
			this.clearEntries();
			String current = ShaderPacks.selected();
			Entry off = new Entry(null, false);
			this.addEntry(off);
			Entry pick = off;
			List<String> packs = ShaderPacks.list();
			for (String name : packs) {
				Entry e = new Entry(name, false);
				this.addEntry(e);
				if (name.equals(current)) {
					pick = e;
				}
			}
			if (packs.isEmpty()) {
				this.addEntry(new Entry(null, true));
			}
			this.setSelected(pick);
		}

		@Override
		public void setSelected(final @Nullable Entry selected) {
			if (selected != null && selected.isHint) {
				return;
			}
			super.setSelected(selected);
			ShaderPackScreen.this.updateSelectionState();
		}

		@Override
		public int getRowWidth() {
			return Math.min(Math.max(180, ShaderPackScreen.this.width - 28), 360);
		}

		final class Entry extends ObjectSelectionList.Entry<Entry> {
			final @Nullable String file;
			final boolean isHint;
			private final Component label;

			Entry(final @Nullable String file, final boolean isHint) {
				this.file = file;
				this.isHint = isHint;
				if (isHint) {
					this.label = Component.literal(EMPTY_HINT);
				} else {
					this.label = file == null ? OFF : Component.literal(stripZip(file));
				}
			}

			@Override
			public void extractContent(final GuiGraphicsExtractor graphics, final int mouseX, final int mouseY, final boolean hovered, final float a) {
				if (this.isHint) {
					String hint = ShaderPackScreen.this.fitText(EMPTY_HINT, Math.max(40, this.getContentWidth() - 8));
					graphics.centeredText(ShaderPackScreen.this.font, hint, PackList.this.width / 2, this.getContentYMiddle() - 4, COLOR_MUTED);
					return;
				}
				boolean active = this.file == null ? ShaderPacks.selected() == null : this.file.equals(ShaderPacks.selected());
				graphics.centeredText(ShaderPackScreen.this.font, this.label, PackList.this.width / 2, this.getContentYMiddle() - 4,
					active ? COLOR_ACTIVE : COLOR_WHITE);
			}

			@Override
			public boolean mouseClicked(final MouseButtonEvent event, final boolean doubleClick) {
				if (this.isHint) {
					ShaderPackScreen.this.switchTab(TAB_MODRINTH);
					return true;
				}
				PackList.this.setSelected(this);
				if (doubleClick) {
					ShaderPackScreen.this.onDone();
				}
				return super.mouseClicked(event, doubleClick);
			}

			@Override
			public Component getNarration() {
				return Component.translatable("narrator.select", this.label);
			}
		}
	}

	// ---- Modrinth Shader Browser List ----

	private final class ModrinthList extends ObjectSelectionList<ModrinthList.Entry> {
		ModrinthList(final Minecraft minecraft, final int width, final int height, final int y) {
			super(minecraft, width, height, y, 42);
		}

		void rebuildFromState() {
			ModrinthClient.ProjectHit keep = ShaderPackScreen.this.selectedHit();
			String keepId = keep != null ? keep.id : null;
			this.clearEntries();
			if (ShaderPackScreen.this.browseLoading && ShaderPackScreen.this.browseHits.isEmpty()) {
				this.addEntry(new Entry(null, "Searching Modrinth shaders...", COLOR_MUTED, false));
				this.setSelected(null);
				return;
			}
			if (ShaderPackScreen.this.browseHits.isEmpty()) {
				String msg = ShaderPackScreen.this.browseStatus.isEmpty() ? "No shaders found" : ShaderPackScreen.this.browseStatus;
				this.addEntry(new Entry(null, msg, ShaderPackScreen.this.browseStatusColor, false));
				this.setSelected(null);
				return;
			}
			Entry reselect = null;
			for (ModrinthClient.ProjectHit hit : ShaderPackScreen.this.browseHits) {
				Entry e = new Entry(hit, null, COLOR_WHITE, false);
				this.addEntry(e);
				if (keepId != null && keepId.equals(hit.id)) {
					reselect = e;
				}
			}
			if (ShaderPackScreen.this.browseHasMore) {
				String moreText = ShaderPackScreen.this.browseLoadingMore
					? "Loading more shaders..."
					: ("Load more shaders... (" + ShaderPackScreen.this.browseHits.size() + " / "
						+ ModrinthClient.formatCount(ShaderPackScreen.this.browseTotalHits) + ")");
				this.addEntry(new Entry(null, moreText, COLOR_SKY, true));
			}
			this.setSelected(reselect != null ? reselect : this.children().get(0));
		}

		@Override
		public void setSelected(final @Nullable Entry selected) {
			if (selected != null && selected.hit == null) {
				super.setSelected(null);
			} else {
				super.setSelected(selected);
			}
			ShaderPackScreen.this.updateModrinthButtons();
		}

		@Override
		public int getRowWidth() {
			return Math.min(Math.max(180, ShaderPackScreen.this.width - 28), 444);
		}

		final class Entry extends ObjectSelectionList.Entry<Entry> {
			final ModrinthClient.@Nullable ProjectHit hit;
			final @Nullable String message;
			final int messageColor;
			final boolean isLoadMore;

			Entry(final ModrinthClient.@Nullable ProjectHit hit, final @Nullable String message, final int messageColor, final boolean isLoadMore) {
				this.hit = hit;
				this.message = message;
				this.messageColor = messageColor;
				this.isLoadMore = isLoadMore;
			}

			@Override
			public void extractContent(final GuiGraphicsExtractor graphics, final int mouseX, final int mouseY, final boolean hovered, final float a) {
				int x = this.getContentX();
				int y = this.getContentY();
				int w = this.getContentWidth();
				int h = this.getContentHeight();
				int clampedRight = Math.min(x + w - 4, ShaderPackScreen.this.width - 14);
				int clampedW = Math.max(0, clampedRight - x);

				if (this.hit == null) {
					if (this.isLoadMore) {
						graphics.fill(x + 2, y + 4, Math.max(x + 2, clampedRight), y + h - 4, hovered ? 0x3AFFFFFF : 0x33000000);
						graphics.outline(x + 2, y + 4, Math.max(0, clampedRight - (x + 2)), h - 8, hovered ? 0xFFAAAAAA : 0xFF4A4A4A);
					}
					graphics.centeredText(
						ShaderPackScreen.this.font,
						ShaderPackScreen.this.fitText(this.message == null ? "" : this.message, Math.max(0, clampedW - 8)),
						x + clampedW / 2,
						this.getContentYMiddle() - 4,
						this.messageColor);
					return;
				}

				boolean isSelected = ModrinthList.this.getSelected() == this;
				graphics.fill(x, y, Math.min(x + w, ShaderPackScreen.this.width - 10), y + h, hovered ? 0x26FFFFFF : (isSelected ? 0x32000000 : 0x20000000));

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
					graphics.centeredText(ShaderPackScreen.this.font, this.hit.monogram(), thumbX + 16, thumbY + 12, COLOR_WHITE);
				}

				int tx = thumbX + 38;
				int rightEdge = clampedRight;
				int textW = Math.max(0, rightEdge - tx);
				if (textW <= 0) {
					return;
				}

				int rx = rightEdge;
				String installedFile = ModrinthClient.findInstalledShaderFile(this.hit);
				if (installedFile != null) {
					boolean active = installedFile.equals(ShaderPacks.selected());
					String badge = ShaderPackScreen.this.fitText(active ? "[Active]" : "[Installed]", Math.max(0, rx - tx));
					int bw = ShaderPackScreen.this.font.width(badge);
					if (bw > 0 && rx - bw >= tx) {
						rx -= bw;
						graphics.text(ShaderPackScreen.this.font, badge, rx, y + 3, active ? COLOR_ACTIVE : COLOR_SUCCESS);
						rx -= 5;
					}
				}

				String dlStr = this.hit.formattedDownloads() + " DL";
				int dlw = ShaderPackScreen.this.font.width(dlStr);
				if (rx - dlw > tx + 56) {
					rx -= dlw;
					graphics.text(ShaderPackScreen.this.font, dlStr, rx, y + 3, COLOR_LIGHT);
					rx -= 6;
				}

				int maxTitleW = Math.max(0, rx - tx);
				if (maxTitleW > 0) {
					String titleStr = this.hit.title.isEmpty() ? this.hit.slug : this.hit.title;
					int tw = ShaderPackScreen.this.font.width(titleStr);
					if (tw <= maxTitleW) {
						graphics.text(ShaderPackScreen.this.font, titleStr, tx, y + 3, COLOR_WHITE);
						if (!this.hit.author.isEmpty() && maxTitleW - tw > 26) {
							String by = " by " + this.hit.author;
							graphics.text(ShaderPackScreen.this.font, ShaderPackScreen.this.fitText(by, maxTitleW - tw), tx + tw, y + 3, COLOR_MUTED);
						}
					} else {
						graphics.text(ShaderPackScreen.this.font, ShaderPackScreen.this.fitText(titleStr, maxTitleW), tx, y + 3, COLOR_WHITE);
					}
				}

				String desc = this.hit.description.replace('\r', ' ').replace('\n', ' ').trim();
				graphics.text(ShaderPackScreen.this.font, ShaderPackScreen.this.fitText(desc, textW), tx, y + 15, COLOR_LIGHT);

				String meta = this.hit.metaSummary();
				if (!meta.isEmpty()) {
					graphics.text(ShaderPackScreen.this.font, ShaderPackScreen.this.fitText(meta, textW), tx, y + 27, COLOR_DIM);
				}
			}

			@Override
			public boolean mouseClicked(final MouseButtonEvent event, final boolean doubleClick) {
				if (this.isLoadMore) {
					ShaderPackScreen.this.startModrinthSearch(true);
					return true;
				}
				if (this.hit == null) {
					return false;
				}
				ModrinthList.this.setSelected(this);
				if (doubleClick && !ShaderPackScreen.this.mrInstalling) {
					ShaderPackScreen.this.openSelectedDetails();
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
}
