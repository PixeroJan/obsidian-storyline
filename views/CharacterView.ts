/* eslint-disable @typescript-eslint/no-floating-promises, @typescript-eslint/no-unnecessary-type-assertion, @typescript-eslint/no-unused-vars -- Obsidian's API surface and several untyped third-party libraries force dynamic dispatch; floating promises are intentional in DOM/event handlers; matching enable at end of file */
import * as obsidian from 'obsidian';
import { SceneManager } from '../services/SceneManager';
import { CharacterManager } from '../services/CharacterManager';
import { EntityRelationshipService } from '../services/EntityRelationshipService';
import { renderViewSwitcher } from '../components/ViewSwitcher';
import { RelationshipMap } from '../components/RelationshipMap';
import { StoryGraph } from '../components/StoryGraph';
import { renderEntityReferencesPanel } from '../components/EntityReferencesPanel';
import { InlineSuggest } from '../components/InlineSuggest';
import { pickImage as pickImageModal, resolveImagePath } from '../components/ImagePicker';
import { isMobile, DESKTOP_ONLY_CHARACTER_MODES, applyMobileClass } from '../components/MobileAdapter';
import { RenameConfirmModal } from '../components/RenameConfirmModal';
import { AddFieldModal } from '../components/AddFieldModal';
import {
    isCustomSectionKey,
    renderCustomSectionsAtSlot,
    renderAddCustomSectionButton,
    type CustomSectionsHost,
    type CustomSection,
} from '../components/CustomSectionsRenderer';
import type { UniversalFieldTemplate } from '../services/FieldTemplateService';
import { formatActChapterPrefix } from '../utils/actChapter';
import { coerceString } from '../utils/narrow';
import { getVaultMarkdownFiles } from '../utils/vault';

import type SceneCardsPlugin from '../main';

import { attachTooltip } from '../components/Tooltip';
import { renderCodexCategoryTabs } from '../components/CodexCategoryTabs';
import { attachCodexVisualGroupReorder, getCodexVisualGroups, openCodexVisualGroupManager } from '../components/CodexVisualGroupManager';
import type { CodexVisualGroup } from '../settings';
import { isSectionCollapsed, rememberSectionState } from '../settings';
import { ItemView, Modal, Notice, Setting, TFile, WorkspaceLeaf } from 'obsidian';
import { CHARACTER_CATEGORIES, CHARACTER_ROLES, Character, CharacterFieldDef, CharacterRelation, CharacterRelationCategory, RELATION_CATEGORIES, RELATION_TYPES_BY_CATEGORY, RelationHistoryEntry, RoleEntry, TagType, computeReciprocalUpdates, extractCharacterLocationTags, extractCharacterProps, getPrimaryRole, getRoleDisplay, getRoleList, normalizeCharacterRelations, normalizeRelationHistory } from '../models/Character';
import { CHARACTER_VIEW_TYPE } from '../constants';
import { Scene, isWrittenLikeStatus, resolveStatusCfg } from '../models/Scene';
import { mergeEntityRelations } from '../models/EntityRelation';
import { runAsyncCallback } from '../utils/asyncCallback';
import { applyStaticStyleClasses } from '../utils/staticStyles';

/**
 * Character View - rich character cards with full profile editing.
 *
 * Overview mode: grid of compact character cards (name, role, scene count).
 * Detail mode: full character profile with collapsible sections and editable fields.
 */
export class CharacterView extends ItemView {
    private plugin: SceneCardsPlugin;
    private sceneManager: SceneManager;
    private characterManager: CharacterManager;
    private relationshipService: EntityRelationshipService;
    private selectedCharacter: string | null = null;   // file path of selected character
    private rootContainer: HTMLElement | null = null;
    private collapsedSections: Set<string> = new Set();
    private sectionStateOverrides = new Map<string, boolean>();
    private autoSaveTimer: number | null = null;
    /** The draft waiting to be saved (if any) */
    private pendingSaveDraft: Character | null = null;
    /** Snapshot of the character before any edits — used for undo recording */
    private undoSnapshot: Character | null = null;
    /** Timestamp of last self-initiated save; used to suppress external refresh that would steal focus */
    private _lastSaveTime = 0;
    private static readonly SAVE_REFRESH_GRACE_MS = 2000;
    /** Current sub-mode: 'grid' (default), 'map' (relationship map), or 'story-graph' */
    private viewMode: 'grid' | 'map' | 'story-graph' = 'grid';
    /** Active RelationshipMap instance (cleaned up on re-render) */
    private relationshipMap: RelationshipMap | null = null;
    /** Active StoryGraph instance (cleaned up on re-render) */
    private storyGraph: StoryGraph | null = null;
    /** Original name when the detail view was opened — used for cascade rename detection */
    private originalCharacterName: string | null = null;
    /** Last-saved relations snapshot — used to diff for reciprocal sync */
    private _lastSavedRelations: CharacterRelation[] = [];
    /** Flag to prevent reciprocal sync from re-triggering itself */
    private _skipReciprocalSync = false;
    /** Current search/filter text for overview grid */
    private searchText: string = '';
    /** Current sort mode for the overview grid */
    private sortBy: 'name' | 'modified' | 'created' | 'role' | 'manual' = 'name';
    private groupingMode: 'none' | 'named' = 'none';
    private activeVisualGroupId = '';
    /**
     * When true and the active project belongs to a series, the overview
     * grid hides characters whose `books[]` field excludes the current
     * book (i.e. is non-empty and does not contain the current title).
     */
    private bookFilterActive: boolean = false;

    /** Issue #102 — dropdowns portaled to <body> so position:fixed escapes
     *  ancestors with transform/contain. Cleaned up on each re-render. */
    private _portaledDropdowns: HTMLElement[] = [];
    private clearPortaledDropdowns(): void {
        for (const el of this._portaledDropdowns) { try { el.remove(); } catch { /* noop */ } }
        this._portaledDropdowns = [];
    }

    private isSectionCollapsed(key: string): boolean {
        const override = this.sectionStateOverrides.get(key);
        if (override !== undefined) return override;
        return isSectionCollapsed(this.plugin.settings, key, this.collapsedSections.has(key));
    }

    private toggleSection(key: string): boolean {
        const collapsed = !this.isSectionCollapsed(key);
        this.sectionStateOverrides.set(key, collapsed);
        if (collapsed) this.collapsedSections.add(key);
        else this.collapsedSections.delete(key);
        rememberSectionState(this.plugin.settings, key, collapsed);
        if (this.plugin.settings.sectionDefaultState === 'remember') void this.plugin.saveSettings();
        return collapsed;
    }

    constructor(leaf: WorkspaceLeaf, plugin: SceneCardsPlugin, sceneManager: SceneManager) {
        super(leaf);
        this.plugin = plugin;
        this.sceneManager = sceneManager;
        this.sortBy = plugin.settings.characterSortBy ?? 'name';
        // Use the plugin's shared CharacterManager so entries scanned from
        // Additional Source Folders (which are added to the plugin-level
        // manager) are visible here too. Previously each view created its
        // own instance and re-loaded only from the project Characters
        // folder on every refresh, wiping out externally-scanned entries.
        this.characterManager = plugin.characterManager;
        this.relationshipService = new EntityRelationshipService(this.characterManager, plugin.codexManager);
    }

    getViewType(): string {
        return CHARACTER_VIEW_TYPE;
    }

    getDisplayText(): string {
        const title = this.plugin?.sceneManager?.activeProject?.title;
        return title ? `StoryLine - ${title}` : 'StoryLine';
    }

    getIcon(): string {
        return 'users';
    }

    async onOpen(): Promise<void> {
        this.plugin.storyLeaf = this.leaf;
        const container = this.containerEl.children[1] as HTMLElement;
        container.empty();
        container.addClass('story-line-character-container');
        applyMobileClass(container);
        this.rootContainer = container;

        await this.sceneManager.initialize();
        // Load project characters, then re-apply external source folders so
        // entries stored outside the project Codex are included.
        await this.plugin.reloadEntities();
        const groups = this.getCharacterVisualGroups();
        if (groups.length > 0) {
            this.groupingMode = 'named';
            this.activeVisualGroupId = groups[0].id;
        }
        this.renderView(container);
    }

    async onClose(): Promise<void> {
        // Flush any pending auto-save so edits are not lost
        await this.flushPendingSave();
        // Remove any floating lightbox windows from activeDocument.body
        activeDocument.querySelectorAll('.gallery-lightbox-window').forEach(el => el.remove());
        this.clearPortaledDropdowns(); // issue #102 — clean up portaled popups
    }

    // ── Main render ────────────────────────────────────

    private renderView(container: HTMLElement): void {
        this.clearPortaledDropdowns(); // issue #102 — don't leak portaled popups across re-renders
        container.empty();

        // Toolbar
        const toolbar = container.createDiv('story-line-toolbar');
        const titleRow = toolbar.createDiv('story-line-title-row');
        titleRow.createEl('h3', { cls: 'story-line-view-title', text: 'StoryLine' });

        renderViewSwitcher(toolbar, CHARACTER_VIEW_TYPE, this.plugin, this.leaf);

        const controls = toolbar.createDiv('story-line-toolbar-controls');

        // ── Codex category tabs ─────────────────────
        renderCodexCategoryTabs(container, {
            activeId: 'characters-pseudo',
            leaf: this.leaf,
            plugin: this.plugin,
        });

        // View mode toggle (Grid / Map) — only shown in overview
        if (!this.selectedCharacter) {
            const modeToggle = controls.createDiv('character-mode-toggle');
            const gridBtn = modeToggle.createEl('button', {
                cls: `character-mode-btn ${this.viewMode === 'grid' ? 'active' : ''}`,
            });
            const gridIcon = gridBtn.createSpan();
            obsidian.setIcon(gridIcon, 'layout-grid');
            gridBtn.createSpan({ text: ' Grid' });
            gridBtn.addEventListener('click', () => {
                if (this.viewMode !== 'grid') {
                    this.viewMode = 'grid';
                    if (this.rootContainer) this.renderView(this.rootContainer);
                }
            });

            // Map and StoryGraph modes — desktop only
            if (!isMobile) {
            const mapBtn = modeToggle.createEl('button', {
                cls: `character-mode-btn ${this.viewMode === 'map' ? 'active' : ''}`,
            });
            const mapIcon = mapBtn.createSpan();
            obsidian.setIcon(mapIcon, 'waypoints');
            mapBtn.createSpan({ text: ' Map' });
            mapBtn.addEventListener('click', () => {
                if (this.viewMode !== 'map') {
                    this.viewMode = 'map';
                    if (this.rootContainer) this.renderView(this.rootContainer);
                }
            });

            const graphBtn = modeToggle.createEl('button', {
                cls: `character-mode-btn ${this.viewMode === 'story-graph' ? 'active' : ''}`,
            });
            const graphIcon = graphBtn.createSpan();
            obsidian.setIcon(graphIcon, 'share-2');
            graphBtn.createSpan({ text: ' Story graph' });
            graphBtn.addEventListener('click', () => {
                if (this.viewMode !== 'story-graph') {
                    this.viewMode = 'story-graph';
                    if (this.rootContainer) this.renderView(this.rootContainer);
                }
            });
            } // end if (!isMobile)
        }

        // Force grid mode on mobile if user was in a desktop-only mode
        if (isMobile && DESKTOP_ONLY_CHARACTER_MODES.has(this.viewMode)) {
            this.viewMode = 'grid';
        }

        // New character button
        const addBtn = controls.createEl('button', { cls: 'clickable-icon' });
        obsidian.setIcon(addBtn, 'user-round-plus');
        attachTooltip(addBtn, 'New Character');
        addBtn.addEventListener('click', () => this.promptNewCharacter());

        if (!this.selectedCharacter && this.viewMode === 'grid') {
            const groupBtn = controls.createEl('button', { cls: 'clickable-icon' });
            obsidian.setIcon(groupBtn, 'folder-tree');
            attachTooltip(groupBtn, 'Manage visual groups');
            groupBtn.addEventListener('click', () => this.openCharacterVisualGroupManager());
        }

        const content = container.createDiv('story-line-character-content');

        // Clean up previous map / graph if any
        if (this.relationshipMap) {
            this.relationshipMap.destroy();
            this.relationshipMap = null;
        }
        if (this.storyGraph) {
            this.storyGraph.destroy();
            this.storyGraph = null;
        }

        if (this.selectedCharacter) {
            this.renderCharacterDetail(content);
        } else if (this.viewMode === 'map') {
            this.renderRelationshipMap(content);
        } else if (this.viewMode === 'story-graph') {
            this.renderStoryGraph(content);
        } else {
            this.renderCharacterOverview(content);
        }
    }

    // ── Overview Grid ──────────────────────────────────

    private renderCharacterOverview(container: HTMLElement): void {
        container.empty();
        container.createEl('h3', { text: 'Characters' });

        // Search + Sort
        const searchRow = container.createDiv('codex-search-row');
        const searchInput = searchRow.createEl('input', {
            cls: 'codex-search-input',
            attr: { type: 'text', placeholder: 'Search characters…' },
        });
        searchInput.value = this.searchText;
        // Track whether the search field (or any element inside this view)
        // had focus before the re-render. Only re-focus the search input in
        // that case — otherwise external refreshes steal focus from the
        // manuscript editor in split view (issue #221).
        const hadFocus = activeDocument.activeElement?.closest('.story-line-character-container') != null;
        searchInput.addEventListener('input', () => {
            this.searchText = searchInput.value;
            this.renderCharacterOverview(container);
        });
        if (hadFocus) {
            // Re-focus the search field and restore cursor position
            window.setTimeout(() => {
                searchInput.focus();
                searchInput.selectionStart = searchInput.selectionEnd = searchInput.value.length;
            }, 0);
        }

        searchRow.createSpan({ cls: 'codex-sort-label', text: 'Sort by' });
        const sortSelect = searchRow.createEl('select', { cls: 'codex-sort-select' });
        for (const opt of [
            { value: 'name', label: 'Name' },
            { value: 'modified', label: 'Last edited' },
            { value: 'created', label: 'Date created' },
            { value: 'role', label: 'Role' },
            { value: 'manual', label: 'Manual' },
        ]) {
            const el = sortSelect.createEl('option', { text: opt.label, value: opt.value });
            if (this.sortBy === opt.value) el.selected = true;
        }
        sortSelect.addEventListener('change', () => {
            this.sortBy = sortSelect.value as 'name' | 'role' | 'created' | 'modified' | 'manual';
            this.plugin.settings.characterSortBy = this.sortBy;
            void this.plugin.saveSettings();
            this.renderCharacterOverview(container);
        });

        const visualGroups = this.getCharacterVisualGroups();
        if (visualGroups.length > 0) {
            searchRow.createSpan({ cls: 'codex-sort-label', text: 'Group by' });
            const groupSelect = searchRow.createEl('select', { cls: 'codex-sort-select' });
            groupSelect.createEl('option', { text: 'None', value: 'none' });
            for (const group of visualGroups) {
                const option = groupSelect.createEl('option', { text: group.name, value: group.id });
                if (this.groupingMode === 'named' && this.activeVisualGroupId === group.id) option.selected = true;
            }
            if (this.groupingMode === 'none') groupSelect.value = 'none';
            groupSelect.addEventListener('change', () => {
                this.groupingMode = groupSelect.value === 'none' ? 'none' : 'named';
                this.activeVisualGroupId = groupSelect.value === 'none' ? '' : groupSelect.value;
                this.renderCharacterOverview(container);
            });
        }

        // Series book filter — only meaningful when the active project belongs
        // to a series and characters are shared at series level.
        const currentBook = this.plugin.sceneManager.getCurrentBookTitle();
        const currentBookId = this.plugin.sceneManager.getCurrentBookId();
        const inSeries = !!this.plugin.sceneManager.getSeriesFolder();
        if (inSeries && currentBook) {
            const filterToggle = searchRow.createEl('button', {
                cls: `codex-book-filter${this.bookFilterActive ? ' active' : ''}`,
                text: this.bookFilterActive ? `Showing: ${currentBook}` : 'All books',
            });
            attachTooltip(filterToggle, this.bookFilterActive
                ? `Click to show all series characters`
                : `Click to hide characters not in “${currentBook}”`);
            filterToggle.addEventListener('click', () => {
                this.bookFilterActive = !this.bookFilterActive;
                this.renderCharacterOverview(container);
            });
        }

        const q = this.searchText.toLowerCase();

        let fileCharacters = this.characterManager.getAllCharacters();
        const sceneCharNames = this.sceneManager.queryService.getAllCharacters();
        const scenes = this.sceneManager.getAllScenes().filter(scene => !scene.inactive);

        // Build alias map: lowered alias → canonical name
        const aliasMap = this.characterManager.buildAliasMap(this.plugin.settings.characterAliases);

        // Kick off async plotgrid scan in the background — will augment cards
        // once resolved. We render the grid immediately and patch in plotgrid
        // data after.
        let plotgridCharacters: Map<string, Set<string>> | null = null;
        if (typeof this.plugin.scanPlotGridCells === 'function') {
            this.plugin.scanPlotGridCells().then(result => {
                plotgridCharacters = result.characters;
                // Re-render plotgrid badges into already-rendered cards
                this.patchPlotGridBadges(container, plotgridCharacters, aliasMap);
            }).catch(() => { /* non-fatal */ });
        }

        // Apply search filter to file-backed characters
        if (q) {
            fileCharacters = fileCharacters.filter(c => c.name.toLowerCase().includes(q));
        }

        // Apply book-membership filter (series mode only).
        // A character is shown when its `books` field is missing/empty
        // (“appears in every book”) or contains the current book title.
        if (this.bookFilterActive && currentBook) {
            const lower = currentBook.toLowerCase();
            fileCharacters = fileCharacters.filter(c => {
                if (currentBookId && c.booksById && c.booksById.length > 0) {
                    return c.booksById.includes(currentBookId);
                }
                if (!c.books || c.books.length === 0) return true;
                return c.books.some(b => b.toLowerCase() === lower);
            });
        }

        // Apply sort
        if (this.sortBy === 'role') {
            const roleOrder: Record<string, number> = { protagonist: 0, deuteragonist: 1, antagonist: 2, supporting: 3, minor: 4 };
            fileCharacters.sort((a, b) => {
                const ra = roleOrder[getPrimaryRole(a).toLowerCase()] ?? 99;
                const rb = roleOrder[getPrimaryRole(b).toLowerCase()] ?? 99;
                return ra !== rb ? ra - rb : a.name.localeCompare(b.name);
            });
        } else if (this.sortBy === 'modified') {
            fileCharacters.sort((a, b) => (b.modified ?? '').localeCompare(a.modified ?? ''));
        } else if (this.sortBy === 'created') {
            fileCharacters.sort((a, b) => (b.created ?? '').localeCompare(a.created ?? ''));
        } else if (this.sortBy === 'manual') {
            fileCharacters.sort((a, b) => {
                const ao = a.sortOrder ?? Number.MAX_SAFE_INTEGER;
                const bo = b.sortOrder ?? Number.MAX_SAFE_INTEGER;
                return ao !== bo ? ao - bo : a.name.toLowerCase().localeCompare(b.name.toLowerCase());
            });
        } else {
            fileCharacters.sort((a, b) => a.name.toLowerCase().localeCompare(b.name.toLowerCase()));
        }

        if (this.groupingMode === 'named') {
            const groupRank = new Map(visualGroups.map((group, index) => [group.id, index]));
            fileCharacters.sort((a, b) => {
                const rankA = this.getCharacterVisualGroup(a, visualGroups);
                const rankB = this.getCharacterVisualGroup(b, visualGroups);
                return (rankA ? groupRank.get(rankA.id) ?? visualGroups.length : visualGroups.length)
                    - (rankB ? groupRank.get(rankB.id) ?? visualGroups.length : visualGroups.length)
                    || a.name.toLowerCase().localeCompare(b.name.toLowerCase());
            });
        }

        // Characters with files
        if (fileCharacters.length > 0 || sceneCharNames.length > 0
            || (this.groupingMode === 'named' && visualGroups.length > 0)) {
            const grid = container.createDiv('character-overview-grid');

            // Render characters that have dedicated files
            const visibleOrder = fileCharacters.map(character => character.filePath);
            if (this.groupingMode === 'named') {
                for (const group of visualGroups) {
                    const groupCharacters = fileCharacters
                        .filter(char => group.entryPaths.includes(char.filePath))
                        .sort((a, b) => group.entryPaths.indexOf(a.filePath) - group.entryPaths.indexOf(b.filePath));
                    const section = container.createDiv('codex-visual-group');
                    const heading = section.createDiv({ cls: 'codex-entry-group-heading', text: group.name });
                    attachCodexVisualGroupReorder(
                        section,
                        heading,
                        group,
                        visualGroups,
                        () => this.plugin.saveSettings(),
                        () => { if (this.rootContainer) this.renderView(this.rootContainer); },
                    );
                    this.attachCharacterGroupDropTarget(section, group, visualGroups);
                    const sectionGrid = section.createDiv('character-overview-grid codex-visual-group-items');
                    for (const char of groupCharacters) this.renderOverviewCard(sectionGrid, char, scenes, aliasMap, visibleOrder, visualGroups);
                }
                const ungrouped = fileCharacters.filter(char => !visualGroups.some(group => group.entryPaths.includes(char.filePath)));
                if (ungrouped.length > 0) {
                    const section = container.createDiv('codex-visual-group');
                    section.createDiv({ cls: 'codex-entry-group-heading', text: 'Ungrouped' });
                    this.attachCharacterGroupDropTarget(section, undefined, visualGroups);
                    const sectionGrid = section.createDiv('character-overview-grid codex-visual-group-items');
                    for (const char of ungrouped) this.renderOverviewCard(sectionGrid, char, scenes, aliasMap, visibleOrder, visualGroups);
                }
            } else {
                for (const char of fileCharacters) this.renderOverviewCard(grid, char, scenes, aliasMap, visibleOrder);
            }

            // Find characters from scenes that don't have files yet
            // A scene character is "linked" if any alias resolves to a known profile name
            const fileNames = new Set(fileCharacters.map(c => c.name.toLowerCase()));
            const ignoredSet = new Set(this.plugin.settings.ignoredCharacters.map((n: string) => n.toLowerCase()));
            const manualAliases = this.plugin.settings.characterAliases;
            const unlinked = sceneCharNames.filter(n => {
                const lower = n.toLowerCase();
                // Ignored?
                if (ignoredSet.has(lower)) return false;
                // Manual alias?
                if (manualAliases[lower]) return false;
                // Direct match
                if (fileNames.has(lower)) return false;
                // Auto-alias match (nickname or first name)
                const canonical = aliasMap.get(lower);
                if (canonical && fileNames.has(canonical.toLowerCase())) return false;
                return true;
            });

            let deduped = unlinked;
            if (q) {
                deduped = deduped.filter(n => n.toLowerCase().includes(q));
            }

            if (deduped.length > 0) {
                // Divider
                if (fileCharacters.length > 0) {
                    const divider = container.createDiv('character-unlinked-divider');
                    divider.createSpan({ text: 'Characters from scenes (no profile yet)' });
                }
                const ugrid = container.createDiv('character-overview-grid');
                for (const name of deduped) {
                    this.renderUnlinkedCard(ugrid, name, scenes, aliasMap);
                }
            }
        } else {
            const empty = container.createDiv('character-empty-state');
            const emptyIcon = empty.createDiv('character-empty-icon');
            obsidian.setIcon(emptyIcon, 'user-plus');
            empty.createEl('h4', { text: 'No characters yet' });
            empty.createEl('p', { text: 'Click "+ new character" to create your first character profile, or add characters to your scene frontmatter.' });
        }
    }

    /**
     * After plotgrid scan resolves, patch "Plotgrid" badges into already-rendered cards.
     */
    private patchPlotGridBadges(
        container: HTMLElement,
        pgChars: Map<string, Set<string>>,
        aliasMap: Map<string, string>,
    ): void {
        const cards = container.querySelectorAll('.character-overview-card');
        cards.forEach(cardEl => {
            const nameEl = cardEl.querySelector('h4');
            if (!nameEl) return;
            const charName = nameEl.textContent || '';

            // Gather all alias keys for this character
            const keys = new Set<string>();
            keys.add(charName.toLowerCase());
            for (const [alias, canonical] of aliasMap) {
                if (canonical.toLowerCase() === charName.toLowerCase()) keys.add(alias);
            }

            // Sum plotgrid rows mentioning this character
            let pgRows = new Set<string>();
            for (const key of keys) {
                const rows = pgChars.get(key);
                if (rows) rows.forEach(r => pgRows.add(r));
            }

            if (pgRows.size > 0) {
                // Find the stats div and append plotgrid stat
                const statsDiv = cardEl.querySelector('.character-card-stats');
                if (statsDiv && !statsDiv.querySelector('.character-plotgrid-badge')) {
                    statsDiv.createSpan({ cls: 'character-stat-sep', text: '\u00b7' });
                    const badge = statsDiv.createSpan({ cls: 'character-plotgrid-badge' });
                    badge.textContent = `${pgRows.size} plotgrid`;
                    badge.title = `Mentioned in plotgrid rows: ${[...pgRows].join(', ')}`;
                    applyStaticStyleClasses(badge, [{ property: "color", className: "sl-generated-style-color-var-text-accent" }]);
                }
            }
        });
    }

    private renderOverviewCard(
        grid: HTMLElement,
        char: Character,
        scenes: Scene[],
        aliasMap?: Map<string, string>,
        visibleOrder: string[] = [],
        visualGroups: CodexVisualGroup[] = [],
    ): void {
        const card = grid.createDiv('character-overview-card');
        let wasDragged = false;
        card.draggable = true;
        card.addEventListener('dragstart', (event) => {
            wasDragged = true;
            card.addClass('is-dragging');
            event.dataTransfer?.setData('application/x-storyline-character', char.filePath);
            if (event.dataTransfer) event.dataTransfer.effectAllowed = 'move';
        });
        card.addEventListener('dragend', () => card.removeClass('is-dragging'));
        card.addEventListener('dragover', (event) => event.preventDefault());
        card.addEventListener('drop', (event) => {
            event.preventDefault();
            const source = event.dataTransfer?.getData('application/x-storyline-character');
            if (!source || source === char.filePath) return;
            if (this.groupingMode === 'named' && visualGroups.length > 0) {
                void this.reorderVisualCharacterGroup(source, char.filePath, visualGroups);
            } else {
                void this.reorderCharacters(source, char.filePath, visibleOrder);
            }
        });

        // Role badges — supports string or string[] (issue #72 Tier 1)
        const roleList = getRoleList(char);
        if (roleList.length) {
            const wrap = card.createDiv('character-role-badges');
            for (const r of roleList) {
                const badge = wrap.createDiv('character-role-badge');
                badge.textContent = r;
                badge.addClass(this.roleClass(r));
            }
        }

        // Portrait / placeholder
        const portrait = card.createDiv('character-card-portrait');
        if (char.image) {
            const imgSrc = resolveImagePath(this.app, char.image, this.sceneManager.getSceneFolder());
            if (imgSrc) {
                const img = portrait.createEl('img', {
                    cls: 'character-portrait-img',
                    attr: { src: imgSrc, alt: char.name }
                });
                img.onerror = () => {
                    img.remove();
                    const ph = portrait.createDiv('character-portrait-placeholder');
                    obsidian.setIcon(ph, 'circle-user-round');
                };
            } else {
                const ph = portrait.createDiv('character-portrait-placeholder');
                obsidian.setIcon(ph, 'circle-user-round');
            }
        } else {
            const placeholder = portrait.createDiv('character-portrait-placeholder');
            obsidian.setIcon(placeholder, 'circle-user-round');
        }

        // Name
        card.createEl('h4', { text: char.name });

        // Short description snippet — per-character tagline field selector, with auto fallback
        const taglineKey = char.tagline; // a field key like 'personality', 'occupation', etc.
        const autoSnippet = char.personality || char.occupation || getRoleDisplay(char) || '';
        // Issue #233 discussion — support custom (universal) fields as the
        // tagline source. Universal-field tagline keys are stored with the
        // `uf:` prefix so they never collide with built-in field keys.
        let snippet = '';
        if (taglineKey) {
            if (taglineKey.startsWith('uf:')) {
                const ufId = taglineKey.slice(3);
                snippet = coerceString((char.universalFields as Record<string, unknown> | undefined)?.[ufId]);
            } else {
                snippet = coerceString((char as unknown as Record<string, unknown>)[taglineKey]);
            }
        }
        snippet = snippet || autoSnippet;
        if (snippet) {
            card.createEl('p', { cls: 'character-card-snippet', text: snippet });
        }

        // Build the set of all lowercased names that resolve to this character
        const charAliases = new Set<string>();
        charAliases.add(char.name.toLowerCase());
        if (aliasMap) {
            for (const [alias, canonical] of aliasMap) {
                if (canonical.toLowerCase() === char.name.toLowerCase()) {
                    charAliases.add(alias);
                }
            }
        }

        // Scene stats — match against all aliases (frontmatter + LinkScanner)
        let povCount = 0;
        let presentCount = 0;
        for (const s of scenes) {
            const { isPov, isPresent } = this.isCharInScene(s, charAliases);
            if (isPov) povCount++;
            else if (isPresent) presentCount++;
        }
        const total = povCount + presentCount;

        const stats = card.createDiv('character-card-stats');
        if (total > 0) {
            stats.createSpan({ text: `${povCount} POV` });
            stats.createSpan({ cls: 'character-stat-sep', text: '\u00b7' });
            stats.createSpan({ text: `${total} scenes` });
        } else {
            stats.createSpan({ cls: 'character-stat-none', text: 'No scenes yet' });
        }

        if (!this.plugin.settings.hideCharacterCompletionBar) {
            const filled = CHARACTER_CATEGORIES.reduce((acc, cat) =>
                acc + cat.fields.filter(f => {
                    const val = char[f.key];
                    return val !== undefined && val !== null && val !== '';
                }).length, 0);
            const totalFields = CHARACTER_CATEGORIES.reduce((acc, cat) => acc + cat.fields.length, 0);
            const pct = Math.round((filled / totalFields) * 100);
            const completeness = card.createDiv('character-card-completeness');
            const bar = completeness.createDiv('character-completeness-bar');
            const fill = bar.createDiv('character-completeness-fill');
            applyStaticStyleClasses(fill, [], { width: `${pct}%` });
            completeness.createSpan({ cls: 'character-completeness-label', text: `${pct}% complete` });
        }

        // Prop & location tags extracted from character fields
        const overrides = this.plugin.settings.tagTypeOverrides;
        const charProps = extractCharacterProps(char, overrides);
        const charLocTags = extractCharacterLocationTags(char, overrides);
        if (charLocTags.length > 0 || charProps.length > 0) {
            const propsRow = card.createDiv('character-card-props');
            charLocTags.forEach(p => {
                const span = propsRow.createSpan({ cls: 'character-prop-tag character-loc-tag', text: `#${p}` });
                if (overrides[p.toLowerCase()]) span.addClass('tag-overridden');
                this.addTagContextMenu(span, p);
            });
            charProps.slice(0, 5).forEach(p => {
                const span = propsRow.createSpan({ cls: 'character-prop-tag', text: `#${p}` });
                if (overrides[p.toLowerCase()]) span.addClass('tag-overridden');
                this.addTagContextMenu(span, p);
            });
            const totalTags = charLocTags.length + charProps.length;
            if (totalTags > 5 + charLocTags.length) {
                propsRow.createSpan({ cls: 'character-prop-more', text: `+${charProps.length - 5}` });
            }
        }

        card.addEventListener('click', () => {
            if (wasDragged) {
                wasDragged = false;
                return;
            }
            this.selectedCharacter = char.filePath;
            this.renderView(this.rootContainer!);
        });

        // Right-click context menu — promote / demote between project and
        // series, and toggle book membership (series mode only).
        card.addEventListener('contextmenu', (e) => {
            e.preventDefault();
            this.showCharacterContextMenu(char, e);
        });
    }

    private getCharacterVisualGroups(): CodexVisualGroup[] {
        return getCodexVisualGroups(this.plugin.settings, 'character');
    }

    private getCharacterVisualGroup(char: Character, groups = this.getCharacterVisualGroups()): CodexVisualGroup | undefined {
        return groups.find(group => group.entryPaths.includes(char.filePath));
    }

    private async reorderVisualCharacterGroup(
        sourcePath: string,
        targetPath: string,
        groups: CodexVisualGroup[],
    ): Promise<void> {
        for (const group of groups) group.entryPaths = group.entryPaths.filter(path => path !== sourcePath);
        const targetGroup = groups.find(group => group.entryPaths.includes(targetPath));
        if (targetGroup) {
            const targetIndex = targetGroup.entryPaths.indexOf(targetPath);
            targetGroup.entryPaths.splice(Math.max(0, targetIndex), 0, sourcePath);
        }
        await this.plugin.saveSettings();
        if (this.rootContainer) this.renderView(this.rootContainer);
    }

    private attachCharacterGroupDropTarget(
        section: HTMLElement,
        targetGroup: CodexVisualGroup | undefined,
        groups: CodexVisualGroup[],
    ): void {
        section.addEventListener('dragover', event => {
            if (!event.dataTransfer?.types.includes('application/x-storyline-character')) return;
            event.preventDefault();
            section.addClass('codex-visual-group-drop-target');
        });
        section.addEventListener('dragleave', event => {
            if (!section.contains(event.relatedTarget as Node | null)) {
                section.removeClass('codex-visual-group-drop-target');
            }
        });
        section.addEventListener('drop', event => {
            event.preventDefault();
            section.removeClass('codex-visual-group-drop-target');
            const filePath = event.dataTransfer?.getData('application/x-storyline-character');
            if (!filePath) return;
            for (const group of groups) group.entryPaths = group.entryPaths.filter(path => path !== filePath);
            if (targetGroup) targetGroup.entryPaths.push(filePath);
            void this.plugin.saveSettings();
            if (this.rootContainer) this.renderView(this.rootContainer);
        });
    }

    private openCharacterVisualGroupManager(): void {
        openCodexVisualGroupManager(
            this.app,
            this.plugin.settings,
            'character',
            'characters',
            () => this.plugin.saveSettings(),
            () => {
                const groups = this.getCharacterVisualGroups();
                if (groups.length > 0) {
                    this.groupingMode = 'named';
                    this.activeVisualGroupId = groups[groups.length - 1].id;
                }
                if (this.rootContainer) this.renderView(this.rootContainer);
            },
        );
    }

    private async reorderCharacters(sourcePath: string, targetPath: string, visibleOrder: string[] = []): Promise<void> {
        const allCharacters = this.characterManager.getAllCharacters();
        const byPath = new Map(allCharacters.map(character => [character.filePath, character]));
        const ordered = visibleOrder.length > 0
            ? [
                ...visibleOrder.map(path => byPath.get(path)).filter((character): character is Character => !!character),
                ...allCharacters.filter(character => !visibleOrder.includes(character.filePath)),
            ]
            : allCharacters.sort((a, b) => {
                const ao = a.sortOrder ?? Number.MAX_SAFE_INTEGER;
                const bo = b.sortOrder ?? Number.MAX_SAFE_INTEGER;
                return ao !== bo ? ao - bo : a.name.toLowerCase().localeCompare(b.name.toLowerCase());
            });
        const sourceIndex = ordered.findIndex(c => c.filePath === sourcePath);
        const targetIndex = ordered.findIndex(c => c.filePath === targetPath);
        if (sourceIndex < 0 || targetIndex < 0 || sourceIndex === targetIndex) return;
        const [moved] = ordered.splice(sourceIndex, 1);
        ordered.splice(targetIndex, 0, moved);
        await Promise.all(ordered.map((character, index) =>
            character.sortOrder === index
                ? Promise.resolve()
                : this.characterManager.saveCharacter({ ...character, sortOrder: index }),
        ));
        this.sortBy = 'manual';
        this.plugin.settings.characterSortBy = 'manual';
        await this.plugin.saveSettings();
        this.renderView(this.rootContainer!);
    }

    private renderUnlinkedCard(grid: HTMLElement, name: string, scenes: Scene[], aliasMap?: Map<string, string>): void {
        const card = grid.createDiv('character-overview-card character-unlinked');

        card.createEl('h4', { text: name });

        // Build set of all name variants that belong to this character
        // (the canonical name + any aliases that map to it)
        const nameAliases = new Set<string>();
        nameAliases.add(name.toLowerCase());
        if (aliasMap) {
            // Find all aliases that resolve to this name
            for (const [alias, canonical] of aliasMap) {
                if (canonical.toLowerCase() === name.toLowerCase()) {
                    nameAliases.add(alias);
                }
            }
            // Also check if this name itself maps to something (shouldn't happen
            // after dedup, but be safe)
            const mapped = aliasMap.get(name.toLowerCase());
            if (mapped) {
                nameAliases.add(mapped.toLowerCase());
            }
        }

        // Scene stats — count across all aliases (frontmatter + LinkScanner)
        let povCount = 0;
        let presentCount = 0;
        for (const s of scenes) {
            const { isPov, isPresent } = this.isCharInScene(s, nameAliases);
            if (isPov) povCount++;
            else if (isPresent) presentCount++;
        }

        const stats = card.createDiv('character-card-stats');
        stats.createSpan({ text: `${povCount} POV \u00b7 ${povCount + presentCount} scenes` });

        const btnRow = card.createDiv('character-unlinked-actions');

        const createBtn = btnRow.createEl('button', { cls: 'character-create-profile-btn', text: 'Create profile' });
        createBtn.addEventListener('click',  (e) => runAsyncCallback(async () => {
            e.stopPropagation();
            await this.createCharacterFromName(name);
        }));

        const linkBtn = btnRow.createEl('button', { cls: 'character-link-btn', text: 'Link to\u2026' });
        linkBtn.addEventListener('click', (e) => {
            e.stopPropagation();
            this.promptLinkCharacter(name);
        });

        const ignoreBtn = btnRow.createEl('button', { cls: 'character-ignore-btn', text: 'Ignore' });
        ignoreBtn.addEventListener('click',  (e) => runAsyncCallback(async () => {
            e.stopPropagation();
            await this.ignoreCharacter(name);
        }));
    }

    /**
     * Prompt user to pick which existing character to link an alias to.
     */
    private promptLinkCharacter(aliasName: string): void {
        const characters = this.characterManager.getAllCharacters();
        if (characters.length === 0) {
            new Notice('No character profiles to link to. Create a profile first.');
            return;
        }

        const modal = new LinkCharacterModal(this.app, aliasName, characters,  (canonical) => runAsyncCallback(async () => {
            this.plugin.settings.characterAliases[aliasName.toLowerCase()] = canonical;
            await this.plugin.saveSettings();
            // Rebuild lookups so the alias is immediately recognised
            this.plugin.linkScanner.invalidateAll();
            this.plugin.linkScanner.rebuildLookups(this.plugin.settings.characterAliases);
            new Notice(`"${aliasName}" linked to ${canonical}`);
            if (this.rootContainer) this.renderView(this.rootContainer);
        }));
        modal.open();
    }

    /**
     * Add a character name to the ignored list.
     */
    private async ignoreCharacter(name: string): Promise<void> {
        const lower = name.toLowerCase();
        if (!this.plugin.settings.ignoredCharacters.includes(lower)) {
            this.plugin.settings.ignoredCharacters.push(lower);
            await this.plugin.saveSettings();
        }
        new Notice(`"${name}" ignored`);
        if (this.rootContainer) this.renderView(this.rootContainer);
    }

    // ── Relationship Map ────────────────────────────────

    private renderRelationshipMap(container: HTMLElement): void {
        container.empty();
        container.createEl('h3', { text: 'Relationship map' });

        const characters = this.characterManager.getAllCharacters();
        const mapContainer = container.createDiv('relationship-map-container');

        this.relationshipMap = new RelationshipMap(
            mapContainer,
            characters,
            (name: string) => {
                // Double-click a node → open that character's detail view
                const char = characters.find(c => c.name === name);
                if (char) {
                    this.selectedCharacter = char.filePath;
                    this.viewMode = 'grid'; // switch back to grid for detail
                    if (this.rootContainer) this.renderView(this.rootContainer);
                }
            },
            this.characterManager.buildAliasMap(this.plugin.settings.characterAliases),
        );
        this.relationshipMap.render();
    }

    // ── Scene presence helper (frontmatter + LinkScanner) ──

    /**
     * Check if a character (identified by a set of lowercased aliases) is
     * present in a scene — either via frontmatter characters/pov OR via
     * LinkScanner body-text detection.
     */
    private isCharInScene(scene: Scene, charAliases: Set<string>): { isPov: boolean; isPresent: boolean } {
        const isPov = !!(scene.pov && charAliases.has(scene.pov.toLowerCase()));
        const fmPresent = scene.characters?.some(c => charAliases.has(c.toLowerCase())) ?? false;

        // Check LinkScanner results for body-text mentions
        let scanPresent = false;
        try {
            const scanResult = this.plugin.linkScanner?.getResult(scene.filePath);
            if (scanResult?.characters) {
                scanPresent = scanResult.characters.some(c => charAliases.has(c.toLowerCase()));
            }
        } catch { /* scanner not ready */ }

        return { isPov, isPresent: isPov || fmPresent || scanPresent };
    }

    // ── Story Graph ────────────────────────────────────

    private renderStoryGraph(container: HTMLElement): void {
        container.empty();
        container.createEl('h3', { text: 'Story graph' });

        const scenes = this.sceneManager.getAllScenes().filter(scene => !scene.inactive);
        const characters = this.characterManager.getAllCharacters();
        const scanner = this.plugin.linkScanner;
        // Ensure scan results are up to date
        scanner.rebuildLookups(this.plugin.settings.characterAliases);
        const scanResults = scanner.scanAll(scenes);

        const graphContainer = container.createDiv('story-graph-container');

        this.storyGraph = new StoryGraph(
            graphContainer,
            scenes,
            characters,
            scanResults,
            (filePath: string) => {
                // Double-click a scene node → open the file
                const file = this.app.vault.getAbstractFileByPath(filePath);
                if (file) {
                    this.app.workspace.openLinkText(filePath, '', true);
                }
            },
            this.plugin.settings.tagTypeOverrides,
        );
        this.storyGraph.render();
    }

    // ── Character Detail ───────────────────────────────

    private renderCharacterDetail(container: HTMLElement): void {
        container.empty();
        const character = this.characterManager.getCharacter(this.selectedCharacter!);
        if (!character) {
            this.selectedCharacter = null;
            this.renderCharacterOverview(container);
            return;
        }

        // Working copy for editing
        const draft: Character = { ...character, custom: { ...(character.custom || {}) }, universalFields: { ...(character.universalFields || {}) } };
        // Snapshot for undo — taken once when the detail view opens
        this.undoSnapshot = { ...character, custom: { ...(character.custom || {}) }, universalFields: { ...(character.universalFields || {}) } };
        // Track original name for cascade rename detection
        this.originalCharacterName = character.name;
        // Snapshot relations for reciprocal sync diffing
        this._lastSavedRelations = normalizeCharacterRelations(character.relations).map(r => ({ ...r }));

        // Back button + character name header
        const header = container.createDiv('character-detail-header');
        const backBtn = header.createSpan({ cls: 'codex-nav-back-link' });
        const backIcon = backBtn.createSpan();
        obsidian.setIcon(backIcon, 'circle-arrow-left');
        backBtn.createSpan({ text: ' All characters' });
        backBtn.addEventListener('click', () => {
            this.selectedCharacter = null;
            this.renderView(this.rootContainer!);
        });

        const headerRight = header.createDiv('character-detail-header-right');

        // Open file button
        const openBtn = headerRight.createEl('button', {
            cls: 'codex-detail-action-btn',
            attr: { 'aria-label': 'Open character file' },
        });
        const openIcon = openBtn.createSpan();
        obsidian.setIcon(openIcon, 'file');
        attachTooltip(openBtn, 'Open character file');
        openBtn.addEventListener('click', () => runAsyncCallback(() => this.openCharacterFile(character)));

        // Delete button
        const deleteBtn = headerRight.createEl('button', {
            cls: 'codex-detail-action-btn codex-detail-delete-btn',
            attr: { 'aria-label': 'Delete character' },
        });
        const deleteIcon = deleteBtn.createSpan();
        obsidian.setIcon(deleteIcon, 'trash');
        attachTooltip(deleteBtn, 'Delete character');
        deleteBtn.addEventListener('click', () => this.confirmDeleteCharacter(character));

        // Portrait area (detail view — larger, clickable to change)
        const portraitArea = container.createDiv('character-detail-portrait');
        const renderPortrait = () => {
            portraitArea.empty();
            if (draft.image) {
                const imgSrc = resolveImagePath(this.app, draft.image, this.sceneManager.getSceneFolder());
                if (imgSrc) {
                    const img = portraitArea.createEl('img', {
                        cls: 'character-detail-portrait-img',
                        attr: { src: imgSrc, alt: draft.name }
                    });
                    img.onerror = () => {
                        img.remove();
                        const ph = portraitArea.createDiv('character-detail-portrait-placeholder');
                        obsidian.setIcon(ph, 'circle-user-round');
                    };
                } else {
                    const ph = portraitArea.createDiv('character-detail-portrait-placeholder');
                    obsidian.setIcon(ph, 'circle-user-round');
                }
            } else {
                const ph = portraitArea.createDiv('character-detail-portrait-placeholder');
                obsidian.setIcon(ph, 'circle-user-round');
            }
            const changeLabel = portraitArea.createDiv('character-portrait-change-label');
            changeLabel.textContent = draft.image ? 'Change image' : 'Add image';
        };
        renderPortrait();
        portraitArea.addEventListener('click', () => {
            this.pickImage(draft.image).then(async (picked) => {
                if (picked !== undefined) {
                    draft.image = picked || undefined;
                    await this.characterManager.saveCharacter(draft);
                    renderPortrait();
                }
            });
        });

        // Layout: form on left, scene panel on right
        const layout = container.createDiv('character-detail-layout');
        const formPanel = layout.createDiv('character-detail-form');
        const sidePanel = layout.createDiv('character-detail-side');

        // ── Form sections + interleaved user-defined custom sections (#120) ──
        const customHost = this.buildCustomSectionsHost(draft);
        // Slot 0: any custom sections positioned above the first built-in.
        renderCustomSectionsAtSlot(formPanel, customHost, 0);
        // Issue #236 — collect hidden categories so we can render them in a
        // collapsible "hidden categories" container at the bottom, mirroring
        // how hidden fields work. Previously the header was left visible,
        // which looked identical to a collapsed section.
        const hiddenCats = this.plugin.settings.hiddenCategories['character'] ?? [];
        const hiddenCategoryList: typeof CHARACTER_CATEGORIES = [];
        for (let i = 0; i < CHARACTER_CATEGORIES.length; i++) {
            if (hiddenCats.includes(CHARACTER_CATEGORIES[i].title)) {
                hiddenCategoryList.push(CHARACTER_CATEGORIES[i]);
                // Still render custom sections at this slot so positioned
                // custom sections don't disappear when a category is hidden.
                renderCustomSectionsAtSlot(formPanel, customHost, i + 1);
                if (CHARACTER_CATEGORIES[i].title === 'Relationships') {
                    this.renderEntityRelationshipsSection(formPanel, draft);
                }
                continue;
            }
            this.renderCategory(formPanel, CHARACTER_CATEGORIES[i], draft);
            if (CHARACTER_CATEGORIES[i].title === 'Relationships') {
                this.renderEntityRelationshipsSection(formPanel, draft);
            }
            // Slot i+1: any custom sections after the i-th built-in.
            renderCustomSectionsAtSlot(formPanel, customHost, i + 1);
        }

        // ── Custom fields section ──
        this.renderCustomFields(formPanel, draft);

        // ── "+ Add custom section" button at the bottom ──
        renderAddCustomSectionButton(formPanel, customHost);

        // ── Hidden categories toggle (mirrors hidden fields) ──
        if (hiddenCategoryList.length > 0) {
            this.renderHiddenCategoriesToggle(formPanel, hiddenCategoryList, draft, 'character');
        }

        // ── Side panel: gallery + scene info + references ──
        this.renderGallery(sidePanel, draft);
        this.renderScenePanel(sidePanel, character.name);
        this.renderLinkedAliasesPanel(sidePanel, character.name);
        this.renderReferencesPanel(sidePanel, character.name, character.filePath);
    }

    private renderCategory(
        parent: HTMLElement,
        category: { title: string; icon: string; fields: CharacterFieldDef[] },
        draft: Character
    ): void {
        const section = parent.createDiv('character-section');
        const isCollapsed = this.isSectionCollapsed(category.title);

        // Section header (clickable to collapse)
        const sectionHeader = section.createDiv('character-section-header');
        const chevron = sectionHeader.createSpan('character-section-chevron');
        obsidian.setIcon(chevron, isCollapsed ? 'chevron-right' : 'chevron-down');
        const icon = sectionHeader.createSpan('character-section-icon');
        obsidian.setIcon(icon, category.icon);
        sectionHeader.createSpan({ text: category.title });

        // ── Hide/unhide entire category button ──
        const hideCatBtn = sectionHeader.createSpan({
            cls: 'character-section-hide-cat-btn',
            attr: {
                title: 'Hide this category',
                'aria-label': 'Hide this category',
                role: 'button',
            },
        });
        obsidian.setIcon(hideCatBtn, 'eye-off');
        hideCatBtn.addEventListener('click',  (e) => runAsyncCallback(async () => {
            e.stopPropagation();
            const settings = this.plugin.settings;
            if (!settings.hiddenCategories['character']) settings.hiddenCategories['character'] = [];
            const list = settings.hiddenCategories['character'];
            if (!list.includes(category.title)) list.push(category.title);
            await this.plugin.saveSettings();
            if (this.selectedCharacter && this.rootContainer) {
                this.renderCharacterDetail(this.rootContainer);
            }
        }));

        // ── '+' button to add a universal field to this section ──
        const addFieldBtn = sectionHeader.createEl('button', {
            cls: 'character-section-add-field-btn',
            attr: { title: 'Add universal field to this section', 'aria-label': 'Add universal field' },
        });
        obsidian.setIcon(addFieldBtn, 'plus');
        addFieldBtn.addEventListener('click', (e) => {
            e.stopPropagation(); // Don't toggle collapse
            const existingSiblings = this.plugin.fieldTemplates
                .getBySection(category.title, 'character')
                .map(t => ({ id: t.id, label: t.label }));
            // Snapshot the current built-in keys so moveAfter can resolve the
            // merged order even before the new field is rendered (issue #197).
            const builtInKeysForAdd = category.fields
                .filter(f => !(this.plugin.settings.hiddenFields['character'] ?? []).includes(f.key))
                .map(f => f.key);
            const modal = new AddFieldModal(
                this.app,
                category.title,
                null,
                 (template, positionAfterId) => runAsyncCallback(async () => {
                    template.category = 'character';
                    await this.plugin.fieldTemplates.add(template);
                    if (positionAfterId !== undefined) {
                        await this.plugin.fieldTemplates.moveAfter(
                            category.title, 'character', builtInKeysForAdd,
                            template.id, positionAfterId,
                        );
                    }
                    // Re-render the detail view to show the new field
                    if (this.selectedCharacter && this.rootContainer) {
                        this.renderCharacterDetail(this.rootContainer);
                    }
                }),
                undefined,
                undefined,
                existingSiblings,
            );
            modal.open();
        });

        // Issue #236 — hidden categories are now skipped entirely in the
        // render loop and collected into a "hidden categories" toggle at
        // the bottom (see renderHiddenCategoriesToggle). No early return
        // here — if renderCategory is called, the category is visible.

        const sectionBody = section.createDiv('character-section-body');
        if (isCollapsed) applyStaticStyleClasses(sectionBody, [{ property: "display", className: "sl-generated-style-display-none" }]);

        sectionHeader.addEventListener('click', (e) => {
            // Ignore clicks on the add-field button
            if ((e.target as HTMLElement).closest('.character-section-add-field-btn')) return;
            if (!this.toggleSection(category.title)) {
                applyStaticStyleClasses(sectionBody, [], { display: '' });
                obsidian.setIcon(chevron, 'chevron-down');
            } else {
                applyStaticStyleClasses(sectionBody, [{ property: "display", className: "sl-generated-style-display-none" }]);
                obsidian.setIcon(chevron, 'chevron-right');
            }
        });

        // Built-in fields (skip hidden ones)
        const hiddenKeys = this.plugin.settings.hiddenFields['character'] ?? [];
        const visibleFields = category.fields.filter(f => !hiddenKeys.includes(f.key));
        const hiddenFieldsInCat = category.fields.filter(f => hiddenKeys.includes(f.key));

        // Render fields in user-defined merged order (built-in + universal).
        const universalFields = this.plugin.fieldTemplates.getBySection(category.title, 'character');
        const fieldMap = new Map<string, CharacterFieldDef>(visibleFields.map(f => [f.key, f]));
        const tplMap = new Map(universalFields.map(t => [t.id, t]));
        const builtInKeys = visibleFields.map(f => f.key);
        const merged = this.plugin.fieldTemplates.getMergedOrder(category.title, 'character', builtInKeys);
        for (const entry of merged) {
            if (entry.kind === 'builtin') {
                const f = fieldMap.get(entry.key);
                if (f) this.renderField(sectionBody, f, draft, category.title, builtInKeys);
            } else {
                const t = tplMap.get(entry.key);
                if (t) this.renderUniversalField(sectionBody, t, draft, builtInKeys);
            }
        }

        // Show toggle for hidden fields
        if (hiddenFieldsInCat.length > 0) {
            const toggleEl = sectionBody.createDiv('hidden-fields-toggle');
            toggleEl.createEl('a', {
                text: `Show ${hiddenFieldsInCat.length} hidden field${hiddenFieldsInCat.length > 1 ? 's' : ''}`,
                cls: 'hidden-fields-toggle-link',
            });
            const hiddenContainer = sectionBody.createDiv('hidden-fields-container');
            applyStaticStyleClasses(hiddenContainer, [{ property: "display", className: "sl-generated-style-display-none" }]);
            for (const field of hiddenFieldsInCat) {
                this.renderField(hiddenContainer, field, draft);
            }
            let showing = false;
            toggleEl.addEventListener('click', () => {
                showing = !showing;
                applyStaticStyleClasses(hiddenContainer, [], { display: showing ? '' : 'none' });
                toggleEl.querySelector('a')!.textContent = showing
                    ? `Hide ${hiddenFieldsInCat.length} hidden field${hiddenFieldsInCat.length > 1 ? 's' : ''}`
                    : `Show ${hiddenFieldsInCat.length} hidden field${hiddenFieldsInCat.length > 1 ? 's' : ''}`;
            });
        }
    }

    /**
     * Issue #236 — render a collapsible "Show N hidden categories" toggle
     * at the bottom of the form, mirroring the hidden-fields pattern. Each
     * hidden category is rendered inside the toggle container with its
     * header (including an eye button to un-hide it). When collapsed, no
     * trace of the hidden categories is visible in the normal flow.
     */
    private renderHiddenCategoriesToggle(
        parent: HTMLElement,
        hiddenCategoryList: { title: string; icon: string; fields: CharacterFieldDef[] }[],
        draft: Character,
        _viewKey: string,
    ): void {
        const toggleEl = parent.createDiv('hidden-fields-toggle');
        const count = hiddenCategoryList.length;
        toggleEl.createEl('a', {
            text: `Show ${count} hidden categor${count > 1 ? 'ies' : 'y'}`,
            cls: 'hidden-fields-toggle-link',
        });
        const hiddenContainer = parent.createDiv('hidden-categories-container');
        applyStaticStyleClasses(hiddenContainer, [{ property: "display", className: "sl-generated-style-display-none" }]);
        for (const category of hiddenCategoryList) {
            this.renderHiddenCategory(hiddenContainer, category, draft);
        }
        let showing = false;
        toggleEl.addEventListener('click', () => {
            showing = !showing;
            applyStaticStyleClasses(hiddenContainer, [], { display: showing ? '' : 'none' });
            toggleEl.querySelector('a')!.textContent = showing
                ? `Hide ${count} hidden categor${count > 1 ? 'ies' : 'y'}`
                : `Show ${count} hidden categor${count > 1 ? 'ies' : 'y'}`;
        });
    }

    /**
     * Render a hidden category inside the hidden-categories toggle container.
     * The header shows an eye (show) button instead of eye-off, so the user
     * can un-hide the category. The body is rendered normally so the user
     * can still see/edit the fields if they expand the toggle.
     */
    private renderHiddenCategory(
        parent: HTMLElement,
        category: { title: string; icon: string; fields: CharacterFieldDef[] },
        draft: Character
    ): void {
        const section = parent.createDiv('character-section is-category-hidden');
        const isCollapsed = this.isSectionCollapsed(category.title);

        const sectionHeader = section.createDiv('character-section-header');
        const chevron = sectionHeader.createSpan('character-section-chevron');
        obsidian.setIcon(chevron, isCollapsed ? 'chevron-right' : 'chevron-down');
        const icon = sectionHeader.createSpan('character-section-icon');
        obsidian.setIcon(icon, category.icon);
        sectionHeader.createSpan({ text: category.title });

        // Eye button to un-hide this category
        const showCatBtn = sectionHeader.createSpan({
            cls: 'character-section-hide-cat-btn',
            attr: {
                title: 'Show this category',
                'aria-label': 'Show this category',
                role: 'button',
            },
        });
        obsidian.setIcon(showCatBtn, 'eye');
        showCatBtn.addEventListener('click',  (e) => runAsyncCallback(async () => {
            e.stopPropagation();
            const settings = this.plugin.settings;
            const list = settings.hiddenCategories['character'] ?? [];
            const idx = list.indexOf(category.title);
            if (idx >= 0) list.splice(idx, 1);
            await this.plugin.saveSettings();
            if (this.selectedCharacter && this.rootContainer) {
                this.renderCharacterDetail(this.rootContainer);
            }
        }));

        const sectionBody = section.createDiv('character-section-body');
        if (isCollapsed) applyStaticStyleClasses(sectionBody, [{ property: "display", className: "sl-generated-style-display-none" }]);
        sectionHeader.addEventListener('click', (e) => {
            if ((e.target as HTMLElement).closest('.character-section-hide-cat-btn')) return;
            if (!this.toggleSection(category.title)) {
                applyStaticStyleClasses(sectionBody, [], { display: '' });
                obsidian.setIcon(chevron, 'chevron-down');
            } else {
                applyStaticStyleClasses(sectionBody, [{ property: "display", className: "sl-generated-style-display-none" }]);
                obsidian.setIcon(chevron, 'chevron-right');
            }
        });

        // Render fields (same logic as renderCategory, minus the add-field
        // button which isn't useful inside the hidden container).
        const hiddenKeys = this.plugin.settings.hiddenFields['character'] ?? [];
        const visibleFields = category.fields.filter(f => !hiddenKeys.includes(f.key));
        const universalFields = this.plugin.fieldTemplates.getBySection(category.title, 'character');
        const fieldMap = new Map<string, CharacterFieldDef>(visibleFields.map(f => [f.key, f]));
        const tplMap = new Map(universalFields.map(t => [t.id, t]));
        const builtInKeys = visibleFields.map(f => f.key);
        const merged = this.plugin.fieldTemplates.getMergedOrder(category.title, 'character', builtInKeys);
        for (const entry of merged) {
            if (entry.kind === 'builtin') {
                const f = fieldMap.get(entry.key);
                if (f) this.renderField(sectionBody, f, draft, category.title, builtInKeys);
            } else {
                const t = tplMap.get(entry.key);
                if (t) this.renderUniversalField(sectionBody, t, draft, builtInKeys);
            }
        }
    }

    private renderEntityRelationshipsSection(parent: HTMLElement, draft: Character): void {
        const title = 'Entity Relationships';
        const section = parent.createDiv('character-section character-entity-relationships');
        const isCollapsed = this.isSectionCollapsed(title);
        const sectionHeader = section.createDiv('character-section-header');
        const chevron = sectionHeader.createSpan('character-section-chevron');
        obsidian.setIcon(chevron, isCollapsed ? 'chevron-right' : 'chevron-down');
        const icon = sectionHeader.createSpan('character-section-icon');
        obsidian.setIcon(icon, 'link');
        sectionHeader.createSpan({ text: title });

        const sectionBody = section.createDiv('character-section-body');
        if (isCollapsed) applyStaticStyleClasses(sectionBody, [{ property: "display", className: "sl-generated-style-display-none" }]);
        sectionHeader.addEventListener('click', () => {
            if (!this.toggleSection(title)) {
                applyStaticStyleClasses(sectionBody, [], { display: '' });
                obsidian.setIcon(chevron, 'chevron-down');
            } else {
                applyStaticStyleClasses(sectionBody, [{ property: "display", className: "sl-generated-style-display-none" }]);
                obsidian.setIcon(chevron, 'chevron-right');
            }
        });

        this.renderRelationsField(sectionBody, draft, true);
    }

    private isEntityRelationship(relation: CharacterRelation): boolean {
        const target = relation.targetId
            ? this.relationshipService.getEntityById(relation.targetId)
            : undefined;
        const targetType = relation.targetType || target?.type;
        return relation.targetId ? targetType !== 'character' : !!targetType && targetType !== 'character';
    }

    private renderField(parent: HTMLElement, field: CharacterFieldDef, draft: Character, sectionTitle?: string, builtInKeys?: string[]): void {
        const row = parent.createDiv('character-field-row');
        const labelEl = row.createEl('label', { cls: 'character-field-label', text: field.label });

        // Up/down chevrons — reorder this built-in field within the section.
        if (sectionTitle && builtInKeys) {
            this.addBuiltInMoveChevrons(labelEl, sectionTitle, 'character', builtInKeys, field.key);
        }

        // Hide/unhide field button (skip for 'name' — always visible)
        if (field.key !== 'name') {
            const hiddenKeys = this.plugin.settings.hiddenFields['character'] ?? [];
            const isHidden = hiddenKeys.includes(field.key);
            const hideBtn = labelEl.createSpan({
                cls: 'field-hide-btn',
                attr: { 'aria-label': isHidden ? 'Show this field' : 'Hide this field' },
            });
            obsidian.setIcon(hideBtn, isHidden ? 'eye' : 'eye-off');
            hideBtn.addEventListener('click',  (e) => runAsyncCallback(async () => {
                e.stopPropagation();
                const settings = this.plugin.settings;
                if (!settings.hiddenFields['character']) settings.hiddenFields['character'] = [];
                const list = settings.hiddenFields['character'];
                const idx = list.indexOf(field.key);
                if (idx >= 0) {
                    list.splice(idx, 1);
                } else {
                    list.push(field.key);
                }
                await this.plugin.saveSettings();
                if (this.selectedCharacter && this.rootContainer) {
                    this.renderCharacterDetail(this.rootContainer);
                }
            }));
        }

        if (field.entityRef) {
            this.renderEntityReferenceField(row, field, draft);
            return;
        }

        // Coerce array shapes (e.g. role: string[]) to a comma-separated string
        // for input rendering. Issue #72 Tier 1.
        const rawValue: unknown = (draft as unknown as Record<string, unknown>)[field.key];
        let value: string = coerceString(rawValue);
        if (Array.isArray(rawValue)) value = rawValue.map(v => coerceString(v).trim()).filter(Boolean).join(', ');

        // Issue #228 — render an on/off toggle for boolean fields (e.g.
        // case-sensitive matching). Stored as a boolean in frontmatter.
        if (field.toggle) {
            const toggleWrap = row.createDiv({ cls: 'codex-field-toggle-wrap' });
            const cb = toggleWrap.createEl('input', { type: 'checkbox' });
            cb.checked = (draft as unknown as Record<string, unknown>)[field.key] === true || value === 'true';
            cb.addEventListener('change', () => {
                (draft as unknown as Record<string, unknown>)[field.key] = cb.checked;
                this.scheduleSave(draft);
            });
            return;
        }

        if (field.key === 'relations') {
            this.renderRelationsField(row, draft);
            return;
        }

        if (field.key === 'tagline') {
            // Tagline is a dropdown that picks which other field to show on the card
            const select = row.createEl('select', { cls: 'character-field-input dropdown' });
            select.createEl('option', { text: 'Auto (personality → occupation → role)', value: '' });
            const taglineOptions: { key: string; label: string }[] = [];
            for (const cat of CHARACTER_CATEGORIES) {
                for (const f of cat.fields) {
                    if (['name', 'tagline', 'relations', 'locations', 'image'].includes(f.key)) continue;
                    taglineOptions.push({ key: f.key, label: f.label });
                }
            }
            // Issue #233 discussion — also list custom (universal) fields so
            // users can pick one as the card tagline. Keys are prefixed `uf:`
            // + template id so they never collide with built-in field keys.
            const universalTaglineFields = this.plugin.fieldTemplates.getAll()
                .filter(t => (t.category || 'character') === 'character')
                .map(t => ({ key: `uf:${t.id}`, label: `${t.label} (custom)` }));
            taglineOptions.push(...universalTaglineFields);
            for (const opt of taglineOptions) {
                const el = select.createEl('option', { text: opt.label, value: opt.key });
                if (value === opt.key) el.selected = true;
            }
            select.addEventListener('change', () => {
                (draft as unknown as Record<string, unknown>)[field.key] = select.value;
                this.scheduleSave(draft);
            });
            return;
        }

        if (field.key === 'role') {
            const customRoleValue = '__custom_role__';
            const selectedRoles = value.split(',').map(role => role.trim()).filter(Boolean);
            const builtInRole = selectedRoles.length === 1
                ? CHARACTER_ROLES.find(role => role.toLowerCase() === selectedRoles[0].toLowerCase())
                : undefined;

            const select = row.createEl('select', {
                cls: 'character-field-input dropdown',
                attr: { 'aria-label': 'Role' },
            });
            select.createEl('option', { text: 'Select role', value: '' });
            for (const role of CHARACTER_ROLES) {
                select.createEl('option', { text: role, value: role });
            }
            select.createEl('option', { text: 'Custom role...', value: customRoleValue });
            select.value = builtInRole || customRoleValue;

            const customInput = row.createEl('input', {
                cls: 'character-field-input',
                type: 'text',
                attr: { placeholder: 'Enter custom role(s)' },
            });
            customInput.value = builtInRole ? '' : value;
            customInput.hidden = Boolean(builtInRole);

            const persistRole = (raw: string) => {
                const trimmed = raw.trim();
                (draft as unknown as Record<string, unknown>)[field.key] = trimmed.includes(',')
                    ? trimmed.split(',').map(role => role.trim()).filter(Boolean)
                    : trimmed;
                this.scheduleSave(draft);
            };

            select.addEventListener('change', () => {
                if (select.value === customRoleValue) {
                    customInput.hidden = false;
                    if (builtInRole && !customInput.value) customInput.value = '';
                    customInput.focus();
                    persistRole(customInput.value);
                } else {
                    customInput.hidden = true;
                    persistRole(select.value);
                }
            });

            customInput.addEventListener('input', () => {
                persistRole(customInput.value);
            });

            // Issue #72 Tier 2 — role history editor (repeating rows).
            // Renders below the simple role input; only rows the user has
            // explicitly added are persisted to the `roles:` YAML array.
            this.renderRoleHistoryEditor(row, draft);
        } else if (field.multiline) {
            const textarea = row.createEl('textarea', {
                cls: 'character-field-textarea',
                attr: { placeholder: field.placeholder, rows: '2' },
            });
            textarea.value = value;
            // Auto-grow: fit content, shrink back when empty
            const autoGrow = () => {
                applyStaticStyleClasses(textarea, [{ property: "height", className: "sl-generated-style-height-auto" }]);
                const scrollH = textarea.scrollHeight;
                const minH = 48; // ~2 rows
                applyStaticStyleClasses(textarea, [], { height: Math.max(scrollH, minH) + 'px' });
            };
            // Initial sizing after paint
            window.setTimeout(autoGrow, 0);
            textarea.addEventListener('input', () => {
                (draft as unknown as Record<string, unknown>)[field.key] = textarea.value;
                this.scheduleSave(draft);
                autoGrow();
            });
        } else {
            const input = row.createEl('input', {
                cls: 'character-field-input',
                type: 'text',
                attr: { placeholder: field.placeholder },
            });
            input.value = value;
            input.addEventListener('input', () => {
                (draft as unknown as Record<string, unknown>)[field.key] = input.value;
                this.scheduleSave(draft);
            });

            // ── Cascade rename: check when leaving the Name field ──
            if (field.key === 'name') {
                input.addEventListener('blur', () => {
                    this.checkCharacterRename(draft, input);
                });
            }
        }
    }

    private renderEntityReferenceField(
        row: HTMLElement,
        field: CharacterFieldDef,
        draft: Character,
    ): void {
        const record = draft as unknown as Record<string, unknown>;
        const raw = record[field.key];
        const selected = (Array.isArray(raw) ? raw : coerceString(raw).split(','))
            .map(value => coerceString(value).replace(/^\[\[(?:[^\]|]+\|)?([^\]]+)\]\]$/, '$1').trim())
            .filter(Boolean);
        const entityNames = field.entityRef === 'location'
            ? this.plugin.locationManager.getAllLocations().map(location => location.name)
            : this.characterManager.getAllCharacters().map(character => character.name);
        const names = Array.from(new Set([...entityNames, ...selected])).sort((a, b) => a.localeCompare(b));
        const select = row.createEl('select', {
            cls: 'character-field-input dropdown storyline-entity-select',
            attr: { 'aria-label': field.label, size: field.multiSelect ? '4' : '1' },
        });
        select.multiple = !!field.multiSelect;
        for (const name of names) {
            const option = select.createEl('option', { text: name, value: name });
            option.selected = selected.includes(name);
        }
        select.addEventListener('change', () => {
            const values = Array.from(select.selectedOptions).map(option => option.value);
            record[field.key] = field.multiSelect ? values : (values[0] || '');
            this.scheduleSave(draft);
            this.renderEntityLinks(row, values);
        });
        this.renderEntityLinks(row, selected);
    }

    private renderEntityLinks(row: HTMLElement, values: string[]): void {
        row.querySelector('.storyline-entity-links')?.remove();
        if (values.length === 0) return;
        const links = row.createDiv('storyline-entity-links');
        for (const value of values) {
            const link = links.createEl('a', { text: value, cls: 'storyline-entity-link' });
            link.addEventListener('click', event => {
                event.preventDefault();
                void this.app.workspace.openLinkText(value, '', false);
            });
        }
    }

    /** Shared helper — attach up/down chevron buttons to a built-in field's
     *  label so it participates in the merged section ordering. */
    private addBuiltInMoveChevrons(
        labelEl: HTMLElement,
        section: string,
        category: string,
        builtInKeys: string[],
        fieldKey: string,
    ): void {
        const upBtn = labelEl.createSpan({
            cls: 'field-move-btn',
            attr: { title: 'Move field up', 'aria-label': 'Move field up' },
        });
        obsidian.setIcon(upBtn, 'chevron-up');
        upBtn.addEventListener('click',  (e) => runAsyncCallback(async () => {
            e.stopPropagation();
            await this.plugin.fieldTemplates.moveEntryUp(section, category, builtInKeys, 'builtin', fieldKey);
            if (this.selectedCharacter && this.rootContainer) this.renderCharacterDetail(this.rootContainer);
        }));

        const downBtn = labelEl.createSpan({
            cls: 'field-move-btn',
            attr: { title: 'Move field down', 'aria-label': 'Move field down' },
        });
        obsidian.setIcon(downBtn, 'chevron-down');
        downBtn.addEventListener('click',  (e) => runAsyncCallback(async () => {
            e.stopPropagation();
            await this.plugin.fieldTemplates.moveEntryDown(section, category, builtInKeys, 'builtin', fieldKey);
            if (this.selectedCharacter && this.rootContainer) this.renderCharacterDetail(this.rootContainer);
        }));
    }

    /**
     * Render a single universal (template-defined) field inside a section.
     * Values are stored in `draft.universalFields[template.id]`.
     */
    private renderUniversalField(
        parent: HTMLElement,
        tpl: UniversalFieldTemplate,
        draft: Character,
        builtInKeys?: string[],
    ): void {
        if (!draft.universalFields) draft.universalFields = {};
        // 1.10.43: `universalFields` values can be string | string[] | boolean.
        // `value` is the coerced string used by text / dropdown paths; the
        // checkbox path reads `rawValue` to detect the actual boolean.
        const rawValue = draft.universalFields[tpl.id];
        const value: string = typeof rawValue === 'string' || typeof rawValue === 'number' ? String(rawValue) : '';

        const row = parent.createDiv('character-field-row character-universal-field-row');

        // Label with an edit icon
        const labelWrap = row.createDiv('character-universal-label-wrap');
        labelWrap.createEl('label', { cls: 'character-field-label', text: tpl.label });

        const editBtn = labelWrap.createSpan({
            cls: 'character-universal-edit-btn',
            attr: { title: 'Edit or remove this universal field', 'aria-label': 'Edit field' },
        });
        obsidian.setIcon(editBtn, 'pencil');
        editBtn.addEventListener('click', () => {
            const siblings = this.plugin.fieldTemplates
                .getBySection(tpl.section, tpl.category)
                .map(t => ({ id: t.id, label: t.label }));
            const modal = new AddFieldModal(
                this.app,
                tpl.section,
                tpl,
                 (updated, positionAfterId) => runAsyncCallback(async () => {
                    await this.plugin.fieldTemplates.update(tpl.id, updated);
                    if (positionAfterId !== undefined) {
                        await this.plugin.fieldTemplates.moveAfter(
                            tpl.section, tpl.category, builtInKeys ?? [],
                            tpl.id, positionAfterId,
                        );
                    }
                    if (this.selectedCharacter && this.rootContainer) {
                        this.renderCharacterDetail(this.rootContainer);
                    }
                }),
                 () => runAsyncCallback(async () => {
                    await this.plugin.fieldTemplates.remove(tpl.id);
                    // Optionally clean up universalFields[tpl.id] from all characters
                    if (this.selectedCharacter && this.rootContainer) {
                        this.renderCharacterDetail(this.rootContainer);
                    }
                }),
                undefined,
                siblings,
            );
            modal.open();
        });

        // Issue #92 — up/down move buttons (revealed on hover)
        const moveUpBtn = labelWrap.createSpan({
            cls: 'character-universal-move-btn',
            attr: { title: 'Move field up', 'aria-label': 'Move field up' },
        });
        obsidian.setIcon(moveUpBtn, 'chevron-up');
        moveUpBtn.addEventListener('click',  (e) => runAsyncCallback(async () => {
            e.stopPropagation();
            await this.plugin.fieldTemplates.moveEntryUp(
                tpl.section, tpl.category, builtInKeys ?? [], 'universal', tpl.id,
            );
            if (this.selectedCharacter && this.rootContainer) this.renderCharacterDetail(this.rootContainer);
        }));

        const moveDownBtn = labelWrap.createSpan({
            cls: 'character-universal-move-btn',
            attr: { title: 'Move field down', 'aria-label': 'Move field down' },
        });
        obsidian.setIcon(moveDownBtn, 'chevron-down');
        moveDownBtn.addEventListener('click',  (e) => runAsyncCallback(async () => {
            e.stopPropagation();
            await this.plugin.fieldTemplates.moveEntryDown(
                tpl.section, tpl.category, builtInKeys ?? [], 'universal', tpl.id,
            );
            if (this.selectedCharacter && this.rootContainer) this.renderCharacterDetail(this.rootContainer);
        }));

        // Input control based on template type
        if (tpl.type === 'multi-select') {
            const raw = draft.universalFields[tpl.id];
            const selected: string[] = Array.isArray(raw) ? [...raw] : (typeof raw === 'string' && raw ? [raw] : []);

            const allOptions = [...tpl.options];
            if (tpl.folderSource) {
                const folder = this.app.vault.getAbstractFileByPath(tpl.folderSource);
                if (folder && 'children' in folder) {
                    for (const child of (folder as obsidian.TFolder).children) {
                        if (child instanceof obsidian.TFile && child.extension === 'md') {
                            if (!allOptions.includes(child.basename)) allOptions.push(child.basename);
                        }
                    }
                }
            }
            allOptions.sort((a, b) => a.localeCompare(b));

            const msContainer = row.createDiv('universal-multi-select');
            const pillsEl = msContainer.createDiv('universal-multi-pills');
            const inputRow = msContainer.createDiv('universal-multi-input-row');
            const msInput = inputRow.createEl('input', {
                cls: 'universal-multi-input',
                type: 'text',
                attr: { placeholder: tpl.placeholder || 'Type to add\u2026' },
            });
            // Issue #102 — portal dropdown to <body> so position:fixed coords are
            // viewport-relative even when an ancestor uses transform/contain.
            const msDropdown = activeDocument.body.createDiv('universal-multi-dropdown');
            applyStaticStyleClasses(msDropdown, [{ property: "display", className: "sl-generated-style-display-none" }]);
            this._portaledDropdowns.push(msDropdown);

            const renderPills = () => {
                pillsEl.empty();
                for (const item of selected) {
                    const pill = pillsEl.createSpan({ cls: 'universal-multi-pill' });
                    const linkedFile = tpl.linkTarget === 'folder' && tpl.folderSource
                        ? getVaultMarkdownFiles(this.app).find(file =>
                            file.path.startsWith(`${tpl.folderSource!.replace(/\\/g, '/').replace(/^\/+|\/+$/g, '')}/`)
                            && file.basename === item,
                        )
                        : undefined;
                    if (linkedFile) {
                        const link = pill.createEl('a', { text: item, cls: 'universal-multi-pill-link' });
                        link.addEventListener('click', event => {
                            event.preventDefault();
                            event.stopPropagation();
                            void this.plugin.showEntityDetails(linkedFile.path);
                        });
                    } else {
                        pill.createSpan({ text: item });
                    }
                    const x = pill.createSpan({ cls: 'universal-multi-pill-x', text: '\u00d7' });
                    x.addEventListener('click', (event) => {
                        event.stopPropagation();
                        const idx = selected.indexOf(item);
                        if (idx >= 0) selected.splice(idx, 1);
                        draft.universalFields![tpl.id] = [...selected];
                        this.scheduleSave(draft);
                        renderPills();
                    });
                }
            };
            renderPills();

            const updateMsDropdown = (filter: string) => {
                msDropdown.empty();
                const lf = filter.toLowerCase();
                const available = allOptions.filter(o => !selected.includes(o) && o.toLowerCase().includes(lf));
                if (available.length === 0) { applyStaticStyleClasses(msDropdown, [{ property: "display", className: "sl-generated-style-display-none" }]); return; }
                applyStaticStyleClasses(msDropdown, [], { display: '' });
                // Issue #91 — reposition via fixed coords so the popup escapes section overflow
                const r = msInput.getBoundingClientRect();
                const spaceBelow = window.innerHeight - r.bottom;
                const popupMax = 200;
                const flipUp = spaceBelow < 120 && r.top > spaceBelow;
                applyStaticStyleClasses(msDropdown, [{ property: "position", className: "sl-generated-style-position-fixed" }, { property: "z-index", className: "sl-generated-style-z-index-1000" }], { left: r.left + 'px', width: r.width + 'px', top: flipUp ? '' : (r.bottom + 'px'), bottom: flipUp ? (window.innerHeight - r.top) + 'px' : '', maxHeight: Math.min(popupMax, flipUp ? r.top - 8 : spaceBelow - 8) + 'px' });
                for (const opt of available) {
                    const item = msDropdown.createDiv({ cls: 'universal-multi-dropdown-item', text: opt });
                    item.addEventListener('mousedown', (e) => {
                        e.preventDefault();
                        selected.push(opt);
                        draft.universalFields![tpl.id] = [...selected];
                        this.scheduleSave(draft);
                        renderPills();
                        msInput.value = '';
                        updateMsDropdown('');
                    });
                }
            };

            msInput.addEventListener('focus', () => updateMsDropdown(msInput.value));
            msInput.addEventListener('input', () => updateMsDropdown(msInput.value));
            msInput.addEventListener('blur', () => { window.setTimeout(() => { applyStaticStyleClasses(msDropdown, [{ property: "display", className: "sl-generated-style-display-none" }]); }, 200); });
            msInput.addEventListener('keydown', (e: KeyboardEvent) => {
                if (e.key === 'Enter' && msInput.value.trim()) {
                    e.preventDefault();
                    const val = msInput.value.trim();
                    if (!selected.includes(val)) {
                        selected.push(val);
                        draft.universalFields![tpl.id] = [...selected];
                        this.scheduleSave(draft);
                        renderPills();
                    }
                    msInput.value = '';
                    updateMsDropdown('');
                }
            });
        } else if (tpl.type === 'dropdown') {
            const select = row.createEl('select', { cls: 'character-field-input dropdown' });
            select.createEl('option', { text: tpl.placeholder || 'Select…', value: '' });

            const dropdownOptions = [...tpl.options];
            if (tpl.folderSource) {
                const folder = this.app.vault.getAbstractFileByPath(tpl.folderSource);
                if (folder && 'children' in folder) {
                    for (const child of (folder as obsidian.TFolder).children) {
                        if (child instanceof obsidian.TFile && child.extension === 'md') {
                            if (!dropdownOptions.includes(child.basename)) dropdownOptions.push(child.basename);
                        }
                    }
                }
                dropdownOptions.sort((a, b) => a.localeCompare(b));
            }

            for (const opt of dropdownOptions) {
                const el = select.createEl('option', { text: opt, value: opt });
                if (value === opt) el.selected = true;
            }
            // If current value isn't in the list, add it
            if (value && !dropdownOptions.includes(value)) {
                const el = select.createEl('option', { text: value, value });
                el.selected = true;
            }
            select.addEventListener('change', () => {
                draft.universalFields![tpl.id] = select.value;
                this.scheduleSave(draft);
            });
        } else if (tpl.type === 'textarea') {
            const textarea = row.createEl('textarea', {
                cls: 'character-field-textarea',
                attr: { placeholder: tpl.placeholder, rows: '2' },
            });
            textarea.value = value;
            const autoGrow = () => {
                applyStaticStyleClasses(textarea, [{ property: "height", className: "sl-generated-style-height-auto" }]);
                applyStaticStyleClasses(textarea, [], { height: Math.max(textarea.scrollHeight, 48) + 'px' });
            };
            window.setTimeout(autoGrow, 0);
            textarea.addEventListener('input', () => {
                draft.universalFields![tpl.id] = textarea.value;
                this.scheduleSave(draft);
                autoGrow();
            });
        } else if (tpl.type === 'number') {
            const input = row.createEl('input', {
                cls: 'character-field-input',
                type: 'number',
                attr: { placeholder: tpl.placeholder, step: 'any' },
            });
            input.value = value;
            input.addEventListener('input', () => {
                const parsed = input.value.trim() === '' ? undefined : Number(input.value);
                if (parsed === undefined || !Number.isFinite(parsed)) delete draft.universalFields![tpl.id];
                else draft.universalFields![tpl.id] = parsed;
                this.scheduleSave(draft);
            });
        } else if (tpl.type === 'checkbox') {
            const checked = rawValue === true || rawValue === 'true' || rawValue === 'yes';
            const wrap = row.createDiv('character-field-checkbox-wrap');
            const cb = wrap.createEl('input', {
                cls: 'character-field-checkbox',
                type: 'checkbox',
            });
            cb.checked = checked;
            cb.addEventListener('change', () => {
                draft.universalFields![tpl.id] = cb.checked;
                this.scheduleSave(draft);
            });
        } else {
            // Default: single-line text
            const input = row.createEl('input', {
                cls: 'character-field-input',
                type: 'text',
                attr: { placeholder: tpl.placeholder },
            });
            input.value = value;
            input.addEventListener('input', () => {
                draft.universalFields![tpl.id] = input.value;
                this.scheduleSave(draft);
            });
        }
    }

    /**
     * Issue #72 Tier 2 — repeating-row editor for the structured role
     * history. Each row binds to one entry in `draft.roles`. Rows can be
     * added or removed; empty rows are stripped on save.
     */
    private renderRoleHistoryEditor(row: HTMLElement, draft: Character): void {
        const container = row.createDiv('character-role-history');

        const header = container.createDiv('character-role-history-header');
        header.createSpan({ cls: 'character-role-history-title', text: 'Role history (optional)' });
        header.createSpan({
            cls: 'character-role-history-hint',
            text: 'Track role changes across scenes, plotlines and books.',
        });

        const list = container.createDiv('character-role-history-list');

        const persist = () => this.scheduleSave(draft);

        const renderRows = () => {
            list.empty();
            const entries = draft.roles || [];
            entries.forEach((entry, idx) => {
                const r = list.createDiv('character-role-history-row');

                const roleListId = `character-role-history-list-${Date.now()}-${idx}-${Math.random().toString(36).slice(2)}`;

                const roleInput = r.createEl('input', {
                    cls: 'character-role-history-input character-role-history-role',
                    type: 'text',
                    attr: { placeholder: 'Role', list: roleListId },
                });
                roleInput.value = entry.role || '';
                const dl = r.createEl('datalist', { attr: { id: roleListId } });
                for (const opt of CHARACTER_ROLES) dl.createEl('option', { attr: { value: opt } });
                roleInput.addEventListener('input', () => {
                    entry.role = roleInput.value;
                    persist();
                });

                const fromInput = r.createEl('input', {
                    cls: 'character-role-history-input character-role-history-from',
                    type: 'text',
                    attr: { placeholder: 'From (scene or [[wikilink]])' },
                });
                fromInput.value = entry.from || '';
                fromInput.addEventListener('input', () => {
                    entry.from = fromInput.value;
                    persist();
                });

                const plotInput = r.createEl('input', {
                    cls: 'character-role-history-input character-role-history-plotline',
                    type: 'text',
                    attr: { placeholder: 'Plotline' },
                });
                plotInput.value = entry.plotline || '';
                plotInput.addEventListener('input', () => {
                    entry.plotline = plotInput.value;
                    persist();
                });

                const bookInput = r.createEl('input', {
                    cls: 'character-role-history-input character-role-history-book',
                    type: 'text',
                    attr: { placeholder: 'Book label' },
                });
                bookInput.value = entry.book || '';
                bookInput.addEventListener('input', () => {
                    entry.book = bookInput.value;
                    persist();
                });

                const removeBtn = r.createEl('button', {
                    cls: 'character-role-history-remove',
                    text: '×',
                    attr: { title: 'Remove this entry', type: 'button' },
                });
                removeBtn.addEventListener('click', () => {
                    (draft.roles || []).splice(idx, 1);
                    persist();
                    renderRows();
                });
            });

            if (!entries.length) {
                list.createDiv({
                    cls: 'character-role-history-empty',
                    text: 'No role history entries yet.',
                });
            }
        };

        const addBtn = container.createEl('button', {
            cls: 'character-role-history-add',
            text: '+ add role entry',
            attr: { type: 'button' },
        });
        addBtn.addEventListener('click', () => {
            if (!draft.roles) draft.roles = [];
            draft.roles.push({ role: '' });
            renderRows();
            // Focus the role input on the new last row
            const inputs = list.querySelectorAll('.character-role-history-role');
            const last = inputs[inputs.length - 1] as HTMLInputElement | undefined;
            last?.focus();
        });

        renderRows();
    }

    private renderRelationsField(row: HTMLElement, draft: Character, entityRelationships = false): void {
        const container = row.createDiv('character-tag-field relation-builder-field');
        const list = container.createDiv('character-tag-list relation-builder-list');
        const addRow = container.createDiv('character-tag-add-row relation-builder-add-row');

        const aliasMap = this.characterManager.buildAliasMap(this.plugin.settings.characterAliases);
        const resolveAlias = (n: string): string => aliasMap.get(n.toLowerCase()) || n;

        const fileCharacters = this.characterManager.getAllCharacters().map(c => c.name);
        const sceneCharacters = this.sceneManager.queryService.getAllCharacters();
        const mergedNames = Array.from(new Set([...fileCharacters, ...sceneCharacters].map(resolveAlias)))
            .filter(n => n !== draft.name)
            .sort((a, b) => a.toLowerCase().localeCompare(b.toLowerCase()));
        const relationEntities = this.relationshipService.getEntities()
            .filter(entity => entity.filePath !== draft.filePath
                && (entityRelationships ? entity.type !== 'character' : entity.type === 'character'));
        const targetLabels = this.relationshipService.getDisplayLabels(relationEntities);

        const relations: CharacterRelation[] = normalizeCharacterRelations(draft.relations)
            .filter(relation => this.isEntityRelationship(relation) === entityRelationships);
        const commitRelations = (changedRelation?: CharacterRelation) => {
            const latest = normalizeCharacterRelations(draft.relations);
            const preserved = latest.filter(relation => this.isEntityRelationship(relation) !== entityRelationships);
            draft.relations = normalizeCharacterRelations([...preserved, ...relations]);
            const isComplete = !changedRelation || (
                !!changedRelation.type.trim()
                && changedRelation.type !== NEW_CUSTOM_TYPE_VALUE
                && !!(changedRelation.targetId || changedRelation.target.trim())
            );
            if (isComplete) this.scheduleSave(draft);
        };
        const targetSuggests: InlineSuggest[] = [];
        const NEW_CUSTOM_TYPE_VALUE = '__custom_new__';

        const getCustomRelationOptions = (): Array<{ type: string; label: string; category: CharacterRelationCategory }> => {
            const options = new Map<string, { type: string; label: string; category: CharacterRelationCategory }>();
            for (const option of this.plugin.settings.characterCustomRelationTypes || []) {
                if (option.type.trim()) options.set(option.type, option);
            }
            for (const character of this.characterManager.getAllCharacters()) {
                for (const relation of normalizeCharacterRelations(character.relations)) {
                    const isBuiltIn = RELATION_CATEGORIES.some(category => RELATION_TYPES_BY_CATEGORY[category.value].includes(relation.type));
                    if (!isBuiltIn && relation.type !== NEW_CUSTOM_TYPE_VALUE && !options.has(relation.type)) {
                        options.set(relation.type, {
                            type: relation.type,
                            label: relation.type,
                            category: relation.category,
                        });
                    }
                }
            }
            return Array.from(options.values()).sort((a, b) => a.label.localeCompare(b.label));
        };

        const rememberCustomRelationType = (type: string, label: string, category: CharacterRelationCategory): void => {
            const normalized = type.trim().toLowerCase().replace(/\s+/g, '-');
            if (!normalized || normalized === NEW_CUSTOM_TYPE_VALUE) return;
            const options = this.plugin.settings.characterCustomRelationTypes || [];
            const existing = options.find(option => option.type === normalized);
            if (existing) {
                existing.label = label.trim() || existing.label;
                existing.category = category;
            } else {
                options.push({ type: normalized, label: label.trim() || normalized, category });
            }
            this.plugin.settings.characterCustomRelationTypes = options;
            void this.plugin.saveSettings();
        };

        const inferCategoryFromType = (type: string): CharacterRelationCategory => {
            for (const category of RELATION_CATEGORIES) {
                const options = RELATION_TYPES_BY_CATEGORY[category.value];
                if (options.includes(type)) return category.value;
            }
            return 'custom';
        };

        const buildTypeOptions = (select: HTMLSelectElement, currentType?: string) => {
            select.empty();
            for (const category of RELATION_CATEGORIES) {
                const types = RELATION_TYPES_BY_CATEGORY[category.value];
                if (types.length === 0) continue;
                // createEl helpers (obsidianmd/prefer-create-el)
                const group = select.createEl('optgroup', { attr: { label: category.label } });
                for (const type of types) {
                    const opt = group.createEl('option', { text: type, value: type });
                    if (currentType === type) opt.selected = true;
                }
            }

            const customGroup = select.createEl('optgroup', { attr: { label: 'Custom' } });
            const customOptions = getCustomRelationOptions();
            if (currentType && !customOptions.some(option => option.type === currentType)) {
                customOptions.push({ type: currentType, label: currentType, category: 'custom' });
            }
            for (const option of customOptions) {
                const opt = customGroup.createEl('option', { text: option.label, value: option.type });
                if (currentType === option.type) opt.selected = true;
            }
            customGroup.createEl('option', { text: 'New', value: NEW_CUSTOM_TYPE_VALUE });

            if (!select.value) {
                const fallback = RELATION_TYPES_BY_CATEGORY.family[0] || 'sibling';
                select.value = fallback;
            }
        };

        let dragIndex: number | null = null;

        const renderRows = () => {
            for (const suggest of targetSuggests) suggest.destroy();
            targetSuggests.length = 0;
            list.empty();

            for (let index = 0; index < relations.length; index++) {
                const relation = relations[index];
                const relRow = list.createDiv('character-field-row relation-builder-item');
                relRow.draggable = false;
                const inlineRow = relRow.createDiv('relation-builder-inline-row');
                const typeControls = inlineRow.createDiv('relation-builder-type-controls');
                const typeSelect = typeControls.createEl('select', { cls: 'character-field-input dropdown relation-builder-type' });
                buildTypeOptions(typeSelect, relation.type);
                const customTypeInput = typeControls.createEl('input', {
                    cls: 'character-field-input relation-builder-type relation-builder-custom-input',
                    type: 'text',
                    attr: { placeholder: 'Custom relation type (e.g. Bodyguard)' },
                });
                applyStaticStyleClasses(customTypeInput, [{ property: "display", className: "sl-generated-style-display-none" }]);
                const inverseTypeInput = typeControls.createEl('input', {
                    cls: 'character-field-input relation-builder-inverse-input',
                    type: 'text',
                    attr: { placeholder: 'Inverse type (optional)' },
                });
                inverseTypeInput.value = relation.inverseType || '';
                applyStaticStyleClasses(inverseTypeInput, [{ property: "display", className: "sl-generated-style-display-none" }]);
                // Issue #233 discussion — when defining a custom relation type,
                // let the user assign it to an existing category (e.g. "mate"
                // under "romantic") so the Character Map view groups it
                // correctly. Defaults to 'custom' to preserve old behaviour.
                const customCategorySelect = typeControls.createEl('select', {
                    cls: 'character-field-input dropdown relation-builder-custom-category',
                });
                applyStaticStyleClasses(customCategorySelect, [{ property: "display", className: "sl-generated-style-display-none" }]);
                for (const category of RELATION_CATEGORIES) {
                    const opt = customCategorySelect.createEl('option', {
                        text: category.label,
                        value: category.value,
                    });
                    if (relation.category === category.value) opt.selected = true;
                }
                const dragHandle = inlineRow.createDiv('relation-builder-drag-handle');
                dragHandle.draggable = true;
                dragHandle.ariaLabel = 'Drag to reorder relation';
                dragHandle.title = 'Drag to reorder';
                obsidian.setIcon(dragHandle, 'ellipsis-vertical');

                const targetInput = inlineRow.createEl('input', {
                    cls: 'character-field-input relation-builder-target',
                    type: 'text',
                    attr: { placeholder: entityRelationships ? 'Search Codex entities' : 'Search characters' },
                });
                const selectedEntity = relation.targetId
                    ? this.relationshipService.getTarget(relation)
                    : relationEntities.filter(entity => entity.type === 'character' && entity.name.toLowerCase() === relation.target.toLowerCase()).length === 1
                        ? relationEntities.find(entity => entity.type === 'character' && entity.name.toLowerCase() === relation.target.toLowerCase())
                        : undefined;
                let selectedTargetLabel = selectedEntity
                    ? targetLabels.get(selectedEntity.filePath) || selectedEntity.name
                    : relation.target ? `${relation.target} (unresolved)` : '';
                targetInput.value = selectedTargetLabel;
                targetSuggests.push(new InlineSuggest({
                    inputEl: targetInput,
                    getSuggestions: () => relationEntities.map(entity => entity.filePath),
                    getDisplayLabel: filePath => targetLabels.get(filePath) || filePath,
                    placeholder: entityRelationships ? 'Search Codex entities' : 'Search characters',
                    allowNew: false,
                    minChars: 1,
                    maxVisible: 40,
                    onSelect: value => {
                        const selected = relationEntities.find(entity => entity.filePath === value || targetLabels.get(entity.filePath) === value);
                        if (!selected) {
                            targetInput.value = selectedTargetLabel;
                            return;
                        }
                        const label = targetLabels.get(selected.filePath) || selected.name;
                        if (relation.targetId === selected.entityId && relation.targetType === selected.type) {
                            selectedTargetLabel = label;
                            targetInput.value = label;
                            return;
                        }
                        targetInput.value = label;
                        this._lastSaveTime = Date.now();
                        void this.relationshipService.setTarget(draft, relation, selected).then(() => {
                            selectedTargetLabel = label;
                            commitRelations(relation);
                        }).catch(error => {
                            targetInput.value = selectedTargetLabel;
                            console.error('StoryLine: failed to select relationship target', error);
                        });
                    },
                    onDismiss: () => { targetInput.value = selectedTargetLabel; },
                }));

                const removeBtn = inlineRow.createEl('button', { cls: 'character-custom-remove relation-builder-remove', text: '×', attr: { title: 'Remove relation' } });

                const relationOptions = relRow.createDiv('relation-builder-options');
                const twoWayLabel = relationOptions.createEl('label', {
                    cls: 'relation-builder-two-way',
                    attr: { title: 'Also create the reverse relationship' },
                });
                const twoWayCheckbox = twoWayLabel.createEl('input', { type: 'checkbox' });
                twoWayCheckbox.checked = relation.twoWay !== false;
                twoWayLabel.createSpan({ text: 'Two-way relationship' });

                const setCustomMode = (enabled: boolean, focus = false) => {
                    applyStaticStyleClasses(typeSelect, [], { display: enabled ? 'none' : '' });
                    applyStaticStyleClasses(customTypeInput, [], { display: enabled ? '' : 'none' });
                    applyStaticStyleClasses(inverseTypeInput, [], { display: enabled ? '' : 'none' });
                    applyStaticStyleClasses(customCategorySelect, [], { display: enabled && !entityRelationships ? '' : 'none' });
                    if (enabled) {
                        const savedCustomType = getCustomRelationOptions().find(option => option.type === relation.type);
                        customTypeInput.value = relation.type && relation.type !== NEW_CUSTOM_TYPE_VALUE
                            ? (savedCustomType?.label || relation.type)
                            : '';
                        // Reflect the current category in the dropdown
                        customCategorySelect.value = relation.category || 'custom';
                        if (focus) customTypeInput.focus();
                    }
                };

                const isBuiltInRelationType = RELATION_CATEGORIES.some(c => RELATION_TYPES_BY_CATEGORY[c.value].includes(relation.type));
                const shouldStartCustomMode = entityRelationships || !isBuiltInRelationType || relation.category === 'custom' || relation.type === NEW_CUSTOM_TYPE_VALUE || !RELATION_CATEGORIES.some(c => c.value === relation.category);
                setCustomMode(shouldStartCustomMode);

                typeSelect.addEventListener('change', () => {
                    let selected = typeSelect.value;
                    if (selected === NEW_CUSTOM_TYPE_VALUE) {
                        relation.category = 'custom';
                        relation.type = NEW_CUSTOM_TYPE_VALUE;
                        setCustomMode(true, true);
                        return;
                    }
                    relation.type = selected;
                    delete relation.inverseType;
                    const savedCustomType = getCustomRelationOptions().find(option => option.type === selected);
                    relation.category = savedCustomType?.category || inferCategoryFromType(relation.type);
                    commitRelations(relation);
                    setCustomMode(false);
                });

                customCategorySelect.addEventListener('change', () => {
                    relation.category = customCategorySelect.value as CharacterRelationCategory;
                    commitRelations(relation);
                });

                customTypeInput.addEventListener('input', () => {
                    const cleaned = customTypeInput.value.trim().toLowerCase().replace(/\s+/g, '-');
                    if (!cleaned) {
                        relation.type = NEW_CUSTOM_TYPE_VALUE;
                        relation.category = 'custom';
                        commitRelations(relation);
                        return;
                    }
                    relation.type = cleaned;
                    // Issue #233 discussion — keep the user-chosen category
                    // (from customCategorySelect) instead of forcing 'custom'.
                    relation.category = entityRelationships
                        ? relation.category || 'custom'
                        : (customCategorySelect.value as CharacterRelationCategory) || 'custom';
                    commitRelations(relation);
                });

                customTypeInput.addEventListener('blur', () => {
                    if (relation.type !== NEW_CUSTOM_TYPE_VALUE) {
                        rememberCustomRelationType(relation.type, customTypeInput.value, relation.category);
                    }
                });

                inverseTypeInput.addEventListener('input', () => {
                    const cleaned = inverseTypeInput.value.trim().toLowerCase().replace(/\s+/g, '-');
                    if (cleaned) relation.inverseType = cleaned;
                    else delete relation.inverseType;
                    commitRelations(relation);
                });

                inverseTypeInput.addEventListener('blur', () => {
                    inverseTypeInput.value = relation.inverseType || '';
                });

                twoWayCheckbox.addEventListener('change', () => {
                    if (twoWayCheckbox.checked) {
                        delete relation.twoWay;
                    } else {
                        relation.twoWay = false;
                    }
                    commitRelations(relation);
                });

                removeBtn.addEventListener('click', () => {
                    relations.splice(index, 1);
                    commitRelations();
                    renderRows();
                });

                dragHandle.addEventListener('dragstart', (event) => {
                    dragIndex = index;
                    relRow.addClass('relation-builder-dragging');
                    event.dataTransfer?.setData('text/plain', String(index));
                    if (event.dataTransfer) event.dataTransfer.effectAllowed = 'move';
                });

                relRow.addEventListener('dragover', (event) => {
                    event.preventDefault();
                    if (dragIndex === null || dragIndex === index) return;
                    relRow.addClass('relation-builder-drag-over');
                    if (event.dataTransfer) event.dataTransfer.dropEffect = 'move';
                });

                relRow.addEventListener('dragleave', () => {
                    relRow.removeClass('relation-builder-drag-over');
                });

                relRow.addEventListener('drop', (event) => {
                    event.preventDefault();
                    relRow.removeClass('relation-builder-drag-over');
                    if (dragIndex === null || dragIndex === index) return;

                    const [moved] = relations.splice(dragIndex, 1);
                    const insertIndex = dragIndex < index ? index - 1 : index;
                    relations.splice(insertIndex, 0, moved);
                    commitRelations();
                    renderRows();
                });

                relRow.addEventListener('dragend', () => {
                    dragIndex = null;
                    list.querySelectorAll('.relation-builder-drag-over').forEach(el => el.removeClass('relation-builder-drag-over'));
                    list.querySelectorAll('.relation-builder-dragging').forEach(el => el.removeClass('relation-builder-dragging'));
                });
            }
        };

        const addBtn = addRow.createEl('button', {
            cls: 'character-custom-add-btn',
            text: entityRelationships ? 'Add entity relationship' : '+ add relation',
        });
        addBtn.addEventListener('click', () => {
            if (entityRelationships) {
                relations.push({ category: 'custom', type: '', target: '' });
                renderRows();
                const typeInputs = list.querySelectorAll<HTMLInputElement>('.relation-builder-custom-input');
                typeInputs[typeInputs.length - 1]?.focus();
                return;
            }
            const existing = addRow.querySelector('.relation-builder-add-picker') as HTMLSelectElement | null;
            if (existing) {
                const existingPicker = existing as HTMLSelectElement & { showPicker?: () => void };
                if (typeof existingPicker.showPicker === 'function') {
                    existingPicker.showPicker();
                } else {
                    existing.focus();
                    existing.click();
                }
                return;
            }

            applyStaticStyleClasses(addBtn, [{ property: "display", className: "sl-generated-style-display-none" }]);
            const tempSelect = addRow.createEl('select', { cls: 'character-field-input dropdown relation-builder-add-type relation-builder-add-picker' });
            tempSelect.createEl('option', { value: '', text: 'Choose relation type…' });
            buildTypeOptions(tempSelect);
            tempSelect.value = '';

            const cleanup = () => {
                if (tempSelect.parentElement) tempSelect.remove();
                applyStaticStyleClasses(addBtn, [], { display: '' });
            };

            tempSelect.addEventListener('change', () => {
                const selectedType = tempSelect.value;
                if (!selectedType) {
                    cleanup();
                    return;
                }
                const isNewCustomType = selectedType === NEW_CUSTOM_TYPE_VALUE;
                relations.push({
                    category: isNewCustomType ? 'custom' : inferCategoryFromType(selectedType),
                    type: selectedType,
                    target: '',
                });
                if (!isNewCustomType) {
                    commitRelations(relations[relations.length - 1]);
                }
                cleanup();
                renderRows();
                if (isNewCustomType) {
                    const typeInputs = list.querySelectorAll<HTMLInputElement>('.relation-builder-custom-input');
                    typeInputs[typeInputs.length - 1]?.focus();
                }
            });

            tempSelect.addEventListener('blur', () => {
                // Delay to allow change to fire first when selecting an option
                window.setTimeout(() => cleanup(), 50);
            });

            const picker = tempSelect as HTMLSelectElement & { showPicker?: () => void };
            if (typeof picker.showPicker === 'function') {
                picker.showPicker();
            } else {
                tempSelect.focus();
                tempSelect.click();
            }
        });

        renderRows();
        if (!entityRelationships) this.renderRelationHistoryEditor(container, draft, mergedNames, resolveAlias);
    }

    private renderRelationHistoryEditor(
        parent: HTMLElement,
        draft: Character,
        mergedNames: string[],
        resolveAlias: (name: string) => string,
    ): void {
        const container = parent.createDiv('relation-history-editor');
        const header = container.createDiv('relation-history-header');
        header.createSpan({ cls: 'relation-history-title', text: 'Relationship history (optional)' });
        header.createSpan({
            cls: 'relation-history-hint',
            text: 'Record each relationship period without changing current relations.',
        });

        const list = container.createDiv('relation-history-list');
        const entries: RelationHistoryEntry[] = [...(draft.relationHistory || [])];
        const sceneOptions = this.sceneManager.getAllScenes()
            .filter(scene => !scene.inactive)
            .sort((a, b) => {
                const sequenceA = a.sequence ?? Number.MAX_SAFE_INTEGER;
                const sequenceB = b.sequence ?? Number.MAX_SAFE_INTEGER;
                return sequenceA - sequenceB || a.title.localeCompare(b.title);
            });

        const persist = () => {
            draft.relationHistory = normalizeRelationHistory(entries);
            this.scheduleSave(draft);
        };

        const renderRows = () => {
            list.empty();
            entries.forEach((entry, index) => {
                const row = list.createDiv('relation-history-entry');
                const primaryRow = row.createDiv('relation-history-primary-row');
                const typeSelect = primaryRow.createEl('select', {
                    cls: 'relation-history-input relation-history-type',
                    attr: { 'aria-label': 'Role' },
                });
                typeSelect.createEl('option', { text: 'Select role', value: '' });
                for (const category of RELATION_CATEGORIES) {
                    for (const type of RELATION_TYPES_BY_CATEGORY[category.value]) {
                        const option = typeSelect.createEl('option', { text: type, value: type });
                        if (entry.type === type) option.selected = true;
                    }
                }
                if (entry.type && !Object.values(RELATION_TYPES_BY_CATEGORY).some(types => types.includes(entry.type))) {
                    typeSelect.createEl('option', { text: entry.type, value: entry.type, attr: { selected: 'true' } });
                }

                const categorySelect = primaryRow.createEl('select', { cls: 'relation-history-input relation-history-category' });
                for (const category of RELATION_CATEGORIES) {
                    const option = categorySelect.createEl('option', { text: category.label, value: category.value });
                    if (entry.category === category.value) option.selected = true;
                }

                const targetSelect = primaryRow.createEl('select', { cls: 'relation-history-input relation-history-target' });
                targetSelect.createEl('option', { value: '', text: 'Select character' });
                for (const name of mergedNames) {
                    const option = targetSelect.createEl('option', { value: name, text: name });
                    if (name === entry.target) option.selected = true;
                }
                if (entry.target && !mergedNames.includes(entry.target)) {
                    targetSelect.createEl('option', { value: entry.target, text: entry.target, attr: { selected: 'true' } });
                }

                const twoWayLabel = primaryRow.createEl('label', { cls: 'relation-history-two-way', attr: { title: 'Also create the reverse relationship if this history entry is applied later' } });
                const twoWayCheckbox = twoWayLabel.createEl('input', { type: 'checkbox' });
                twoWayCheckbox.checked = entry.twoWay !== false;
                twoWayLabel.createSpan({ text: 'Two-way' });

                const removeBtn = primaryRow.createEl('button', {
                    cls: 'relation-history-remove relation-builder-remove',
                    text: '×',
                    attr: { title: 'Remove history entry', type: 'button' },
                });

                const anchorRow = row.createDiv('relation-history-anchor-row');
                const anchorMode = anchorRow.createEl('select', { cls: 'relation-history-input relation-history-anchor-mode' });
                anchorMode.createEl('option', { text: 'Scene range', value: 'scene' });
                anchorMode.createEl('option', { text: 'Date/time range', value: 'date' });
                anchorMode.value = entry.anchorMode || 'scene';

                const createSceneField = (currentValue: string | undefined, label: string) => {
                    const wrap = anchorRow.createDiv('relation-history-scene-field');
                    const select = wrap.createEl('select', {
                        cls: 'relation-history-input relation-history-scene',
                        attr: { 'aria-label': label },
                    });
                    select.createEl('option', { text: label, value: '' });
                    const current = currentValue || '';
                    let matched = !current;
                    for (const scene of sceneOptions) {
                        const link = `[[${scene.title}]]`;
                        const option = select.createEl('option', {
                            text: scene.sequence == null ? scene.title : `${scene.sequence}. ${scene.title}`,
                            value: link,
                        });
                        if (current === link || current === scene.title) {
                            option.selected = true;
                            matched = true;
                        }
                    }
                    const customValue = '__custom_scene__';
                    select.createEl('option', { text: 'Custom scene...', value: customValue });
                    const customInput = wrap.createEl('input', {
                        cls: 'relation-history-input relation-history-scene-custom',
                        type: 'text',
                        attr: { placeholder: 'Enter scene or [[wikilink]]', 'aria-label': `${label} custom value` },
                    });
                    customInput.value = matched ? '' : current;
                    if (!matched && current) select.value = customValue;
                    customInput.hidden = matched || !current;
                    return { wrap, select, customInput, customValue };
                };

                const fromSceneField = createSceneField(entry.fromScene, 'From scene');
                const toSceneField = createSceneField(entry.toScene, 'To scene');

                const fromDate = anchorRow.createEl('input', {
                    cls: 'relation-history-input relation-history-date',
                    type: 'datetime-local',
                    attr: { title: 'From date and time', 'aria-label': 'From date and time' },
                });
                fromDate.value = entry.fromDate || '';
                const toDate = anchorRow.createEl('input', {
                    cls: 'relation-history-input relation-history-date',
                    type: 'datetime-local',
                    attr: { title: 'To date and time', 'aria-label': 'To date and time' },
                });
                toDate.value = entry.toDate || '';

                const updateSceneFields = () => {
                    const sceneMode = anchorMode.value === 'scene';
                    fromSceneField.wrap.hidden = !sceneMode;
                    toSceneField.wrap.hidden = !sceneMode;
                    fromDate.hidden = sceneMode;
                    toDate.hidden = sceneMode;
                };
                updateSceneFields();

                typeSelect.addEventListener('change', () => {
                    entry.type = typeSelect.value;
                    persist();
                });
                categorySelect.addEventListener('change', () => {
                    entry.category = categorySelect.value as CharacterRelationCategory;
                    persist();
                });
                targetSelect.addEventListener('change', () => {
                    entry.target = resolveAlias(targetSelect.value);
                    persist();
                });
                twoWayCheckbox.addEventListener('change', () => {
                    if (twoWayCheckbox.checked) delete entry.twoWay;
                    else entry.twoWay = false;
                    persist();
                });
                anchorMode.addEventListener('change', () => {
                    entry.anchorMode = anchorMode.value === 'date' ? 'date' : 'scene';
                    updateSceneFields();
                    persist();
                });
                const bindSceneField = (field: ReturnType<typeof createSceneField>, key: 'fromScene' | 'toScene') => {
                    field.select.addEventListener('change', () => {
                        const isCustom = field.select.value === field.customValue;
                        field.customInput.hidden = !isCustom;
                        if (isCustom) {
                            field.customInput.focus();
                            draft.relationHistory = entries;
                            entry[key] = field.customInput.value;
                        } else {
                            entry[key] = field.select.value;
                        }
                        persist();
                    });
                    field.customInput.addEventListener('input', () => {
                        entry[key] = field.customInput.value;
                        persist();
                    });
                };
                bindSceneField(fromSceneField, 'fromScene');
                bindSceneField(toSceneField, 'toScene');
                fromDate.addEventListener('change', () => { entry.fromDate = fromDate.value; persist(); });
                toDate.addEventListener('change', () => { entry.toDate = toDate.value; persist(); });
                removeBtn.addEventListener('click', () => {
                    entries.splice(index, 1);
                    persist();
                    renderRows();
                });
            });

            if (!entries.length) {
                list.createDiv({ cls: 'relation-history-empty', text: 'No relationship history entries yet.' });
            }
        };

        const addBtn = container.createEl('button', {
            cls: 'relation-history-add',
            text: '+ add period',
            attr: { type: 'button' },
        });
        addBtn.addEventListener('click', () => {
            entries.push({
                id: `relation-history-${Date.now()}-${Math.random().toString(36).slice(2)}`,
                category: 'custom',
                type: '',
                target: '',
                anchorMode: 'scene',
            });
            renderRows();
            const inputs = list.querySelectorAll('.relation-history-type');
            (inputs[inputs.length - 1] as HTMLSelectElement | undefined)?.focus();
        });

        renderRows();
    }

    private renderCustomFields(parent: HTMLElement, draft: Character): void {
        const section = parent.createDiv('character-section');
        const title = 'Custom Fields';
        const isCollapsed = this.isSectionCollapsed(title);

        const sectionHeader = section.createDiv('character-section-header');
        const chevron = sectionHeader.createSpan('character-section-chevron');
        obsidian.setIcon(chevron, isCollapsed ? 'chevron-right' : 'chevron-down');
        const icon = sectionHeader.createSpan('character-section-icon');
        obsidian.setIcon(icon, 'plus-circle');
        sectionHeader.createSpan({ text: title });

        const sectionBody = section.createDiv('character-section-body');
        if (isCollapsed) applyStaticStyleClasses(sectionBody, [{ property: "display", className: "sl-generated-style-display-none" }]);

        sectionHeader.addEventListener('click', () => {
            if (!this.toggleSection(title)) {
                applyStaticStyleClasses(sectionBody, [], { display: '' });
                obsidian.setIcon(chevron, 'chevron-down');
            } else {
                applyStaticStyleClasses(sectionBody, [{ property: "display", className: "sl-generated-style-display-none" }]);
                obsidian.setIcon(chevron, 'chevron-right');
            }
        });

        const renderAllCustomFields = () => {
            sectionBody.empty();
            const custom = draft.custom || {};

            for (const [key, val] of Object.entries(custom)) {
                // Skip composite keys belonging to user-defined custom sections (#120)
                if (isCustomSectionKey(key)) continue;
                const row = sectionBody.createDiv('character-field-row character-custom-row');
                const keyInput = row.createEl('input', {
                    cls: 'character-field-input character-custom-key',
                    type: 'text',
                    attr: { placeholder: 'Field name' },
                });
                keyInput.value = key;

                const valInput = row.createEl('input', {
                    cls: 'character-field-input character-custom-value',
                    type: 'text',
                    attr: { placeholder: 'Value' },
                });
                valInput.value = String(val);

                const removeBtn = row.createEl('button', { cls: 'character-custom-remove', attr: { title: 'Remove field' } });
                obsidian.setIcon(removeBtn, 'x');

                keyInput.addEventListener('change', () => {
                    delete draft.custom![key];
                    const newKey = keyInput.value.trim();
                    if (newKey) {
                        draft.custom![newKey] = valInput.value;
                    }
                    this.scheduleSave(draft);
                });

                valInput.addEventListener('input', () => {
                    const k = keyInput.value.trim();
                    if (k) {
                        draft.custom![k] = valInput.value;
                        this.scheduleSave(draft);
                    }
                });

                removeBtn.addEventListener('click', () => {
                    delete draft.custom![key];
                    row.remove();
                    this.scheduleSave(draft);
                });
            }

            // Add button
            const addRow = sectionBody.createDiv('character-custom-add-row');
            const addBtn = addRow.createEl('button', { cls: 'character-custom-add-btn', text: '+ add field' });
            addBtn.addEventListener('click', () => {
                if (!draft.custom) draft.custom = {};
                const n = Object.keys(draft.custom).length + 1;
                let newKey = `field_${n}`;
                while (draft.custom[newKey]) newKey = `field_${n}_${Date.now()}`;
                draft.custom[newKey] = '';
                renderAllCustomFields();
            });
        };

        renderAllCustomFields();
    }

    // ── User-defined custom sections (#120) ────────────

    /**
     * Build the {@link CustomSectionsHost} used to interleave user-defined
     * custom sections with the built-in `CHARACTER_CATEGORIES` in the detail
     * form. The host is rebuilt per-render so it always reflects the latest
     * settings array reference.
     */
    private buildCustomSectionsHost(draft: Character): CustomSectionsHost<Character> {
        if (!this.plugin.settings.characterCustomSections) {
            this.plugin.settings.characterCustomSections = [];
        }
        // Settings store the loose JSON shape; CustomSectionsHost expects
        // the narrower CustomSection[]. Cast at the boundary — the field
        // renderers normalise unknown `type` values via `normalizeField()`.
        const sections = this.plugin.settings.characterCustomSections as unknown as CustomSection[];
        return {
            app: this.app,
            draft,
            sections,
            builtinSectionCount: CHARACTER_CATEGORIES.length,
            collapsedSections: this.collapsedSections,
            isSectionCollapsed: (key) => this.isSectionCollapsed(key),
            toggleSection: (key) => { this.toggleSection(key); },
            collapseKeyPrefix: 'character',
            cssPrefix: 'character',
            scheduleSave: (d) => this.scheduleSave(d),
            persistSections: () => { void this.plugin.saveSettings(); },
            requestRerender: () => {
                if (this.rootContainer) this.renderView(this.rootContainer);
            },
        };
    }

    // ── Image gallery carousel ─────────────────────────

    private renderGallery(container: HTMLElement, draft: Character): void {
        const MAX_GALLERY = 10;
        const SECTION_KEY = '__Gallery';

        const wrapper = container.createDiv('character-gallery');

        const gallery = draft.gallery ?? [];

        // Collapsible header with add button
        const isCollapsed = this.isSectionCollapsed(SECTION_KEY);
        const header = wrapper.createDiv('character-gallery-header');
        const chevron = header.createSpan('character-section-chevron');
        obsidian.setIcon(chevron, isCollapsed ? 'chevron-right' : 'chevron-down');
        header.createEl('h4', { text: 'Gallery' });

        // Add button in header (like section add-field buttons)
        if (gallery.length < MAX_GALLERY) {
            const addBtn = header.createEl('button', {
                cls: 'character-section-add-field-btn',
                attr: { title: `Add image (${gallery.length}/${MAX_GALLERY})`, 'aria-label': 'Add gallery image' }
            });
            obsidian.setIcon(addBtn, 'plus');
            addBtn.addEventListener('click', (e) => {
                e.stopPropagation();
                this.pickImage().then(async (picked) => {
                    if (picked && picked !== '') {
                        gallery.push({ path: picked, caption: '' });
                        draft.gallery = [...gallery];
                        await this.characterManager.saveCharacter(draft);
                        // Re-render entire gallery section
                        wrapper.empty();
                        container.removeChild(wrapper);
                        this.renderGallery(container, draft);
                        // Move gallery before scene panel
                        const scenePanel = container.querySelector('.character-side-stats');
                        if (scenePanel) {
                            const galleryEl = container.querySelector('.character-gallery');
                            if (galleryEl) container.insertBefore(galleryEl, scenePanel);
                        }
                    }
                });
            });
        }

        const body = wrapper.createDiv('character-gallery-body');
        if (isCollapsed) applyStaticStyleClasses(body, [{ property: "display", className: "sl-generated-style-display-none" }]);

        header.addEventListener('click', (e) => {
            if ((e.target as HTMLElement).closest('.character-section-add-field-btn')) return;
            if (!this.toggleSection(SECTION_KEY)) {
                applyStaticStyleClasses(body, [], { display: '' });
                obsidian.setIcon(chevron, 'chevron-down');
            } else {
                applyStaticStyleClasses(body, [{ property: "display", className: "sl-generated-style-display-none" }]);
                obsidian.setIcon(chevron, 'chevron-right');
            }
        });

        // Active (large) image display
        const viewer = body.createDiv('character-gallery-viewer');
        const captionEl = body.createDiv('character-gallery-caption');
        let activeIndex = gallery.length > 0 ? 0 : -1;

        const renderViewer = () => {
            viewer.empty();
            captionEl.empty();
            if (activeIndex >= 0 && activeIndex < gallery.length) {
                const entry = gallery[activeIndex];
                const src = resolveImagePath(this.app, entry.path, this.sceneManager.getSceneFolder());
                if (src) {
                    const img = viewer.createEl('img', {
                        cls: 'character-gallery-img',
                        attr: { src, alt: entry.caption || 'Gallery image' }
                    });
                    applyStaticStyleClasses(img, [{ property: "cursor", className: "sl-generated-style-cursor-pointer" }]);
                    img.addEventListener('click', () => {
                        const galleryWidth = wrapper.offsetWidth;
                        this.openGalleryLightbox(gallery, activeIndex, galleryWidth);
                    });
                    img.onerror = () => {
                        img.remove();
                        const ph = viewer.createDiv('character-gallery-placeholder');
                        obsidian.setIcon(ph, 'image-off');
                    };
                } else {
                    const ph = viewer.createDiv('character-gallery-placeholder');
                    obsidian.setIcon(ph, 'image-off');
                }

                // Editable caption
                const captionInput = captionEl.createEl('input', {
                    cls: 'character-gallery-caption-input',
                    attr: { type: 'text', placeholder: 'Add caption\u2026', value: entry.caption || '' }
                });
                const idx = activeIndex;
                captionInput.addEventListener('input', () => {
                    gallery[idx].caption = captionInput.value;
                    draft.gallery = gallery.length ? [...gallery] : undefined;
                    this.scheduleSave(draft);
                });

                // Remove button for active image
                const removeBtn = captionEl.createEl('button', {
                    cls: 'character-gallery-remove-btn',
                    attr: { title: 'Remove this image' }
                });
                obsidian.setIcon(removeBtn, 'x');
                removeBtn.addEventListener('click', () => {
                    gallery.splice(idx, 1);
                    draft.gallery = gallery.length ? [...gallery] : undefined;
                    this.scheduleSave(draft);
                    activeIndex = gallery.length > 0 ? Math.min(idx, gallery.length - 1) : -1;
                    renderViewer();
                    renderThumbs();
                });
            } else {
                const ph = viewer.createDiv('character-gallery-empty');
                ph.textContent = 'No images yet';
            }
        };

        // Navigation row: prev | thumbs | next
        const nav = body.createDiv('character-gallery-nav');
        const prevBtn = nav.createEl('button', { cls: 'character-gallery-arrow', attr: { title: 'Previous' } });
        obsidian.setIcon(prevBtn, 'chevron-left');
        prevBtn.addEventListener('click', () => {
            if (gallery.length === 0) return;
            activeIndex = (activeIndex - 1 + gallery.length) % gallery.length;
            renderViewer();
            renderThumbs();
        });

        const thumbStrip = nav.createDiv('character-gallery-thumbs');

        const nextBtn = nav.createEl('button', { cls: 'character-gallery-arrow', attr: { title: 'Next' } });
        obsidian.setIcon(nextBtn, 'chevron-right');
        nextBtn.addEventListener('click', () => {
            if (gallery.length === 0) return;
            activeIndex = (activeIndex + 1) % gallery.length;
            renderViewer();
            renderThumbs();
        });

        // Thumbnail strip
        const renderThumbs = () => {
            thumbStrip.empty();
            for (let i = 0; i < gallery.length; i++) {
                const thumb = thumbStrip.createDiv({
                    cls: `character-gallery-thumb${i === activeIndex ? ' active' : ''}`
                });
                const src = resolveImagePath(this.app, gallery[i].path, this.sceneManager.getSceneFolder());
                if (src) {
                    const timg = thumb.createEl('img', { attr: { src } });
                    timg.onerror = () => {
                        timg.remove();
                        obsidian.setIcon(thumb, 'image-off');
                    };
                } else {
                    obsidian.setIcon(thumb, 'image-off');
                }
                const idx = i;
                thumb.addEventListener('click', () => {
                    activeIndex = idx;
                    renderViewer();
                    renderThumbs();
                });
            }
        };

        renderViewer();
        renderThumbs();
    }

    // ── Scene side panel ───────────────────────────────

    private renderScenePanel(container: HTMLElement, characterName: string): void {
        const scenes = this.sceneManager.queryService.getFilteredScenes(
            undefined,
            { field: 'sequence', direction: 'asc' }
        );

        // Build alias set for this character (full name + all aliases)
        const aliasMap = this.characterManager.buildAliasMap(this.plugin.settings.characterAliases);
        const charAliases = new Set<string>();
        charAliases.add(characterName.toLowerCase());
        for (const [alias, canonical] of aliasMap) {
            if (canonical.toLowerCase() === characterName.toLowerCase()) {
                charAliases.add(alias);
            }
        }

        const povScenes = scenes.filter(s => {
            const { isPov } = this.isCharInScene(s, charAliases);
            return isPov;
        });
        const presentScenes = scenes.filter(s => {
            const { isPov, isPresent } = this.isCharInScene(s, charAliases);
            return !isPov && isPresent;
        });
        const allCharScenes = [...povScenes, ...presentScenes];

        // Stats summary
        const statsBox = container.createDiv('character-side-stats');
        statsBox.createEl('h4', { text: 'Scene presence' });

        const statGrid = statsBox.createDiv('character-stat-grid');
        this.renderStat(statGrid, String(povScenes.length), 'POV');
        this.renderStat(statGrid, String(presentScenes.length), 'Supporting');
        this.renderStat(statGrid, String(allCharScenes.length), 'Total');

        // Plotgrid stat (patched async)
        const pgStatEl = statGrid.createDiv('character-stat-item');
        applyStaticStyleClasses(pgStatEl, [{ property: "display", className: "sl-generated-style-display-none" }]);
        const pgValEl = pgStatEl.createDiv({ cls: 'character-stat-value', text: '0' });

        // Writing progress
        const totalScenes = allCharScenes.length;
        const completedScenes = allCharScenes
            .filter(s => isWrittenLikeStatus(s.status))
            .length;

        if (totalScenes > 0) {
            const progressSection = container.createDiv('character-progress');
            progressSection.createEl('h4', { text: 'Writing progress' });
            const progressBar = progressSection.createDiv('character-progress-bar');
            const filled = progressBar.createDiv('character-progress-filled');
            const percent = Math.round((completedScenes / totalScenes) * 100);
            applyStaticStyleClasses(filled, [], { width: `${percent}%` });
            progressSection.createSpan({
                cls: 'character-progress-label',
                text: `${completedScenes} of ${totalScenes} scenes written (${percent}%)`
            });
        }

        // POV distribution
        if (scenes.length > 0) {
            const totalPovScenes = scenes.filter(s => s.pov).length;
            const charPovPercent = totalPovScenes > 0
                ? Math.round((povScenes.length / totalPovScenes) * 100)
                : 0;
            if (totalPovScenes > 0) {
                const distBox = container.createDiv('character-side-pov-dist');
                distBox.createEl('p', {
                    text: `${charPovPercent}% of all POV scenes`
                });
            }
        }

        // Scene list
        if (allCharScenes.length > 0) {
            const listSection = container.createDiv('character-side-scenes');
            listSection.createEl('h4', { text: 'Scenes' });
            for (const scene of allCharScenes) {
                const item = listSection.createDiv('character-side-scene-item');
                const isPov = scene.pov && charAliases.has(scene.pov.toLowerCase());

                // Use shared formatter so string acts (e.g. "1.1", "Prologue")
                // are shown verbatim and pure-numeric acts are zero-padded.
                const act = formatActChapterPrefix(scene.act, '??');
                const seq = scene.sequence !== undefined ? String(scene.sequence).padStart(2, '0') : '??';

                item.createSpan({ cls: 'scene-id', text: `[${act}-${seq}]` });
                item.createSpan({ cls: 'scene-title', text: ` ${scene.title}` });

                if (isPov) {
                    item.createSpan({ cls: 'character-pov-badge', text: 'POV' });
                }

                const statusCfg = resolveStatusCfg(scene.status || 'idea');
                const statusBadge = item.createSpan({
                    cls: 'scene-status-badge',
                    attr: { title: statusCfg.label }
                });
                obsidian.setIcon(statusBadge, statusCfg.icon);

                item.addEventListener('click', () => runAsyncCallback(() => this.openScene(scene)));
            }
        }

        // Plotgrid cell appearances (async)
        const pgSection = container.createDiv('character-side-scenes character-side-plotgrid');
        applyStaticStyleClasses(pgSection, [{ property: "display", className: "sl-generated-style-display-none" }]);

        if (typeof this.plugin.scanPlotGridCells === 'function') {
            this.plugin.scanPlotGridCells().then(result => {
                const pgChars = result.characters;
                // Gather all plotgrid rows mentioning this character
                let pgRows = new Set<string>();
                for (const key of charAliases) {
                    const rows = pgChars.get(key);
                    if (rows) rows.forEach(r => pgRows.add(r));
                }
                if (pgRows.size > 0) {
                    // Update the stat counter
                    applyStaticStyleClasses(pgStatEl, [], { display: '' });
                    pgValEl.textContent = String(pgRows.size);

                    // Show section
                    applyStaticStyleClasses(pgSection, [], { display: '' });
                    pgSection.createEl('h4', { text: 'Plotgrid appearances' });
                    const sortedRows = [...pgRows].sort();
                    for (const rowLabel of sortedRows) {
                        const item = pgSection.createDiv('character-side-scene-item');
                        const icon = item.createSpan({ cls: 'scene-id' });
                        obsidian.setIcon(icon, 'grid-3x3');
                        item.createSpan({ cls: 'scene-title', text: ` ${rowLabel}` });
                    }
                }
            }).catch(() => { /* non-fatal */ });
        }

        // Character arc intensity curve
        const scenesWithIntensity = allCharScenes
            .sort((a, b) => (a.sequence ?? 0) - (b.sequence ?? 0))
            .filter(s => s.intensity !== undefined && s.intensity !== null);

        if (scenesWithIntensity.length >= 2) {
            this.renderIntensityCurve(container, characterName, scenesWithIntensity);
        }

        // Gap detection
        this.renderGapDetection(container, characterName, scenes, allCharScenes);
    }

    /**
     * Render the "Linked Aliases" panel — shows every alias name that has
     * been linked to this character via the "Link to…" action (stored in
     * `settings.characterAliases` as alias → canonical). Each alias has an
     * "Unlink" button that removes the mapping.
     *
     * This addresses issue #213: previously, linking an alias to a character
     * made the alias disappear as a separate entry, but there was no way to
     * see which aliases pointed at a given character, nor to unlink one.
     */
    private renderLinkedAliasesPanel(container: HTMLElement, characterName: string): void {
        const aliases = this.plugin.settings.characterAliases || {};
        const linked = Object.entries(aliases).filter(
            ([, canonical]) => canonical.toLowerCase() === characterName.toLowerCase()
        );

        if (linked.length === 0) return;

        const section = container.createDiv('character-linked-aliases-panel');
        section.createEl('h3', { text: 'Linked aliases' });

        const desc = section.createEl('p', {
            cls: 'setting-item-description',
            text: 'These names are linked to this character. They appear in scenes as this character and no longer show up as separate entries.',
        });

        const list = section.createEl('ul', { cls: 'linked-aliases-list' });
        for (const [aliasLower, canonical] of linked) {
            const li = list.createEl('li', { cls: 'linked-alias-row' });
            // Recover original casing from the alias key (stored lowercased).
            // Fall back to the lowercased key if no better source is available.
            li.createSpan({ text: aliasLower, cls: 'linked-alias-name' });
            li.createSpan({ text: ` → ${canonical}`, cls: 'linked-alias-target' });

            const unlinkBtn = li.createEl('button', {
                cls: 'linked-alias-unlink-btn',
                text: 'Unlink',
                attr: { 'aria-label': `Unlink "${aliasLower}" from ${canonical}` },
            });
            unlinkBtn.addEventListener('click',  (e) => runAsyncCallback(async () => {
                e.stopPropagation();
                delete this.plugin.settings.characterAliases[aliasLower];
                await this.plugin.saveSettings();
                // Rebuild lookups so the alias is treated as standalone again
                this.plugin.linkScanner.invalidateAll();
                this.plugin.linkScanner.rebuildLookups(this.plugin.settings.characterAliases);
                new Notice(`Unlinked "${aliasLower}"`);
                if (this.rootContainer) this.renderView(this.rootContainer);
            }));
        }
    }

    private renderReferencesPanel(container: HTMLElement, entityName: string, entityPath: string): void {
        renderEntityReferencesPanel({
            container,
            plugin: this.plugin,
            entityName,
            entityPath,
            panelClass: 'character-references-panel',
            onOpenReference: reference => {
                if (reference.type === 'scene') this.app.workspace.openLinkText(reference.filePath, '', false);
                else void this.plugin.showEntityDetails(reference.filePath);
            },
            onRefresh: () => {
                if (this.rootContainer) this.renderView(this.rootContainer);
            },
        });
    }

    private renderStat(parent: HTMLElement, value: string, label: string): void {
        const stat = parent.createDiv('character-stat-item');
        stat.createDiv({ cls: 'character-stat-value', text: value });
        stat.createDiv({ cls: 'character-stat-label', text: label });
    }

    // ── Auto-save ──────────────────────────────────────

    private scheduleSave(draft: Character): void {
        if (this.autoSaveTimer) window.clearTimeout(this.autoSaveTimer);
        this.pendingSaveDraft = draft;
        this.autoSaveTimer = window.setTimeout( () => runAsyncCallback(async () => {
            try {
                // Record undo snapshot
                const undoMgr = this.plugin.sceneManager?.undoManager;
                if (undoMgr && this.undoSnapshot) {
                    undoMgr.recordUpdate(
                        draft.filePath,
                        this.undoSnapshot as unknown as unknown as Record<string, unknown>,
                        draft as unknown as unknown as Record<string, unknown>,
                        `Update character "${draft.name}"`,
                        'character'
                    );
                    // Update snapshot so next edit diffs from the saved state
                    this.undoSnapshot = { ...draft, custom: { ...(draft.custom || {}) } };
                }
                this._lastSaveTime = Date.now();
                const latestRelations = normalizeCharacterRelations(
                    this.characterManager.getCharacter(draft.filePath)?.relations,
                );
                draft.relations = mergeEntityRelations(
                    this._lastSavedRelations,
                    draft.relations,
                    latestRelations,
                );
                const preparedRelations = await this.relationshipService.prepareRelations(draft);
                draft.relations = preparedRelations.length ? preparedRelations : undefined;
                await this.characterManager.saveCharacter(draft);
                this.pendingSaveDraft = null;

                // ── Reciprocal relation sync ──
                if (!this._skipReciprocalSync) {
                    await this.syncReciprocalRelations(draft, latestRelations);
                }
            } catch (e) {
                console.error('StoryLine: failed to save character', e);
            }
        }), 600);
    }

    /**
     * Compute relation diffs and apply reciprocal updates to target characters.
     */
    private async syncReciprocalRelations(draft: Character, oldRelations: CharacterRelation[]): Promise<void> {
        const currentRelations = normalizeCharacterRelations(draft.relations);
        await this.relationshipService.syncChanges(
            draft,
            oldRelations.filter(relation => !!relation.targetId),
            currentRelations.filter(relation => !!relation.targetId),
        );
        const updates = computeReciprocalUpdates(
            draft.name,
            oldRelations.filter(relation => !relation.targetId),
            currentRelations.filter(relation => !relation.targetId),
        );

        // Update snapshot for next diff
        this._lastSavedRelations = currentRelations.map(r => ({ ...r }));

        if (updates.length === 0) return;

        // Group updates by target
        const byTarget = new Map<string, typeof updates>();
        for (const u of updates) {
            const key = u.targetName.toLowerCase();
            if (!byTarget.has(key)) byTarget.set(key, []);
            byTarget.get(key)!.push(u);
        }

        for (const [, targetUpdates] of byTarget) {
            const targetName = targetUpdates[0].targetName;
            const targetChar = this.characterManager.findByName(targetName);
            if (!targetChar) continue;

            let relations = normalizeCharacterRelations(targetChar.relations);
            let changed = false;

            for (const u of targetUpdates) {
                const matchKey = `${u.relation.type}|${u.relation.target.toLowerCase()}`;
                const existingIdx = relations.findIndex(
                    r => `${r.type}|${r.target.toLowerCase()}` === matchKey
                );

                if (u.action === 'add' && existingIdx === -1) {
                    relations.push(u.relation);
                    changed = true;
                } else if (u.action === 'remove' && existingIdx !== -1) {
                    if (relations[existingIdx].twoWay !== false) {
                        relations.splice(existingIdx, 1);
                        changed = true;
                    }
                }
            }

            if (changed) {
                targetChar.relations = normalizeCharacterRelations(relations);
                try {
                    this._skipReciprocalSync = true;
                    await this.characterManager.saveCharacter(targetChar);
                } catch (e) {
                    console.error(`StoryLine: failed to sync reciprocal relations to "${targetName}"`, e);
                } finally {
                    this._skipReciprocalSync = false;
                }
            }
        }
    }

    /**
     * Check if the character name changed and offer to cascade-update all references.
     * Called on blur of the Name input field.
     */
    private checkCharacterRename(draft: Character, inputEl: HTMLInputElement): void {
        const oldName = this.originalCharacterName;
        const newName = draft.name?.trim();
        if (!oldName || !newName || oldName === newName) return;

        const service = this.plugin.cascadeRename;
        const preview = service.previewCharacterRename(oldName, newName);
        const total = preview.sceneCount + preview.relationCount;
        if (total === 0) {
            this.originalCharacterName = newName;
            void service.cascadeCharacterRename(oldName, newName).then(async () => {
                await this.updateManualAliasTargets(oldName, newName);
            });
            return;
        }

        const summary = service.buildSummary(preview);
        const modal = new RenameConfirmModal(
            this.app,
            'character',
            oldName,
            newName,
            preview,
            summary,
            async () => {
                await service.cascadeCharacterRename(oldName, newName);
                await this.updateManualAliasTargets(oldName, newName);
                this.originalCharacterName = newName;
                new Notice(`Updated ${total} reference${total !== 1 ? 's' : ''} from "${oldName}" to "${newName}"`);
            },
            () => {
                // User cancelled — revert the name back
                draft.name = oldName;
                inputEl.value = oldName;
                this.scheduleSave(draft);
            },
        );
        modal.open();
    }

    private async updateManualAliasTargets(oldName: string, newName: string): Promise<void> {
        let changed = false;
        for (const [alias, canonical] of Object.entries(this.plugin.settings.characterAliases)) {
            if (canonical.trim().toLowerCase() === oldName.trim().toLowerCase()) {
                this.plugin.settings.characterAliases[alias] = newName;
                changed = true;
            }
        }
        this.characterManager.setManualAliases(this.plugin.settings.characterAliases);
        this.plugin.linkScanner.rebuildLookups(this.plugin.settings.characterAliases);
        if (changed) await this.plugin.saveSettings();
    }

    /** Immediately flush any pending debounced save */
    private async flushPendingSave(): Promise<void> {
        if (this.autoSaveTimer) {
            window.clearTimeout(this.autoSaveTimer);
            this.autoSaveTimer = null;
        }
        if (this.pendingSaveDraft) {
            try {
                this._lastSaveTime = Date.now();
                await this.characterManager.saveCharacter(this.pendingSaveDraft);
            } catch (e) {
                console.error('StoryLine: failed to flush character save on close', e);
            }
            this.pendingSaveDraft = null;
        }
    }

    // ── Actions ────────────────────────────────────────

    private promptNewCharacter(): void {
        const modal = new Modal(this.app);
        modal.titleEl.setText('New character');

        let name = '';
        new Setting(modal.contentEl)
            .setName('Character name')
            .addText(text => {
                text.setPlaceholder('Enter character name\u2026')
                    .onChange(v => (name = v));
                window.setTimeout(() => text.inputEl.focus(), 50);
            });

        new Setting(modal.contentEl)
            .addButton(btn => {
                btn.setButtonText('Create')
                    .setCta()
                    .onClick(async () => {
                        if (!name.trim()) {
                            new Notice('Please enter a name.');
                            return;
                        }
                        try {
                            const char = await this.characterManager.createCharacter(
                                this.sceneManager.getCharacterFolder(),
                                name.trim()
                            );
                            this.selectedCharacter = char.filePath;
                            modal.close();
                            this.renderView(this.rootContainer!);
                            new Notice(`Character "${name.trim()}" created`);
                        } catch (e) {
                            new Notice(String(e));
                        }
                    });
            });

        modal.open();
    }

    private async createCharacterFromName(name: string): Promise<void> {
        try {
            const char = await this.characterManager.createCharacter(
                this.sceneManager.getCharacterFolder(),
                name
            );
            this.selectedCharacter = char.filePath;
            this.renderView(this.rootContainer!);
            new Notice(`Character profile created for "${name}"`);
        } catch (e) {
            new Notice(String(e));
        }
    }

    private confirmDeleteCharacter(character: Character): void {
        const modal = new Modal(this.app);
        modal.titleEl.setText('Delete character');
        modal.contentEl.createEl('p', {
            text: `Are you sure you want to delete "${character.name}"? The file will be moved to trash.`
        });

        new Setting(modal.contentEl)
            .addButton(btn => {
                btn.setButtonText('Delete')
                    .setClass('mod-warning')
                    .onClick(async () => {
                        // Record undo before deleting
                        const undoMgr = this.plugin.sceneManager?.undoManager;
                        if (undoMgr) {
                            const file = this.app.vault.getAbstractFileByPath(character.filePath);
                            if (file instanceof TFile) {
                                const content = await this.app.vault.read(file);
                                undoMgr.recordDelete(character.filePath, content, `Delete character "${character.name}"`, 'character');
                            }
                        }
                        await this.characterManager.deleteCharacter(character.filePath);
                        this.selectedCharacter = null;
                        modal.close();
                        this.renderView(this.rootContainer!);
                        new Notice(`"${character.name}" deleted`);
                    });
            })
            .addButton(btn => {
                btn.setButtonText('Cancel')
                    .onClick(() => modal.close());
            });

        modal.open();
    }

    private async openCharacterFile(character: Character): Promise<void> {
        const file = this.app.vault.getAbstractFileByPath(character.filePath);
        if (file instanceof TFile) {
            const leaf = this.app.workspace.getLeaf('tab');
            await leaf.openFile(file, { state: { mode: 'source', source: false } });
        }
    }

    private async openScene(scene: Scene): Promise<void> {
        const file = this.app.vault.getAbstractFileByPath(scene.filePath);
        if (file instanceof TFile) {
            // #224 — Reuse an existing tab that already shows this file instead of opening a duplicate.
            const existing = this.app.workspace.getLeavesOfType('markdown')
                .find(leaf => leaf.getViewState()?.state?.file === scene.filePath);
            if (existing) {
                this.app.workspace.setActiveLeaf(existing, { focus: true });
                return;
            }
            const leaf = this.app.workspace.getLeaf('tab');
            await leaf.openFile(file, { state: { mode: 'source', source: false } });
        } else {
            new Notice(`Could not find file: ${scene.filePath}`);
        }
    }

    // ── Reused visualisations ──────────────────────────

    private renderGapDetection(
        container: HTMLElement,
        character: string,
        allScenes: Scene[],
        charScenes: Scene[]
    ): void {
        if (charScenes.length < 2 || allScenes.length < 3) return;

        const sortedAll = [...allScenes].sort((a, b) => (a.sequence ?? 0) - (b.sequence ?? 0));
        const sortedChar = [...charScenes].sort((a, b) => (a.sequence ?? 0) - (b.sequence ?? 0));

        const GAP_THRESHOLD = 3;
        const gaps: { from: Scene; to: Scene; missedCount: number }[] = [];

        for (let i = 0; i < sortedChar.length - 1; i++) {
            const currentSeq = sortedChar[i].sequence ?? 0;
            const nextSeq = sortedChar[i + 1].sequence ?? 0;
            const missedScenes = sortedAll.filter(s =>
                (s.sequence ?? 0) > currentSeq && (s.sequence ?? 0) < nextSeq
            );
            if (missedScenes.length >= GAP_THRESHOLD) {
                gaps.push({ from: sortedChar[i], to: sortedChar[i + 1], missedCount: missedScenes.length });
            }
        }

        const firstCharSeq = sortedChar[0].sequence ?? 0;
        const lastCharSeq = sortedChar[sortedChar.length - 1].sequence ?? 0;
        const scenesBefore = sortedAll.filter(s => (s.sequence ?? 0) < firstCharSeq).length;
        const scenesAfter = sortedAll.filter(s => (s.sequence ?? 0) > lastCharSeq).length;

        const section = container.createDiv('character-gaps-section');
        section.createEl('h4', { text: 'Presence gaps' });

        if (gaps.length === 0 && scenesBefore < GAP_THRESHOLD && scenesAfter < GAP_THRESHOLD) {
            const okDiv = section.createDiv('character-gap-ok');
            const okIcon = okDiv.createSpan();
            obsidian.setIcon(okIcon, 'check-circle');
            okDiv.createSpan({ text: ` ${character} appears regularly throughout the story` });
            return;
        }

        // Presence bar
        const heatmap = section.createDiv('character-presence-bar');
        const charLower = character.toLowerCase();
        sortedAll.forEach(scene => {
            const cell = heatmap.createDiv('character-presence-cell');
            const isPresent = scene.pov?.toLowerCase() === charLower ||
                scene.characters?.some(c => c.toLowerCase() === charLower);
            cell.addClass(isPresent ? 'presence-active' : 'presence-absent');
            cell.setAttribute('title', `${scene.title} (seq ${scene.sequence ?? '?'}) \u2014 ${isPresent ? 'Present' : 'Absent'}`);
        });
        section.createDiv({ cls: 'character-presence-legend', text: 'Each cell = one scene. Colored = present, dim = absent.' });

        if (scenesBefore >= GAP_THRESHOLD) {
            const gapDiv = section.createDiv('character-gap-item');
            const gapIcon = gapDiv.createSpan();
            obsidian.setIcon(gapIcon, 'alert-triangle');
            gapDiv.createSpan({ text: ` Absent for first ${scenesBefore} scenes (appears first in scene ${firstCharSeq})` });
        }

        gaps.forEach(gap => {
            const gapDiv = section.createDiv('character-gap-item');
            const gapIcon = gapDiv.createSpan();
            obsidian.setIcon(gapIcon, 'alert-triangle');
            gapDiv.createSpan({ text: ` Gone for ${gap.missedCount} scenes between "${gap.from.title}" and "${gap.to.title}"` });
        });

        if (scenesAfter >= GAP_THRESHOLD) {
            const gapDiv = section.createDiv('character-gap-item');
            const gapIcon = gapDiv.createSpan();
            obsidian.setIcon(gapIcon, 'alert-triangle');
            gapDiv.createSpan({ text: ` Absent for last ${scenesAfter} scenes (last appears at scene ${lastCharSeq})` });
        }
    }

    private renderIntensityCurve(container: HTMLElement, _character: string, scenes: Scene[]): void {
        const section = container.createDiv('character-arc-section');
        section.createEl('h4', { text: 'Character arc (intensity)' });

        const width = 400;
        const height = 120;
        const padX = 36;
        const padY = 16;
        const plotW = width - padX * 2;
        const plotH = height - padY * 2;
        const minIntensity = -10;
        const maxIntensity = 10;
        const intensityRange = maxIntensity - minIntensity;

        // createSvg (method or standalone) is only available from Obsidian
        // 1.13.0+. Since manifest.minAppVersion is still 1.12.7, we build
        // SVG elements with the raw DOM API. The prefer-create-el lint
        // fires here but is disabled per-block to avoid crashing 1.12.x.
         
        const svgNS = 'http://www.w3.org/2000/svg';
        const svg = activeDocument.createElementNS(svgNS, 'svg');
        svg.setAttribute('viewBox', `0 0 ${width} ${height}`);
        svg.setAttribute('width', '100%');
        svg.setAttribute('height', String(height));
        svg.classList.add('character-arc-svg');

        for (let v = minIntensity; v <= maxIntensity; v += 5) {
            const y = padY + plotH - ((v - minIntensity) / intensityRange) * plotH;
            const line = activeDocument.createElementNS(svgNS, 'line');
            line.setAttribute('x1', String(padX));
            line.setAttribute('x2', String(padX + plotW));
            line.setAttribute('y1', String(y));
            line.setAttribute('y2', String(y));
            line.setAttribute('class', 'arc-grid-line');
            svg.appendChild(line);
        }

        const yLabelLow = activeDocument.createElementNS(svgNS, 'text');
        yLabelLow.setAttribute('x', String(padX - 6));
        yLabelLow.setAttribute('y', String(padY + plotH));
        yLabelLow.setAttribute('text-anchor', 'end');
        yLabelLow.setAttribute('class', 'arc-axis-label');
        yLabelLow.textContent = String(minIntensity);
        svg.appendChild(yLabelLow);

        const yLabelHigh = activeDocument.createElementNS(svgNS, 'text');
        yLabelHigh.setAttribute('x', String(padX - 6));
        yLabelHigh.setAttribute('y', String(padY + 4));
        yLabelHigh.setAttribute('text-anchor', 'end');
        yLabelHigh.setAttribute('class', 'arc-axis-label');
        yLabelHigh.textContent = String(maxIntensity);
        svg.appendChild(yLabelHigh);

        const points: { x: number; y: number; scene: Scene }[] = [];
        scenes.forEach((scene, idx) => {
            const x = padX + (idx / (scenes.length - 1)) * plotW;
            const intensity = typeof scene.intensity === 'number' ? Math.max(minIntensity, Math.min(maxIntensity, scene.intensity)) : 0;
            const y = padY + plotH - ((intensity - minIntensity) / intensityRange) * plotH;
            points.push({ x, y, scene });
        });

        if (points.length >= 2) {
            const pathD = points.map((p, i) => `${i === 0 ? 'M' : 'L'} ${p.x} ${p.y}`).join(' ');
            const path = activeDocument.createElementNS(svgNS, 'path');
            path.setAttribute('d', pathD);
            path.setAttribute('class', 'arc-line');
            svg.appendChild(path);

            const areaD = pathD + ` L ${points[points.length - 1].x} ${padY + plotH} L ${points[0].x} ${padY + plotH} Z`;
            const area = activeDocument.createElementNS(svgNS, 'path');
            area.setAttribute('d', areaD);
            area.setAttribute('class', 'arc-area');
            svg.appendChild(area);
        }

        points.forEach(p => {
            const circle = activeDocument.createElementNS(svgNS, 'circle');
            circle.setAttribute('cx', String(p.x));
            circle.setAttribute('cy', String(p.y));
            circle.setAttribute('r', '4');
            circle.setAttribute('class', 'arc-dot');

            const title = activeDocument.createElementNS(svgNS, 'title');
            title.textContent = `${p.scene.title} \u2014 intensity: ${p.scene.intensity}`;
            circle.appendChild(title);
            svg.appendChild(circle);

            const label = activeDocument.createElementNS(svgNS, 'text');
            label.setAttribute('x', String(p.x));
            label.setAttribute('y', String(padY + plotH + 14));
            label.setAttribute('text-anchor', 'middle');
            label.setAttribute('class', 'arc-scene-label');
            label.textContent = String(p.scene.sequence ?? '?');
            svg.appendChild(label);
        });

        section.appendChild(svg);
         
    }

    // ── Utility ────────────────────────────────────────

    private roleClass(role: string): string {
        const r = role.toLowerCase().replace(/\s+/g, '-');
        return `role-${r}`;
    }

    /**
     * Navigate directly to a character's detail view by file path.
     * Called from the command palette / file-menu when the user wants to
     * jump from the character's freeform note back to the details panel.
     */
    async navigateToCharacter(filePath: string): Promise<void> {
        await this.plugin.reloadEntities();
        const char = this.characterManager.getCharacter(filePath);
        if (!char) {
            new Notice('Character not found in the active project.');
            return;
        }
        this.selectedCharacter = filePath;
        if (this.rootContainer) {
            this.renderView(this.rootContainer);
        }
    }

    /**
     * Public refresh called by the plugin on file changes.
     * If we are in detail-editing mode and the refresh was triggered by our own
     * save (within the grace window), skip the re-render to avoid stealing focus.
     */
    async refresh(): Promise<void> {
        if (
            this.selectedCharacter &&
            Date.now() - this._lastSaveTime < CharacterView.SAVE_REFRESH_GRACE_MS
        ) {
            // Our own save triggered this — silently reload data but don't re-render
            await this.plugin.reloadEntities();
            return;
        }
        await this.plugin.reloadEntities();
        if (this.rootContainer) {
            this.renderView(this.rootContainer);
        }
    }

    /* ───── Character card context menu (promote/demote, book membership) ───── */

    private showCharacterContextMenu(char: Character, e: MouseEvent): void {
        const menu = new obsidian.Menu();
        const sm = this.plugin.sceneManager;
        const seriesFolder = sm.getSeriesFolder();
        const seriesCharFolder = seriesFolder
            ? `${seriesFolder}/Codex/Characters`
            : null;
        const projectCharFolder = sm.getProjectLocalCharacterFolder();
        const currentBook = sm.getCurrentBookTitle();
        const currentBookId = sm.getCurrentBookId();

        menu.addItem(item =>
            item.setTitle(char.name).setDisabled(true));
        menu.addSeparator();

        // Promote / Demote between project and series folder
        if (seriesFolder && seriesCharFolder && projectCharFolder) {
            const inSeries = char.filePath.startsWith(seriesCharFolder + '/');
            if (inSeries) {
                menu.addItem(item =>
                    item.setTitle('Demote to project (book-only)')
                        .setIcon('arrow-down-from-line')
                        .onClick(() => this.demoteCharacterToProject(char, projectCharFolder)));
            } else {
                menu.addItem(item =>
                    item.setTitle('Promote to series (shared)')
                        .setIcon('arrow-up-from-line')
                        .onClick(() => this.promoteCharacterToSeries(char, seriesCharFolder)));
            }
            menu.addSeparator();
        }

        // Toggle current-book membership (only meaningful in series mode)
        if (seriesFolder && currentBook) {
            const lower = currentBook.toLowerCase();
            const inBook = currentBookId && char.booksById && char.booksById.length > 0
                ? char.booksById.includes(currentBookId)
                : !char.books || char.books.length === 0 || char.books.some(b => b.toLowerCase() === lower);
            const allBooks = !char.books || char.books.length === 0;

            if (allBooks) {
                menu.addItem(item =>
                    item.setTitle(`Restrict to "${currentBook}" only`)
                        .setIcon('book-marked')
                        .onClick(() => this.setCharacterBooks(char, [currentBook])));
            } else if (inBook) {
                menu.addItem(item =>
                    item.setTitle(`Remove from "${currentBook}"`)
                        .setIcon('book-x')
                        .onClick(() => this.setCharacterBooks(char,
                            (char.books || []).filter(b => b.toLowerCase() !== lower))));
            } else {
                menu.addItem(item =>
                    item.setTitle(`Add to "${currentBook}"`)
                        .setIcon('book-plus')
                        .onClick(() => this.setCharacterBooks(char,
                            [...(char.books || []), currentBook])));
            }
            menu.addItem(item =>
                item.setTitle('Share across all books')
                    .setIcon('books')
                    .setDisabled(allBooks)
                    .onClick(() => this.setCharacterBooks(char, [])));
        }

        menu.showAtMouseEvent(e);
    }

    private async promoteCharacterToSeries(char: Character, seriesCharFolder: string): Promise<void> {
        try {
            await this.characterManager.moveCharacter(char, seriesCharFolder);
            new Notice(`"${char.name}" promoted to series`);
            await this.plugin.refreshOpenViews();
        } catch (err) {
            new Notice(`Could not promote: ${(err as Error).message}`);
        }
    }

    private async demoteCharacterToProject(char: Character, projectCharFolder: string): Promise<void> {
        try {
            await this.characterManager.moveCharacter(char, projectCharFolder);
            new Notice(`"${char.name}" demoted to project`);
            await this.plugin.refreshOpenViews();
        } catch (err) {
            new Notice(`Could not demote: ${(err as Error).message}`);
        }
    }

    private async setCharacterBooks(char: Character, books: string[]): Promise<void> {
        try {
            const projects = this.sceneManager.getProjects();
            const booksById = books
                .map(book => projects.find(project => {
                    const base = project.filePath.substring(0, project.filePath.lastIndexOf('/')).split('/').pop() ?? '';
                    return project.title.toLowerCase() === book.toLowerCase() || base.toLowerCase() === book.toLowerCase();
                })?.bookId)
                .filter((id): id is string => !!id);
            const updated: Character = {
                ...char,
                books: books.length ? books : undefined,
                booksById: booksById.length ? booksById : undefined,
            };
            await this.characterManager.saveCharacter(updated);
            await this.plugin.refreshOpenViews();
        } catch (err) {
            new Notice(`Could not update book membership: ${(err as Error).message}`);
        }
    }

    /* ───── Tag type override context menu ───── */

    private addTagContextMenu(el: HTMLElement, tagName: string): void {
        el.addEventListener('contextmenu', (e) => {
            e.preventDefault();
            e.stopPropagation();

            const low = tagName.toLowerCase();
            const current = this.plugin.settings.tagTypeOverrides[low];

            const types: { label: string; value: TagType | null; icon: string }[] = [
                { label: 'Prop', value: 'prop', icon: 'gem' },
                { label: 'Location', value: 'location', icon: 'map-pin' },
                { label: 'Character', value: 'character', icon: 'user' },
                { label: 'Other', value: 'other', icon: 'file-text' },
                { label: 'Reset to Auto', value: null, icon: 'rotate-ccw' },
            ];

            const menu = new obsidian.Menu();
            menu.addItem(item => item.setTitle(`#${tagName}`).setDisabled(true));
            menu.addSeparator();
            for (const t of types) {
                menu.addItem(item => {
                    item.setTitle(t.label)
                        .setIcon(t.icon)
                        .setChecked(t.value !== null && current === t.value)
                        .onClick(async () => {
                            if (t.value === null) {
                                delete this.plugin.settings.tagTypeOverrides[low];
                            } else {
                                this.plugin.settings.tagTypeOverrides[low] = t.value;
                            }
                            await this.plugin.saveSettings();
                            if (this.rootContainer) this.renderView(this.rootContainer);
                        });
                });
            }
            menu.showAtMouseEvent(e);
        });
    }

    /**
     * Open a modal to pick/import an image file.
     * Returns the vault-relative path of the chosen file, empty string to clear, or undefined if cancelled.
     */
    private pickImage(currentImage?: string): Promise<string | undefined> {
        const sceneFolder = this.sceneManager.getSceneFolder();
        return pickImageModal(this.app, sceneFolder, currentImage);
    }

    /**
     * Open a non-modal, draggable/resizable floating window showing a gallery image.
     * Sized at 2× the gallery panel width. Has prev/next navigation.
     */
    private openGalleryLightbox(
        gallery: Array<{ path: string; caption: string }>,
        startIndex: number,
        galleryWidth: number
    ): void {
        // Close any existing lightbox
        activeDocument.querySelector('.gallery-lightbox-window')?.remove();

        let currentIndex = startIndex;
        const winWidth = Math.min(Math.round(galleryWidth * 2), window.innerWidth - 40);
        const winHeight = Math.round(winWidth * 3 / 4) + 36 + 28; // 4:3 content + titlebar + caption

        // Floating window directly on body (no overlay — non-blocking)
        const win = activeDocument.body.createDiv('gallery-lightbox-window');
        applyStaticStyleClasses(win, [], { width: `${winWidth}px`, height: `${winHeight}px` });

        // Titlebar (draggable)
        const titlebar = win.createDiv('gallery-lightbox-titlebar');
        const titleText = titlebar.createSpan({ cls: 'gallery-lightbox-title' });
        const closeBtn = titlebar.createEl('button', { cls: 'gallery-lightbox-close', attr: { title: 'Close' } });
        obsidian.setIcon(closeBtn, 'x');
        closeBtn.addEventListener('click', () => { cleanup(); win.remove(); });

        // Content area with nav + image
        const contentRow = win.createDiv('gallery-lightbox-content-row');

        const prevBtn = contentRow.createEl('button', { cls: 'gallery-lightbox-nav-btn', attr: { title: 'Previous' } });
        obsidian.setIcon(prevBtn, 'chevron-left');
        prevBtn.addEventListener('click', () => {
            currentIndex = (currentIndex - 1 + gallery.length) % gallery.length;
            renderContent();
        });

        const imgContainer = contentRow.createDiv('gallery-lightbox-content');

        const nextBtn = contentRow.createEl('button', { cls: 'gallery-lightbox-nav-btn', attr: { title: 'Next' } });
        obsidian.setIcon(nextBtn, 'chevron-right');
        nextBtn.addEventListener('click', () => {
            currentIndex = (currentIndex + 1) % gallery.length;
            renderContent();
        });

        // Caption
        const captionEl = win.createDiv('gallery-lightbox-caption');

        // Resize handle
        const resizeHandle = win.createDiv('gallery-lightbox-resize-handle');

        const zoomLevels = new Map<number, number>();
        const getZoom = () => zoomLevels.get(currentIndex) ?? 1;
        const setZoom = (z: number) => { zoomLevels.set(currentIndex, z); };
        const renderContent = () => {
            const entry = gallery[currentIndex];
            const src = resolveImagePath(this.app, entry.path, this.sceneManager.getSceneFolder());
            titleText.textContent = entry.caption || `Image ${currentIndex + 1} of ${gallery.length}`;
            imgContainer.empty();
            if (src) {
                const img = imgContainer.createEl('img', { attr: { src, alt: entry.caption || 'Gallery image' } });
                applyStaticStyleClasses(img, [{ property: "transform-origin", className: "sl-generated-style-transform-origin-center-center" }]);
                const z = getZoom();
                if (z !== 1) applyStaticStyleClasses(img, [], { transform: `scale(${z})` });
            }
            captionEl.textContent = entry.caption || '';
            applyStaticStyleClasses(captionEl, [], { display: entry.caption ? '' : 'none' });
            // Hide nav buttons if only one image
            applyStaticStyleClasses(prevBtn, [], { display: gallery.length > 1 ? '' : 'none' });
            applyStaticStyleClasses(nextBtn, [], { display: gallery.length > 1 ? '' : 'none' });
        };
        renderContent();

        // ── Scroll / pinch to zoom ──
        imgContainer.addEventListener('wheel', (e: WheelEvent) => {
            e.preventDefault();
            const delta = e.deltaY > 0 ? -0.1 : 0.1;
            const newZoom = Math.max(0.5, Math.min(5, getZoom() + delta));
            setZoom(newZoom);
            const img = imgContainer.querySelector('img');
            if (img) applyStaticStyleClasses(img, [], { transform: `scale(${newZoom})` });
        }, { passive: false });

        // Touch pinch-to-zoom
        let pinchStartDist = 0;
        let pinchStartZoom = 1;
        imgContainer.addEventListener('touchstart', (e: TouchEvent) => {
            if (e.touches.length === 2) {
                const dx = e.touches[0].clientX - e.touches[1].clientX;
                const dy = e.touches[0].clientY - e.touches[1].clientY;
                pinchStartDist = Math.hypot(dx, dy);
                pinchStartZoom = getZoom();
            }
        }, { passive: true });
        imgContainer.addEventListener('touchmove', (e: TouchEvent) => {
            if (e.touches.length === 2) {
                e.preventDefault();
                const dx = e.touches[0].clientX - e.touches[1].clientX;
                const dy = e.touches[0].clientY - e.touches[1].clientY;
                const dist = Math.hypot(dx, dy);
                const scale = dist / pinchStartDist;
                const newZoom = Math.max(0.5, Math.min(5, pinchStartZoom * scale));
                setZoom(newZoom);
                const img = imgContainer.querySelector('img');
                if (img) applyStaticStyleClasses(img, [], { transform: `scale(${newZoom})` });
            }
        }, { passive: false });

        // ── Drag logic ──
        let isDragging = false;
        let dragOffsetX = 0;
        let dragOffsetY = 0;

        titlebar.addEventListener('pointerdown', (e: PointerEvent) => {
            if ((e.target as HTMLElement).closest('.gallery-lightbox-close')) return;
            isDragging = true;
            // Use getBoundingClientRect to get the actual visual position
            // (handles transform: translate(-50%, -50%) correctly)
            const rect = win.getBoundingClientRect();
            dragOffsetX = e.clientX - rect.left;
            dragOffsetY = e.clientY - rect.top;
            // Resolve transform to explicit left/top on first drag
            applyStaticStyleClasses(win, [{ property: "transform", className: "sl-generated-style-transform-none" }], { left: `${rect.left}px`, top: `${rect.top}px` });
            titlebar.setPointerCapture(e.pointerId);
            e.preventDefault();
        });
        titlebar.addEventListener('pointermove', (e: PointerEvent) => {
            if (!isDragging) return;
            applyStaticStyleClasses(win, [], { left: `${e.clientX - dragOffsetX}px`, top: `${e.clientY - dragOffsetY}px` });
        });
        titlebar.addEventListener('pointerup', () => { isDragging = false; });
        titlebar.addEventListener('lostpointercapture', () => { isDragging = false; });

        // ── Resize logic ──
        let isResizing = false;
        let resizeStartX = 0;
        let resizeStartY = 0;
        let startW = 0;
        let startH = 0;

        resizeHandle.addEventListener('pointerdown', (e: PointerEvent) => {
            isResizing = true;
            resizeStartX = e.clientX;
            resizeStartY = e.clientY;
            startW = win.offsetWidth;
            startH = win.offsetHeight;
            resizeHandle.setPointerCapture(e.pointerId);
            e.preventDefault();
            e.stopPropagation();
        });
        resizeHandle.addEventListener('pointermove', (e: PointerEvent) => {
            if (!isResizing) return;
            const newW = Math.max(200, startW + (e.clientX - resizeStartX));
            const newH = Math.max(150, startH + (e.clientY - resizeStartY));
            applyStaticStyleClasses(win, [], { width: `${newW}px`, height: `${newH}px` });
        });
        resizeHandle.addEventListener('pointerup', () => { isResizing = false; });
        resizeHandle.addEventListener('lostpointercapture', () => { isResizing = false; });

        // Close on Escape
        const onKey = (e: KeyboardEvent) => {
            if (e.key === 'Escape') {
                cleanup();
                win.remove();
            }
        };
        activeDocument.addEventListener('keydown', onKey);

        const cleanup = () => {
            activeDocument.removeEventListener('keydown', onKey);
        };
    }
}
/**
 * Modal that lets the user pick an existing character profile to link an alias to.
 */
class LinkCharacterModal extends Modal {
    private aliasName: string;
    private characters: Character[];
    private onSelect: (canonicalName: string) => void;

    constructor(app: import('obsidian').App, aliasName: string, characters: Character[], onSelect: (canonicalName: string) => void) {
        super(app);
        this.aliasName = aliasName;
        this.characters = characters;
        this.onSelect = onSelect;
    }

    onOpen(): void {
        const { contentEl } = this;
        contentEl.empty();
        contentEl.createEl('h3', { text: `Link "${this.aliasName}" to\u2026` });
        contentEl.createEl('p', {
            cls: 'setting-item-description',
            text: `Choose which character "${this.aliasName}" refers to. This alias will be remembered and the name will no longer appear as a separate character.`,
        });

        const list = contentEl.createDiv('link-character-list');

        for (const char of this.characters) {
            const row = list.createDiv('link-character-row');
            row.createSpan({ text: char.name, cls: 'link-character-name' });
            if (char.nickname) {
                row.createSpan({ text: ` (${char.nickname})`, cls: 'link-character-nickname' });
            }
            row.addEventListener('click', () => {
                this.onSelect(char.name);
                this.close();
            });
        }
    }

    onClose(): void {
        this.contentEl.empty();
    }
}
/* eslint-enable @typescript-eslint/no-floating-promises, @typescript-eslint/no-unnecessary-type-assertion, @typescript-eslint/no-unused-vars -- end of file-wide suppression block opened at line 1 */
