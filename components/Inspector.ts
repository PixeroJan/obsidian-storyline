/* eslint-disable @typescript-eslint/no-floating-promises -- Obsidian's API surface and several untyped third-party libraries force dynamic dispatch; floating promises are intentional in DOM/event handlers; matching enable at end of file */
import { Modal, App, Notice } from 'obsidian';
import * as obsidian from 'obsidian';
import { openConfirmModal } from './ConfirmModal';
import { SplitSceneModal } from './SplitMergeModals';
import { isMobile } from './MobileAdapter';
import { WikilinkSuggest } from './WikilinkSuggest';
import { SceneManager } from '../services/SceneManager';
import type SceneCardsPlugin from '../main';
import { renderTagPillInput, renderAutocompleteInput } from './InlineSuggest';
import { AddFieldModal } from './AddFieldModal';
import { renderRealizedByControl } from './RealizedByControl';
import { UniversalFieldTemplate } from '../services/FieldTemplateService';
import { parseActChapterInput, actChapterHasIllegalPathChars, isPrologueAct, isEpilogueAct, PROLOGUE_ACT, EPILOGUE_ACT } from '../utils/actChapter';
import { Scene, SceneStatus, TIMELINE_MODES, TIMELINE_MODE_LABELS, TimelineMode, getStatusOrder, resolveStatusCfg } from '../models/Scene';
import { parseSceneLocations } from '../services/MetadataParser';
import { runAsyncCallback } from '../utils/asyncCallback';
import { applyStaticStyleClasses } from '../utils/staticStyles';
import { makePlotlineColorResolver } from '../utils/plotlineColor';

/**
 * Scene inspector sidebar component
 */
export class InspectorComponent {
    private plugin: SceneCardsPlugin;
    private sceneManager: SceneManager;
    private container: HTMLElement;
    private currentScene: Scene | null = null;
    private markdownRenderComponent: obsidian.Component | null = null;
    private sceneDraftRenderComponent: obsidian.Component | null = null;
    private sceneDraftRenderGeneration = 0;
    private notesRenderGeneration = 0;
    private onEdit: (scene: Scene) => void;
    private onDelete: (scene: Scene) => void;
    private onRefresh: () => void;
    private onStatusChange: (scene: Scene, newStatus: SceneStatus) => void;

    /**
     * Format intensity value for display (-10 to +10)
     */
    private formatIntensity(val: number): string {
        if (val > 0) return `+${val}`;
        if (val < 0) return `${val}`;
        return '0';
    }

    constructor(
        container: HTMLElement,
        plugin: SceneCardsPlugin,
        sceneManager: SceneManager,
        callbacks: {
            onEdit: (scene: Scene) => void;
            onDelete: (scene: Scene) => void;
            onRefresh: () => void;
            onStatusChange: (scene: Scene, newStatus: SceneStatus) => void;
        }
    ) {
        this.container = container;
        this.plugin = plugin;
        this.sceneManager = sceneManager;
        this.onEdit = callbacks.onEdit;
        this.onDelete = callbacks.onDelete;
        this.onRefresh = callbacks.onRefresh;
        this.onStatusChange = callbacks.onStatusChange;
    }

    private clearMarkdownRenderComponent(): void {
        this.markdownRenderComponent?.unload();
        this.markdownRenderComponent = null;
    }

    private clearSceneDraftRenderComponent(): void {
        this.sceneDraftRenderGeneration++;
        this.sceneDraftRenderComponent?.unload();
        this.sceneDraftRenderComponent = null;
    }

    private createMarkdownRenderComponent(): obsidian.Component {
        this.clearMarkdownRenderComponent();
        const component = new obsidian.Component();
        component.load();
        this.markdownRenderComponent = component;
        return component;
    }

    /**
     * Show inspector for a scene
     */
    show(scene: Scene): void {
        // If the user is actively editing inside the inspector, skip the
        // re-render to avoid destroying their in-progress input.  Just
        // update the backing scene reference so the next blur/change
        // handler writes to the correct object.
        if (this.container.querySelector('input:focus, textarea:focus, select:focus')) {
            this.currentScene = scene;
            return;
        }
        this.currentScene = scene;
        this.render();
        applyStaticStyleClasses(this.container, [{ property: "display", className: "sl-generated-style-display-block" }]);
    }

    /**
     * Whether the inspector panel is currently visible
     */
    isVisible(): boolean {
        return this.currentScene !== null;
    }

    /**
     * Return the scene currently shown in the inspector (if any).
     */
    getCurrentScene(): Scene | null {
        return this.currentScene;
    }

    /**
     * Hide inspector
     */
    hide(): void {
        this.currentScene = null;
        this.notesRenderGeneration++;
        this.clearMarkdownRenderComponent();
        this.clearSceneDraftRenderComponent();
        applyStaticStyleClasses(this.container, [{ property: "display", className: "sl-generated-style-display-none" }]);
    }

    /**
     * Render the inspector content
     */
    private render(): void {
        const scene = this.currentScene;
        if (!scene) return;

        this.notesRenderGeneration++;
        this.clearMarkdownRenderComponent();
        this.clearSceneDraftRenderComponent();
        this.container.empty();
        this.container.addClass('story-line-inspector');

        // Mobile: drag handle for bottom-sheet UX
        if (isMobile) {
            this.container.addClass('sl-mobile');
            this.container.createDiv('inspector-drag-handle');
        }

        // Header
        const header = this.container.createDiv('inspector-header');
        header.createEl('h3', { text: 'Scene details' });
        const closeBtn = header.createEl('button', {
            cls: 'clickable-icon inspector-close',
            text: '×'
        });
        closeBtn.addEventListener('click', () => this.hide());

        // ── Shared input style helper ──
        const styleInput = (el: HTMLElement) => {
            applyStaticStyleClasses(el, [{ property: "width", className: "sl-generated-style-width-100" }, { property: "margin-top", className: "sl-generated-style-margin-top-4px" }, { property: "padding", className: "sl-generated-style-padding-4px-8px" }, { property: "border", className: "sl-generated-style-border-1px-solid-var-background-modifier-border" }, { property: "border-radius", className: "sl-generated-style-border-radius-4px" }, { property: "background", className: "sl-generated-style-background-var-background-primary" }, { property: "color", className: "sl-generated-style-color-var-text-normal" }, { property: "font", className: "sl-generated-style-font-inherit" }, { property: "font-size", className: "sl-generated-style-font-size-13px" }, { property: "box-sizing", className: "sl-generated-style-box-sizing-border-box" }]);
        };
        const styleSelect = (el: HTMLSelectElement) => {
            applyStaticStyleClasses(el, [{ property: "width", className: "sl-generated-style-width-100" }, { property: "margin-top", className: "sl-generated-style-margin-top-4px" }, { property: "padding", className: "sl-generated-style-padding-4px-8px" }, { property: "border", className: "sl-generated-style-border-1px-solid-var-background-modifier-border" }, { property: "border-radius", className: "sl-generated-style-border-radius-4px" }, { property: "background", className: "sl-generated-style-background-var-background-primary" }, { property: "color", className: "sl-generated-style-color-var-text-normal" }, { property: "font-size", className: "sl-generated-style-font-size-13px" }, { property: "box-sizing", className: "sl-generated-style-box-sizing-border-box" }]);
        };

        // ── Title (editable) ──
        const titleSection = this.container.createDiv('inspector-title-section');
        const titleInput = titleSection.createEl('input', {
            cls: 'inspector-title-input',
            attr: { type: 'text', placeholder: 'Scene title…' },
        });
        titleInput.value = scene.title || '';
        applyStaticStyleClasses(titleInput, [{ property: "width", className: "sl-generated-style-width-100" }, { property: "font-size", className: "sl-generated-style-font-size-16px" }, { property: "font-weight", className: "sl-generated-style-font-weight-600" }, { property: "padding", className: "sl-generated-style-padding-4px-8px" }, { property: "border", className: "sl-generated-style-border-1px-solid-var-background-modifier-border" }, { property: "border-radius", className: "sl-generated-style-border-radius-4px" }, { property: "background", className: "sl-generated-style-background-var-background-primary" }, { property: "color", className: "sl-generated-style-color-var-text-normal" }, { property: "box-sizing", className: "sl-generated-style-box-sizing-border-box" }]);
        titleInput.addEventListener('change',  () => runAsyncCallback(async () => {
            const val = titleInput.value.trim();
            if (val && val !== scene.title) {
                const oldTitle = scene.title;
                const oldPath = scene.filePath;
                const newPath = await this.sceneManager.updateScene(oldPath, { title: val }) || oldPath;
                scene.title = val;
                scene.filePath = newPath;

                // Cascade rename: update setup_scenes / payoff_scenes in other scenes
                const updated = await this.plugin.cascadeRename.cascadeSceneTitleRename(oldTitle, val);
                if (updated > 0) {
                    new Notice(`Updated ${updated} setup/payoff link${updated !== 1 ? 's' : ''}`);
                }
            }
        }));

        // ── Subtitle (optional) ──
        const subtitleInput = titleSection.createEl('input', {
            cls: 'inspector-subtitle-input',
            attr: { type: 'text', placeholder: 'Subtitle (optional)…' },
        });
        subtitleInput.value = scene.subtitle || '';
        styleInput(subtitleInput);
        applyStaticStyleClasses(subtitleInput, [{ property: "font-style", className: "sl-generated-style-font-style-italic" }]);
        subtitleInput.addEventListener('change',  () => runAsyncCallback(async () => {
            const val = subtitleInput.value.trim() || undefined;
            await this.sceneManager.updateScene(scene.filePath, { subtitle: val });
            scene.subtitle = val;
        }));

        // ── Act / Chapter / Sequence row ──
        const acRow = this.container.createDiv('inspector-section sl-inspector-act-chapter-sequence-row');
        applyStaticStyleClasses(acRow, [{ property: "display", className: "sl-generated-style-display-grid" }, { property: "gap", className: "sl-generated-style-gap-8px" }]);

        // Act
        const actGroup = acRow.createDiv();
        actGroup.createSpan({ cls: 'inspector-label', text: 'Act' });
        // Use a free-text input (not a dropdown) so users can name acts
        // however they like — "1", "1.1", "Prologue", etc.  parseActChapterInput
        // keeps integers as numbers and anything else as a trimmed string.
        const actInput = actGroup.createEl('input', { attr: { type: 'text', placeholder: '#' } });
        styleInput(actInput);
        actInput.value = scene.act !== undefined ? String(scene.act) : '';
        actInput.addEventListener('change',  () => runAsyncCallback(async () => {
            const val = parseActChapterInput(actInput.value);
            // Warn (don't block) if the value would create a folder name with
            // characters that are illegal on Windows. SceneManager sanitizes
            // the folder name itself, but the user should know the on-disk
            // name will differ from what they typed.
            if (typeof val === 'string' && actChapterHasIllegalPathChars(val)) {
                new Notice(`Act name contains characters that aren't allowed in folder names; they'll be replaced with "-".`);
            }
            await this.sceneManager.updateScene(scene.filePath, { act: val });
            scene.act = val;
            // Update quick-select button states
            prologueBtn.classList.toggle('is-active', isPrologueAct(val));
            epilogueBtn.classList.toggle('is-active', isEpilogueAct(val));
        }));

        // Prologue / Epilogue quick-select buttons
        const actQuickRow = actGroup.createDiv('sl-inspector-act-quick');
        const prologueBtn = actQuickRow.createEl('button', {
            cls: `sl-inspector-act-quick-btn ${isPrologueAct(scene.act) ? 'is-active' : ''}`,
            text: 'Prologue',
        });
        prologueBtn.addEventListener('click',  () => runAsyncCallback(async () => {
            const newVal = isPrologueAct(scene.act) ? undefined : PROLOGUE_ACT;
            actInput.value = newVal !== undefined ? String(newVal) : '';
            await this.sceneManager.updateScene(scene.filePath, { act: newVal });
            scene.act = newVal;
            prologueBtn.classList.toggle('is-active', isPrologueAct(newVal));
            epilogueBtn.classList.toggle('is-active', isEpilogueAct(newVal));
        }));
        const epilogueBtn = actQuickRow.createEl('button', {
            cls: `sl-inspector-act-quick-btn ${isEpilogueAct(scene.act) ? 'is-active' : ''}`,
            text: 'Epilogue',
        });
        epilogueBtn.addEventListener('click',  () => runAsyncCallback(async () => {
            const newVal = isEpilogueAct(scene.act) ? undefined : EPILOGUE_ACT;
            actInput.value = newVal !== undefined ? String(newVal) : '';
            await this.sceneManager.updateScene(scene.filePath, { act: newVal });
            scene.act = newVal;
            prologueBtn.classList.toggle('is-active', isPrologueAct(newVal));
            epilogueBtn.classList.toggle('is-active', isEpilogueAct(newVal));
        }));

        // Chapter
        const chGroup = acRow.createDiv();
        chGroup.createSpan({ cls: 'inspector-label', text: 'Chapter' });
        const chInput = chGroup.createEl('input', { attr: { type: 'text', placeholder: '#' } });
        styleInput(chInput);
        chInput.value = scene.chapter !== undefined ? String(scene.chapter) : '';
        chInput.addEventListener('change',  () => runAsyncCallback(async () => {
            const val = parseActChapterInput(chInput.value);
            if (typeof val === 'string' && actChapterHasIllegalPathChars(val)) {
                new Notice(`Chapter name contains characters that aren't allowed in folder names; they'll be replaced with "-".`);
            }
            await this.sceneManager.updateScene(scene.filePath, { chapter: val });
            scene.chapter = val;
        }));

        // Sequence
        const seqGroup = acRow.createDiv();
        seqGroup.createSpan({ cls: 'inspector-label', text: 'Sequence' });
        const seqInput = seqGroup.createEl('input', { attr: { type: 'number', placeholder: '#' } });
        styleInput(seqInput);
        seqInput.value = scene.sequence !== undefined ? String(scene.sequence) : '';
        seqInput.addEventListener('change',  () => runAsyncCallback(async () => {
            const val = seqInput.value.trim() ? Number(seqInput.value) : undefined;
            await this.sceneManager.updateScene(scene.filePath, { sequence: val });
            scene.sequence = val;
        }));

        // ── Chronological Order ──
        const chronoSection = this.container.createDiv('inspector-section');
        chronoSection.createSpan({ cls: 'inspector-label', text: 'Chronological order: ' });
        const chronoInput = chronoSection.createEl('input', { attr: { type: 'number', placeholder: 'Same as sequence if blank' } });
        styleInput(chronoInput);
        chronoInput.value = scene.chronologicalOrder !== undefined ? String(scene.chronologicalOrder) : '';
        chronoInput.addEventListener('change',  () => runAsyncCallback(async () => {
            const val = chronoInput.value.trim() ? Number(chronoInput.value) : undefined;
            await this.sceneManager.updateScene(scene.filePath, { chronologicalOrder: val });
            scene.chronologicalOrder = val;
        }));

        // ── Status dropdown (custom with Lucide icons) ──
        const statusSection = this.container.createDiv('inspector-section');
        statusSection.createSpan({ cls: 'inspector-label', text: 'Status: ' });
        
        const statusDropdown = statusSection.createDiv('inspector-status-dropdown');
        const currentStatus = scene.status || 'idea';
        const currentCfg = resolveStatusCfg(currentStatus);
        
        const statusButton = statusDropdown.createEl('button', {
            cls: 'inspector-status-button',
        });
        const btnIcon = statusButton.createSpan({ cls: 'inspector-status-icon' });
        obsidian.setIcon(btnIcon, currentCfg.icon);
        const btnChevron = statusButton.createSpan({ cls: 'inspector-status-chevron' });
        obsidian.setIcon(btnChevron, 'chevron-down');

        const statusMenu = statusDropdown.createDiv('inspector-status-menu');
        applyStaticStyleClasses(statusMenu, [{ property: "display", className: "sl-generated-style-display-none" }]);

        const statusValues = getStatusOrder();
        statusValues.forEach(s => {
            const cfg = resolveStatusCfg(s);
            const item = statusMenu.createDiv({
                cls: `inspector-status-item ${s === currentStatus ? 'active' : ''}`
            });
            const itemIcon = item.createSpan({ cls: 'inspector-status-icon' });
            obsidian.setIcon(itemIcon, cfg.icon);
            item.createSpan({ text: cfg.label });

            item.addEventListener('click', () => {
                applyStaticStyleClasses(statusMenu, [{ property: "display", className: "sl-generated-style-display-none" }]);
                this.onStatusChange(scene, s);
            });
        });

        statusButton.addEventListener('click', (e) => {
            e.stopPropagation();
            const isVisible = statusMenu.style.display !== 'none';
            applyStaticStyleClasses(statusMenu, [], { display: isVisible ? 'none' : 'block' });
        });

        // Close menu when clicking outside
        const closeMenu = (e: MouseEvent) => {
            if (!statusDropdown.contains(e.target as Node)) {
                applyStaticStyleClasses(statusMenu, [{ property: "display", className: "sl-generated-style-display-none" }]);
                activeDocument.removeEventListener('click', closeMenu);
            }
        };
        statusButton.addEventListener('click', () => {
            window.setTimeout(() => activeDocument.addEventListener('click', closeMenu), 0);
        });

        // ── Active / inactive ──
        const inactiveSection = this.container.createDiv('inspector-section inspector-inactive-section');
        const inactiveLabel = inactiveSection.createEl('label', { cls: 'inspector-checkbox-row' });
        const inactiveCheckbox = inactiveLabel.createEl('input', { type: 'checkbox' });
        inactiveCheckbox.checked = !!scene.inactive;
        inactiveLabel.createSpan({ text: 'Inactive scene' });
        inactiveSection.createDiv({
            cls: 'inspector-help-text',
            text: 'Inactive scenes stay in the project but are hidden from manuscript and exports by default.',
        });
        inactiveCheckbox.addEventListener('change',  () => runAsyncCallback(async () => {
            const inactive = inactiveCheckbox.checked;
            await this.sceneManager.updateScene(scene.filePath, { inactive });
            scene.inactive = inactive;
            this.onRefresh();
        }));

        // ── POV (autocomplete input) ──
        const povSection = this.container.createDiv('inspector-section');
        povSection.createSpan({ cls: 'inspector-label', text: 'PoV: ' });
        const povContainer = povSection.createDiv('inspector-pov-autocomplete');
        renderAutocompleteInput({
            container: povContainer,
            value: scene.pov || '',
            getSuggestions: () => {
                const allCharNames = this.sceneManager.queryService.getAllCharacters();
                // Also include characters from CharacterManager
                const cm = this.plugin.characterManager;
                const names = new Map<string, string>();
                for (const c of allCharNames) names.set(c.toLowerCase(), c);
                if (cm) {
                    for (const ch of cm.getAllCharacters()) {
                        if (!names.has(ch.name.toLowerCase())) names.set(ch.name.toLowerCase(), ch.name);
                    }
                }
                return this.sortByFrequency(Array.from(names.values()), 'character');
            },
            onChange:  (val) => runAsyncCallback(async () => {
                await this.sceneManager.updateScene(scene.filePath, { pov: val });
                scene.pov = val;
            }),
            placeholder: 'Search characters…',
        });

        // ── Characters (autocomplete tag-pill input) ──
        const charSection = this.container.createDiv('inspector-section');
        charSection.createSpan({ cls: 'inspector-label', text: 'Characters:' });
        const charPillContainer = charSection.createDiv('inspector-chip-list');

        renderTagPillInput({
            container: charPillContainer,
            values: scene.characters || [],
            getSuggestions: () => {
                const allCharNames = this.sceneManager.queryService.getAllCharacters();
                const cm = this.plugin.characterManager;
                const names = new Map<string, string>();
                for (const c of allCharNames) names.set(c.toLowerCase(), c);
                if (cm) {
                    for (const ch of cm.getAllCharacters()) {
                        if (!names.has(ch.name.toLowerCase())) names.set(ch.name.toLowerCase(), ch.name);
                    }
                }
                return this.sortByFrequency(Array.from(names.values()), 'character');
            },
            onChange:  (values) => runAsyncCallback(async () => {
                await this.sceneManager.updateScene(scene.filePath, { characters: values });
                scene.characters = values;
            }),
            placeholder: 'Add character…',
            highlightValue: scene.pov,
            highlightLabel: '(POV)',
        });

        // ── Location (autocomplete input) ──
        const locSection = this.container.createDiv('inspector-section');
        locSection.createSpan({ cls: 'inspector-label', text: 'Location: ' });
        const locContainer = locSection.createDiv('inspector-location-autocomplete');
        renderTagPillInput({
            container: locContainer,
            values: parseSceneLocations(scene.location),
            getSuggestions: () => this.getLocationNames(),
            onChange:  (values) => runAsyncCallback(async () => {
                const value = values.join(', ');
                await this.sceneManager.updateScene(scene.filePath, { location: value || undefined });
                scene.location = value || undefined;
            }),
            placeholder: 'Search locations…',
            getDisplayLabel: this.getLocationDisplayLabel(),
        });

        // ── Dynamic Codex sections (categories with showInSidebar) ──
        this.renderCodexSections(scene);

        // ── Timeline Mode / Strand ──
        const tmRow = this.container.createDiv('inspector-section');
        applyStaticStyleClasses(tmRow, [{ property: "display", className: "sl-generated-style-display-grid" }, { property: "grid-template-columns", className: "sl-generated-style-grid-template-columns-1fr-1fr" }, { property: "gap", className: "sl-generated-style-gap-8px" }]);

        const tmGroup = tmRow.createDiv();
        tmGroup.createSpan({ cls: 'inspector-label', text: 'Timeline mode' });
        const tmSelect = tmGroup.createEl('select');
        styleSelect(tmSelect);
        for (const m of TIMELINE_MODES) {
            const opt = tmSelect.createEl('option', { text: TIMELINE_MODE_LABELS[m], value: m });
            if ((scene.timeline_mode || 'linear') === m) opt.selected = true;
        }
        tmSelect.addEventListener('change',  () => runAsyncCallback(async () => {
            const val = tmSelect.value as TimelineMode;
            await this.sceneManager.updateScene(scene.filePath, { timeline_mode: val });
            scene.timeline_mode = val;
        }));

        const strandGroup = tmRow.createDiv();
        strandGroup.createSpan({ cls: 'inspector-label', text: 'Strand' });
        const strandInput = strandGroup.createEl('input', { attr: { type: 'text', placeholder: 'E.g. "1943", "outer"' } });
        styleInput(strandInput);
        strandInput.value = scene.timeline_strand || '';
        strandInput.addEventListener('change',  () => runAsyncCallback(async () => {
            const val = strandInput.value.trim() || undefined;
            await this.sceneManager.updateScene(scene.filePath, { timeline_strand: val });
            scene.timeline_strand = val;
        }));

        // ── Arc Point toggle ──
        const arcRow = this.container.createDiv('inspector-section');
        arcRow.addClass('inspector-arc-row');
        const arcToggleId = `arc-anchor-toggle-${crypto.randomUUID()}`;
        const arcCheckbox = arcRow.createEl('input', {
            attr: { type: 'checkbox', id: arcToggleId },
        });
        arcCheckbox.checked = !!scene.arcAnchor;
        arcCheckbox.addClass('inspector-arc-checkbox');
        const arcLabel = arcRow.createEl('label', {
            attr: { for: arcToggleId },
            text: 'Arc point',
        });
        arcLabel.addClass('inspector-arc-label');
        arcCheckbox.addEventListener('change',  () => runAsyncCallback(async () => {
            const val = arcCheckbox.checked;
            await this.sceneManager.updateScene(scene.filePath, { arcAnchor: val });
            scene.arcAnchor = val || undefined;
        }));
        renderRealizedByControl(this.container, this.plugin.app, this.sceneManager, scene, arcCheckbox, this.onRefresh);

        // ── Story Date / Time ──
        const dtRow = this.container.createDiv('inspector-section');
        applyStaticStyleClasses(dtRow, [{ property: "display", className: "sl-generated-style-display-grid" }, { property: "grid-template-columns", className: "sl-generated-style-grid-template-columns-1fr-1fr" }, { property: "gap", className: "sl-generated-style-gap-8px" }]);

        const dateGroup = dtRow.createDiv();
        dateGroup.createSpan({ cls: 'inspector-label', text: 'Story date' });
        const dateInput = dateGroup.createEl('input', { attr: { type: 'text', placeholder: 'E.g. 2026-02-17, day 3' } });
        styleInput(dateInput);
        dateInput.value = scene.storyDate || scene.timeline || '';
        dateInput.addEventListener('change',  () => runAsyncCallback(async () => {
            const val = dateInput.value.trim() || undefined;
            await this.sceneManager.updateScene(scene.filePath, { storyDate: val });
            scene.storyDate = val;
        }));

        const timeGroup = dtRow.createDiv();
        timeGroup.createSpan({ cls: 'inspector-label', text: 'Story time' });
        const timeInput = timeGroup.createEl('input', { attr: { type: 'text', placeholder: 'E.g. Morning, 14:00' } });
        styleInput(timeInput);
        timeInput.value = scene.storyTime || '';
        timeInput.addEventListener('change',  () => runAsyncCallback(async () => {
            const val = timeInput.value.trim() || undefined;
            await this.sceneManager.updateScene(scene.filePath, { storyTime: val });
            scene.storyTime = val;
        }));

        // ── Word count + Target ──
        const wcRow = this.container.createDiv('inspector-section');
        applyStaticStyleClasses(wcRow, [{ property: "display", className: "sl-generated-style-display-grid" }, { property: "grid-template-columns", className: "sl-generated-style-grid-template-columns-1fr-1fr" }, { property: "gap", className: "sl-generated-style-gap-8px" }]);

        const wcGroup = wcRow.createDiv();
        const useChars = this.plugin.settings.countUnit === 'chars';
        wcGroup.createSpan({ cls: 'inspector-label', text: useChars ? 'Characters' : 'Words' });
        const wcDisplay = wcGroup.createDiv();
        applyStaticStyleClasses(wcDisplay, [{ property: "margin-top", className: "sl-generated-style-margin-top-4px" }, { property: "font-size", className: "sl-generated-style-font-size-13px" }]);
        wcDisplay.textContent = String(useChars ? (scene.charcount || 0) : (scene.wordcount || 0));

        const targetGroup = wcRow.createDiv();
        targetGroup.createSpan({ cls: 'inspector-label', text: 'Target' });
        const targetInput = targetGroup.createEl('input', { attr: { type: 'number', placeholder: useChars ? '' : String(this.plugin.settings.defaultTargetWordCount || '') } });
        styleInput(targetInput);
        const currentTarget = useChars ? scene.target_charcount : scene.target_wordcount;
        targetInput.value = currentTarget ? String(currentTarget) : '';
        targetInput.addEventListener('change',  () => runAsyncCallback(async () => {
            const val = targetInput.value.trim() ? Number(targetInput.value) : undefined;
            if (useChars) {
                await this.sceneManager.updateScene(scene.filePath, { target_charcount: val });
                scene.target_charcount = val;
            } else {
                await this.sceneManager.updateScene(scene.filePath, { target_wordcount: val });
                scene.target_wordcount = val;
            }
        }));

        // ── Tags / Plotlines (autocomplete tag-pill input) ──
        const tagSection = this.container.createDiv('inspector-section');
        tagSection.createSpan({ cls: 'inspector-label', text: 'Plotlines / tags:' });
        const tagPillContainer = tagSection.createDiv('inspector-chip-list');
        applyStaticStyleClasses(tagPillContainer, [{ property: "margin-top", className: "sl-generated-style-margin-top-4px" }]);

        const allTagsSorted = this.sceneManager.queryService.getAllTags().sort();
        const plotlineColors = makePlotlineColorResolver(this.plugin, 'inspector');

        renderTagPillInput({
            container: tagPillContainer,
            values: scene.tags || [],
            getSuggestions: () => allTagsSorted,
            getColor: tag => plotlineColors?.has(tag) ? plotlineColors.color(tag) : undefined,
            onChange:  (values) => runAsyncCallback(async () => {
                await this.sceneManager.updateScene(scene.filePath, { tags: values });
                scene.tags = values;
            }),
            placeholder: 'Add plotline…',
        });

        // ── Synopsis (editable) ──
        // Same field that powers the standalone Synopsis tab/sidebar, but
        // exposed inline so users who keep the Details tab open can edit the
        // synopsis without flipping to the Synopsis tab. (User request,
        // v1.10.17.)
        {
            const synSection = this.container.createDiv('inspector-section');
            synSection.createSpan({ cls: 'inspector-label', text: 'Synopsis:' });
            const synInput = synSection.createEl('textarea', {
                cls: 'inspector-synopsis-input',
                attr: { placeholder: 'One- or two-sentence summary of the scene…', rows: '6' },
            });
            synInput.value = scene.synopsis || '';
            styleInput(synInput);
            applyStaticStyleClasses(synInput, [{ property: "padding", className: "sl-generated-style-padding-6px-8px" }, { property: "resize", className: "sl-generated-style-resize-vertical" }]);
            synInput.addEventListener('change',  () => runAsyncCallback(async () => {
                const val = synInput.value.trim() || undefined;
                await this.sceneManager.updateScene(scene.filePath, { synopsis: val });
                scene.synopsis = val;
            }));
        }

        // ── Scene Draft (body text — editable) ──
        {
            const descSection = this.container.createDiv('inspector-section');
            const draftHeader = descSection.createDiv('inspector-draft-header');
            draftHeader.createSpan({ cls: 'inspector-label', text: 'Scene draft:' });
            const previewToggle = draftHeader.createEl('button', {
                cls: 'clickable-icon inspector-draft-preview-toggle',
                attr: { type: 'button', title: 'Preview scene draft', 'aria-label': 'Preview scene draft' },
            });
            obsidian.setIcon(previewToggle, 'eye');
            const descInput = descSection.createEl('textarea', {
                cls: 'inspector-description-input',
                attr: { placeholder: 'Write your scene draft here…', rows: '12' },
            });
            descInput.value = scene.body || '';
            styleInput(descInput);
            applyStaticStyleClasses(descInput, [{ property: "padding", className: "sl-generated-style-padding-6px-8px" }, { property: "resize", className: "sl-generated-style-resize-vertical" }]);
            const draftPreview = descSection.createDiv('inspector-draft-preview markdown-rendered');
            applyStaticStyleClasses(draftPreview, [{ property: "display", className: "sl-generated-style-display-none" }]);

            previewToggle.addEventListener('click', () => {
                const previewIsVisible = draftPreview.style.display !== 'none';
                if (previewIsVisible) {
                    this.clearSceneDraftRenderComponent();
                    draftPreview.empty();
                    applyStaticStyleClasses(draftPreview, [{ property: "display", className: "sl-generated-style-display-none" }]);
                    applyStaticStyleClasses(descInput, [], { display: '' });
                    previewToggle.title = 'Preview scene draft';
                    previewToggle.setAttribute('aria-label', 'Preview scene draft');
                    obsidian.setIcon(previewToggle, 'eye');
                    descInput.focus();
                    return;
                }

                applyStaticStyleClasses(descInput, [{ property: "display", className: "sl-generated-style-display-none" }]);
                applyStaticStyleClasses(draftPreview, [{ property: "display", className: "sl-generated-style-display-block" }]);
                previewToggle.title = 'Edit scene draft';
                previewToggle.setAttribute('aria-label', 'Edit scene draft');
                obsidian.setIcon(previewToggle, 'pencil');
                void this.renderSceneDraftPreview(draftPreview, descInput.value, scene);
            });

            descInput.addEventListener('change',  () => runAsyncCallback(async () => {
                const val = descInput.value;
                await this.sceneManager.updateScene(scene.filePath, { body: val });
                scene.body = val;
            }));
        }

        // ── Detected in text (LinkScanner results) ──
        this.renderDetectedLinks(scene);

        // ── Conflict (editable) ──
        const conflictSection = this.container.createDiv('inspector-section');
        conflictSection.createSpan({ cls: 'inspector-label', text: 'Conflict:' });
        const conflictInput = conflictSection.createEl('textarea', {
            cls: 'inspector-conflict-input',
            attr: { placeholder: 'What is the main conflict?', rows: '12' },
        });
        conflictInput.value = scene.conflict || '';
        styleInput(conflictInput);
        applyStaticStyleClasses(conflictInput, [{ property: "padding", className: "sl-generated-style-padding-6px-8px" }, { property: "resize", className: "sl-generated-style-resize-vertical" }]);
        conflictInput.addEventListener('change',  () => runAsyncCallback(async () => {
            const val = conflictInput.value.trim() || undefined;
            await this.sceneManager.updateScene(scene.filePath, { conflict: val });
            scene.conflict = val;
        }));

        // ── Emotion (editable) ──
        const emotionSection = this.container.createDiv('inspector-section');
        emotionSection.createSpan({ cls: 'inspector-label', text: 'Emotion: ' });
        const emotionInput = emotionSection.createEl('input', {
            cls: 'inspector-emotion-input',
            attr: { type: 'text', placeholder: 'E.g. Tense, hopeful, melancholic' },
        });
        emotionInput.value = scene.emotion || '';
        styleInput(emotionInput);
        emotionInput.addEventListener('change',  () => runAsyncCallback(async () => {
            const val = emotionInput.value.trim() || undefined;
            await this.sceneManager.updateScene(scene.filePath, { emotion: val });
            scene.emotion = val;
        }));

        // Intensity slider (always shown, editable)
        const intensitySection = this.container.createDiv('inspector-section inspector-intensity');
        intensitySection.createSpan({ cls: 'inspector-label', text: 'Intensity: ' });
        const intensityRow = intensitySection.createDiv('inspector-intensity-row');
        const slider = intensityRow.createEl('input', {
            attr: {
                type: 'range',
                min: '-10',
                max: '10',
                step: '1',
                value: String(scene.intensity ?? 0),
            },
            cls: 'inspector-intensity-slider',
        });
        const valueLabel = intensityRow.createSpan({
            cls: 'inspector-intensity-value',
            text: this.formatIntensity(scene.intensity ?? 0),
        });
        slider.addEventListener('input', () => {
            const val = Number(slider.value);
            valueLabel.textContent = this.formatIntensity(val);
            valueLabel.className = 'inspector-intensity-value ' +
                (val > 0 ? 'intensity-positive' : val < 0 ? 'intensity-negative' : 'intensity-neutral');
        });
        slider.addEventListener('change',  () => runAsyncCallback(async () => {
            const val = Number(slider.value);
            await this.sceneManager.updateScene(scene.filePath, { intensity: val });
        }));
        // Set initial color class
        const initVal = scene.intensity ?? 0;
        valueLabel.className = 'inspector-intensity-value ' +
            (initVal > 0 ? 'intensity-positive' : initVal < 0 ? 'intensity-negative' : 'intensity-neutral');

        // ── Custom (universal) fields for scenes ──
        this.renderUniversalFields(scene);

        // Setup / Payoff tracking
        this.renderSetupPayoff(scene);

        // Editorial Notes / Revision Comments
        this.renderNotes(scene);

        // Snapshots / Version History
        this.renderSnapshots(scene);

        // Action buttons
        const actions = this.container.createDiv('inspector-actions');

        const editBtn = actions.createEl('button', {
            cls: 'mod-cta',
            text: 'Edit scene'
        });
        editBtn.addEventListener('click', () => this.onEdit(scene));

        const splitBtn = actions.createEl('button', {
            text: 'Split scene'
        });
        splitBtn.addEventListener('click', () => {
            new SplitSceneModal(this.plugin, scene, () => {
                // After split, hide inspector and refresh the board
                this.hide();
                this.onRefresh();
            }).open();
        });

        const deleteBtn = actions.createEl('button', {
            cls: 'mod-warning',
            text: 'Delete'
        });
        deleteBtn.addEventListener('click', () => {
            openConfirmModal(this.plugin.app, {
                title: 'Delete Scene',
                message: `Delete scene "${scene.title || 'Untitled'}"?`,
                confirmLabel: 'Delete',
                onConfirm: () => {
                    this.onDelete(scene);
                    this.hide();
                },
            });
        });
    }

    /**
     * Render custom (universal) fields for scenes.
     */
    private renderUniversalFields(scene: Scene): void {
        // Also gather templates from any section that targets scenes
        const allTemplates = this.plugin.fieldTemplates.getAll().filter(t => (t.category || 'character') === 'scene');

        if (allTemplates.length === 0 && !this.plugin.fieldTemplates) return;

        const section = this.container.createDiv('inspector-section inspector-universal-fields');
        const header = section.createDiv('inspector-universal-header');
        header.createSpan({ cls: 'inspector-label', text: 'Custom fields' });

        const addBtn = header.createEl('button', {
            cls: 'inspector-universal-add-btn clickable-icon',
            attr: { title: 'Add custom field', 'aria-label': 'Add custom field' },
        });
        obsidian.setIcon(addBtn, 'plus');
        addBtn.addEventListener('click', () => {
            const modal = new AddFieldModal(
                this.plugin.app,
                'Scene',
                null,
                 (template) => runAsyncCallback(async () => {
                    template.category = 'scene';
                    await this.plugin.fieldTemplates.add(template);
                    const fresh = this.sceneManager.getAllScenes().find(s => s.filePath === scene.filePath);
                    if (fresh) this.show(fresh);
                }),
                undefined,
                ['Scene'],
            );
            modal.open();
        });

        if (!scene.universalFields) scene.universalFields = {};

        for (const tpl of allTemplates) {
            this.renderSingleUniversalField(section, tpl, scene);
        }
    }

    /**
     * Render a single universal field input in the inspector.
     */
    private renderSingleUniversalField(
        parent: HTMLElement,
        tpl: UniversalFieldTemplate,
        scene: Scene,
    ): void {
        if (!scene.universalFields) scene.universalFields = {};
        // 1.10.43: `universalFields` values can be string | string[] | boolean | number.
        // `value` is the coerced string used by text / dropdown paths; the
        // checkbox path reads `rawValue` to detect the actual boolean.
        const rawValue = scene.universalFields[tpl.id];
        const value: string = typeof rawValue === 'string' || typeof rawValue === 'number'
            ? String(rawValue)
            : '';

        const row = parent.createDiv('inspector-universal-field-row');

        const labelWrap = row.createDiv('inspector-universal-label-wrap');
        labelWrap.createEl('label', { cls: 'inspector-label', text: tpl.label });

        const editBtn = labelWrap.createEl('button', {
            cls: 'inspector-universal-edit-btn clickable-icon',
            attr: { title: 'Edit or remove this field', 'aria-label': 'Edit field' },
        });
        obsidian.setIcon(editBtn, 'pencil');
        editBtn.addEventListener('click', () => {
            const modal = new AddFieldModal(
                this.plugin.app,
                tpl.section,
                tpl,
                 (updated) => runAsyncCallback(async () => {
                    await this.plugin.fieldTemplates.update(tpl.id, updated);
                    const fresh = this.sceneManager.getAllScenes().find(s => s.filePath === scene.filePath);
                    if (fresh) this.show(fresh);
                }),
                 () => runAsyncCallback(async () => {
                    await this.plugin.fieldTemplates.remove(tpl.id);
                    const fresh = this.sceneManager.getAllScenes().find(s => s.filePath === scene.filePath);
                    if (fresh) this.show(fresh);
                }),
                ['Scene'],
            );
            modal.open();
        });

        if (tpl.type === 'textarea') {
            const ta = row.createEl('textarea', {
                cls: 'inspector-universal-textarea',
                attr: { placeholder: tpl.placeholder || '', rows: '4' },
            });
            ta.value = String(value);
            ta.addEventListener('change',  () => runAsyncCallback(async () => {
                scene.universalFields![tpl.id] = ta.value.trim() || '';
                await this.sceneManager.updateScene(scene.filePath, { universalFields: { ...scene.universalFields } });
            }));
        } else if (tpl.type === 'dropdown') {
            const sel = row.createEl('select', { cls: 'inspector-universal-select' });
            sel.createEl('option', { text: tpl.placeholder || '— Select —', value: '' });
            for (const opt of tpl.options) {
                const o = sel.createEl('option', { text: opt, value: opt });
                if (value === opt) o.selected = true;
            }
            sel.addEventListener('change',  () => runAsyncCallback(async () => {
                scene.universalFields![tpl.id] = sel.value;
                await this.sceneManager.updateScene(scene.filePath, { universalFields: { ...scene.universalFields } });
            }));
        } else if (tpl.type === 'multi-select') {
            const raw = scene.universalFields[tpl.id];
            const selected: string[] = Array.isArray(raw) ? [...raw] : (typeof raw === 'string' && raw ? [raw] : []);

            const msContainer = row.createDiv('inspector-universal-multi');
            const pillsEl = msContainer.createDiv('inspector-universal-pills');

            const renderPills = () => {
                pillsEl.empty();
                for (const item of selected) {
                    const pill = pillsEl.createSpan({ cls: 'story-line-chip' });
                    pill.createSpan({ text: item });
                    const x = pill.createSpan({ cls: 'inspector-sp-remove', text: '×' });
                    x.addEventListener('click',  () => runAsyncCallback(async () => {
                        const idx = selected.indexOf(item);
                        if (idx >= 0) selected.splice(idx, 1);
                        scene.universalFields![tpl.id] = [...selected];
                        await this.sceneManager.updateScene(scene.filePath, { universalFields: { ...scene.universalFields } });
                        renderPills();
                    }));
                }
            };
            renderPills();

            const inputRow = msContainer.createDiv('inspector-universal-input-row');
            const msInput = inputRow.createEl('input', {
                cls: 'inspector-universal-input',
                type: 'text',
                attr: { placeholder: tpl.placeholder || 'Type to add…' },
            });
            msInput.addEventListener('keydown',  (e: KeyboardEvent) => runAsyncCallback(async () => {
                if (e.key === 'Enter' && msInput.value.trim()) {
                    e.preventDefault();
                    const val = msInput.value.trim();
                    if (!selected.includes(val)) {
                        selected.push(val);
                        scene.universalFields![tpl.id] = [...selected];
                        await this.sceneManager.updateScene(scene.filePath, { universalFields: { ...scene.universalFields } });
                        renderPills();
                    }
                    msInput.value = '';
                }
            }));
        } else if (tpl.type === 'checkbox') {
            const checked = rawValue === true || rawValue === 'true' || rawValue === 'yes';
            const wrap = row.createDiv('inspector-universal-checkbox-wrap');
            const cb = wrap.createEl('input', {
                cls: 'inspector-universal-checkbox',
                type: 'checkbox',
            });
            cb.checked = checked;
            cb.addEventListener('change',  () => runAsyncCallback(async () => {
                scene.universalFields![tpl.id] = cb.checked;
                await this.sceneManager.updateScene(scene.filePath, { universalFields: { ...scene.universalFields } });
            }));
        } else if (tpl.type === 'number') {
            const input = row.createEl('input', {
                cls: 'inspector-universal-input',
                type: 'number',
                attr: { placeholder: tpl.placeholder || '', step: 'any' },
            });
            input.value = value;
            input.addEventListener('input',  () => runAsyncCallback(async () => {
                const parsed = input.value.trim() === '' ? undefined : Number(input.value);
                if (parsed === undefined || !Number.isFinite(parsed)) delete scene.universalFields![tpl.id];
                else scene.universalFields![tpl.id] = parsed;
                await this.sceneManager.updateScene(scene.filePath, { universalFields: { ...scene.universalFields } });
            }));
        } else {
            // Default: text input
            const input = row.createEl('input', {
                cls: 'inspector-universal-input',
                type: 'text',
                attr: { placeholder: tpl.placeholder || '' },
            });
            input.value = String(value);
            input.addEventListener('change',  () => runAsyncCallback(async () => {
                scene.universalFields![tpl.id] = input.value.trim();
                await this.sceneManager.updateScene(scene.filePath, { universalFields: { ...scene.universalFields } });
            }));
        }
    }

    private renderSetupPayoffLabel(
        container: HTMLElement,
        setupScene: Scene,
        payoffScene: Scene,
        rawReference: string,
    ): void {
        const row = container.createDiv('inspector-sp-label-row');
        row.createSpan({ cls: 'inspector-sp-label-name', text: `${payoffScene.title}:` });
        const input = row.createEl('input', {
            cls: 'inspector-sp-label-input',
            attr: { type: 'text', placeholder: 'Optional payoff label' },
        });
        input.value = this.sceneManager.getSetupPayoffLabel(setupScene, payoffScene, rawReference) ?? '';
        input.setAttribute('aria-label', `Payoff label for ${payoffScene.title}`);
        input.addEventListener('change', () => {
            void this.sceneManager.setSetupPayoffLabel(setupScene, payoffScene, input.value);
        });
    }

    /**
     * Render the Setup / Payoff tracking section
     */
    private renderSetupPayoff(scene: Scene): void {
        const section = this.container.createDiv('inspector-section inspector-setup-payoff');
        section.createSpan({ cls: 'inspector-label', text: 'Setup / payoff:' });

        const allScenes = this.sceneManager.getAllScenes();
        const allSceneTitles = allScenes
            .filter(s => s.filePath !== scene.filePath)
            .map(s => s.title)
            .filter(Boolean);

        // --- "Sets up" (scenes this scene sets up) ---
        const payoffLabel = section.createDiv('inspector-sp-row');
        const payoffIcon = payoffLabel.createSpan();
        obsidian.setIcon(payoffIcon, 'arrow-right');
        payoffLabel.createSpan({ text: ' Sets up:', cls: 'inspector-sp-label' });

        const payoffContainer = section.createDiv('inspector-sp-list');
        renderTagPillInput({
            container: payoffContainer,
            values: scene.payoff_scenes || [],
            getSuggestions: () => allSceneTitles,
            onChange:  (values) => runAsyncCallback(async () => {
                const oldValues = scene.payoff_scenes || [];
                await this.sceneManager.updateScene(scene.filePath, { payoff_scenes: values });

                // Add reverse links for new entries
                for (const title of values) {
                    if (!oldValues.includes(title)) {
                        const targetScene = this.sceneManager.getAllScenes().find(s => s.title === title);
                        if (targetScene) {
                            const rev = targetScene.setup_scenes ? [...targetScene.setup_scenes] : [];
                            if (!rev.includes(scene.title)) {
                                rev.push(scene.title);
                                await this.sceneManager.updateScene(targetScene.filePath, { setup_scenes: rev });
                            }
                        }
                    }
                }
                // Remove reverse links for removed entries
                for (const title of oldValues) {
                    if (!values.includes(title)) {
                        const targetScene = allScenes.find(s => s.title === title);
                        if (targetScene) await this.sceneManager.setSetupPayoffLabel(scene, targetScene, '');
                        if (targetScene && targetScene.setup_scenes?.includes(scene.title)) {
                            const rev = targetScene.setup_scenes.filter(s => s !== scene.title);
                            await this.sceneManager.updateScene(targetScene.filePath, { setup_scenes: rev });
                        }
                    }
                }
                this.onRefresh();
            }),
            placeholder: 'Search scenes…',
        });

        const payoffLabels = section.createDiv('inspector-sp-labels');
        for (const title of scene.payoff_scenes || []) {
            const payoffScene = allScenes.find(s => s.title === title);
            if (payoffScene) this.renderSetupPayoffLabel(payoffLabels, scene, payoffScene, title);
        }

        // --- "Set up by" (scenes that set this one up) ---
        const setupLabel = section.createDiv('inspector-sp-row');
        const setupIcon = setupLabel.createSpan();
        obsidian.setIcon(setupIcon, 'arrow-left');
        setupLabel.createSpan({ text: ' Set up by:', cls: 'inspector-sp-label' });

        const setupContainer = section.createDiv('inspector-sp-list');
        renderTagPillInput({
            container: setupContainer,
            values: scene.setup_scenes || [],
            getSuggestions: () => allSceneTitles,
            onChange:  (values) => runAsyncCallback(async () => {
                const oldValues = scene.setup_scenes || [];
                await this.sceneManager.updateScene(scene.filePath, { setup_scenes: values });

                // Add reverse links for new entries
                for (const title of values) {
                    if (!oldValues.includes(title)) {
                        const sourceScene = this.sceneManager.getAllScenes().find(s => s.title === title);
                        if (sourceScene) {
                            const rev = sourceScene.payoff_scenes ? [...sourceScene.payoff_scenes] : [];
                            if (!rev.includes(scene.title)) {
                                rev.push(scene.title);
                                await this.sceneManager.updateScene(sourceScene.filePath, { payoff_scenes: rev });
                            }
                        }
                    }
                }
                // Remove reverse links for removed entries
                for (const title of oldValues) {
                    if (!values.includes(title)) {
                        const sourceScene = allScenes.find(s => s.title === title);
                        if (sourceScene) await this.sceneManager.setSetupPayoffLabel(sourceScene, scene, '');
                        if (sourceScene && sourceScene.payoff_scenes?.includes(scene.title)) {
                            const rev = sourceScene.payoff_scenes.filter(s => s !== scene.title);
                            await this.sceneManager.updateScene(sourceScene.filePath, { payoff_scenes: rev });
                        }
                    }
                }
                this.onRefresh();
            }),
            placeholder: 'Search scenes…',
        });

        const setupLabels = section.createDiv('inspector-sp-labels');
        for (const title of scene.setup_scenes || []) {
            const setupScene = allScenes.find(s => s.title === title);
            if (setupScene) this.renderSetupPayoffLabel(setupLabels, setupScene, scene, scene.title);
        }

        // Warning: dangling setup (this scene sets up something but the target doesn't exist)
        if (scene.payoff_scenes?.length) {
            const dangling = scene.payoff_scenes.filter(target => {
                const targetScene = allScenes.find(s => s.title === target);
                return !targetScene;
            });
            if (dangling.length > 0) {
                const warn = section.createDiv('inspector-sp-warning');
                const warnIcon = warn.createSpan();
                obsidian.setIcon(warnIcon, 'alert-triangle');
                warn.createSpan({ text: ` Missing payoff target: ${dangling.join(', ')}` });
            }
        }
    }

    /**
     * Render dynamic Codex sections for categories that have showInSidebar enabled.
     * Each enabled category gets a tag-pill input populated with codex entry names.
     */
    private renderCodexSections(scene: Scene): void {
        const codexMgr = this.plugin.codexManager;
        if (!codexMgr) return;

        const sidebarCatIds = this.plugin.settings.codexSidebarCategories || [];
        if (sidebarCatIds.length === 0) return;

        for (const catId of sidebarCatIds) {
            const catDef = codexMgr.getCategoryDef(catId);
            if (!catDef) continue;

            const section = this.container.createDiv('inspector-section');
            const labelRow = section.createDiv();
            applyStaticStyleClasses(labelRow, [{ property: "display", className: "sl-generated-style-display-flex" }, { property: "align-items", className: "sl-generated-style-align-items-center" }, { property: "gap", className: "sl-generated-style-gap-4px" }]);
            const iconEl = labelRow.createSpan();
            obsidian.setIcon(iconEl, catDef.icon);
            labelRow.createSpan({ cls: 'inspector-label', text: `${catDef.label}:` });

            const pillContainer = section.createDiv('inspector-chip-list');

            const currentLinks = scene.codexLinks?.[catId] || [];
            renderTagPillInput({
                container: pillContainer,
                values: currentLinks,
                getSuggestions: () => codexMgr.getEntries(catId).map(e => e.name),
                onChange:  (values) => runAsyncCallback(async () => {
                    if (!scene.codexLinks) scene.codexLinks = {};
                    scene.codexLinks[catId] = values;
                    await this.sceneManager.updateScene(scene.filePath, { codexLinks: scene.codexLinks });
                }),
                placeholder: `Add ${catDef.label.toLowerCase()}…`,
            });
        }
    }

    /**
     * Render detected wikilinks from scene body text (via LinkScanner).
     */
    private renderDetectedLinks(scene: Scene): void {
        const scanner = this.plugin.linkScanner;
        const result = scanner.getResult(scene.filePath) ?? scanner.scan(scene);

        if (result.links.length === 0) return;

        const overrides = this.plugin.settings.tagTypeOverrides;

        // Exclude links that are already listed in frontmatter characters / location / codexLinks
        const fmChars = new Set((scene.characters || []).map(c => c.toLowerCase()));
        const fmLocs = new Set(parseSceneLocations(scene.location).map(location => location.toLowerCase()));
        const fmCodex = new Set<string>();
        if (scene.codexLinks) {
            for (const names of Object.values(scene.codexLinks)) {
                for (const n of names) fmCodex.add(n.toLowerCase());
            }
        }
        // Issue #89 — user-marked "ignore in this scene"
        const ignored = new Set((scene.ignored_detections || []).map(n => n.toLowerCase()));
        const novel = result.links.filter(l => {
            const key = l.name.toLowerCase();
            if (ignored.has(key)) return false;
            if (l.type === 'character' && fmChars.has(key)) return false;
            if (l.type === 'location' && fmLocs.has(key)) return false;
            if (fmCodex.has(key)) return false;
            return true;
        });

        if (novel.length === 0) return;

        const section = this.container.createDiv('inspector-section inspector-detected-links');
        const headerRow = section.createDiv('inspector-detected-header');
        const hdrIcon = headerRow.createSpan();
        obsidian.setIcon(hdrIcon, 'scan-search');
        headerRow.createSpan({ cls: 'inspector-label', text: ' Detected in text' });

        const pillContainer = section.createDiv('inspector-detected-pills');
        const typeIcons: Record<string, string> = {
            character: 'user',
            location: 'map-pin',
            prop: 'gem',
            other: 'file-text',
        };
        // Add codex category icons
        const codexMgr = this.plugin.codexManager;
        if (codexMgr) {
            for (const cat of codexMgr.getCategories()) {
                typeIcons[`codex:${cat.id}`] = cat.icon;
            }
        }

        for (const link of novel) {
            const low = link.name.toLowerCase();
            const resolvedType = overrides[low] || link.type;
            const pill = pillContainer.createDiv(`inspector-detected-pill detected-type-${resolvedType}`);
            if (overrides[low]) pill.addClass('tag-overridden');
            const icon = pill.createSpan({ cls: 'inspector-detected-icon' });
            obsidian.setIcon(icon, typeIcons[resolvedType] || 'file-text');
            pill.createSpan({ text: link.name });

            // Right-click to override type
            pill.addEventListener('contextmenu', (e) => {
                e.preventDefault();
                e.stopPropagation();
                this.showTagTypeMenu(e, link.name, () => {
                    if (this.currentScene) this.render();
                });
            });
        }
    }

    /**
     * Show a context menu to override the type of a detected link / tag.
     */
    private showTagTypeMenu(e: MouseEvent, tagName: string, onUpdate: () => void): void {
        const low = tagName.toLowerCase();
        const current = this.plugin.settings.tagTypeOverrides[low];

        const types: { label: string; value: string | null; icon: string }[] = [
            { label: 'Prop', value: 'prop', icon: 'gem' },
            { label: 'Location', value: 'location', icon: 'map-pin' },
            { label: 'Character', value: 'character', icon: 'user' },
            { label: 'Other', value: 'other', icon: 'file-text' },
        ];

        // Add codex categories that are shown in sidebar
        const codexMgr = this.plugin.codexManager;
        const sidebarCatIds = this.plugin.settings.codexSidebarCategories || [];
        if (codexMgr) {
            for (const catId of sidebarCatIds) {
                const catDef = codexMgr.getCategoryDef(catId);
                if (catDef) {
                    types.push({ label: catDef.label, value: `codex:${catId}`, icon: catDef.icon });
                }
            }
        }

        types.push({ label: 'Reset to Auto', value: null, icon: 'rotate-ccw' });

        const menu = new obsidian.Menu();
        menu.addItem(item => item.setTitle(tagName).setDisabled(true));
        menu.addSeparator();
        // Issue #89 — Ignore this name in the current scene only
        const sceneForIgnore = this.currentScene;
        if (sceneForIgnore) {
            menu.addItem(item => {
                item.setTitle('Ignore in this scene')
                    .setIcon('eye-off')
                    .onClick(async () => {
                        const cur = sceneForIgnore.ignored_detections || [];
                        if (!cur.some(n => n.toLowerCase() === low)) {
                            const updated = [...cur, tagName];
                            await this.sceneManager.updateScene(sceneForIgnore.filePath, { ignored_detections: updated });
                            sceneForIgnore.ignored_detections = updated;
                        }
                        onUpdate();
                    });
            });
            menu.addSeparator();
        }
        for (const t of types) {
            menu.addItem(item => {
                item.setTitle(t.label)
                    .setIcon(t.icon)
                    .setChecked(t.value !== null && current === t.value)
                    .onClick(async () => {
                        if (t.value === null) {
                            delete this.plugin.settings.tagTypeOverrides[low];
                        } else if (t.value.startsWith('codex:')) {
                            // Add to scene.codexLinks for this category
                            const catId = t.value.slice(6);
                            const scene = this.currentScene;
                            if (scene) {
                                if (!scene.codexLinks) scene.codexLinks = {};
                                const arr = scene.codexLinks[catId] || [];
                                if (!arr.some(n => n.toLowerCase() === low)) {
                                    arr.push(tagName);
                                    scene.codexLinks[catId] = arr;
                                    await this.sceneManager.updateScene(scene.filePath, { codexLinks: scene.codexLinks });
                                }
                            }
                            // Also set the type override for display
                            this.plugin.settings.tagTypeOverrides[low] = t.value;
                        } else {
                            this.plugin.settings.tagTypeOverrides[low] = t.value;
                        }
                        await this.plugin.saveSettings();
                        onUpdate();
                    });
            });
        }
        menu.showAtMouseEvent(e);
    }

    /**
     * Render an editable editorial notes / revision comments section.
     * Uses an embedded CodeMirror editor for rich markdown editing,
     * plus an "Open notes file" button that creates/opens an external
     * .md file in the SceneNotes folder.
     */
    private renderNotes(scene: Scene): void {
        const section = this.container.createDiv('inspector-section inspector-notes');
        const labelRow = section.createDiv('inspector-notes-header');
        const icon = labelRow.createSpan();
        obsidian.setIcon(icon, 'message-square');
        labelRow.createSpan({ cls: 'inspector-label', text: ' Notes / comments' });

        // "Open notes file" button — creates/opens an external .md file
        const openFileBtn = labelRow.createEl('button', {
            cls: 'clickable-icon',
            attr: { title: 'Open as separate notes file', 'aria-label': 'Open notes file' },
        });
        obsidian.setIcon(openFileBtn, 'file-text');
        openFileBtn.addEventListener('click',  () => runAsyncCallback(async () => {
            await this.sceneManager.openSceneNotes(scene);
        }));

        const notesContainer = section.createDiv('inspector-notes-container');
        void this.renderInspectorNotesLive(notesContainer, scene);
    }

    /**
     * Live markdown notes: rendered preview by default.
     * Click to edit (textarea), blur to save & return to preview.
     * Checkboxes are interactive in preview mode.
     */
    private async renderSceneDraftPreview(container: HTMLElement, source: string, scene: Scene): Promise<void> {
        this.clearSceneDraftRenderComponent();
        const generation = this.sceneDraftRenderGeneration;
        container.empty();
        if (!source.trim()) {
            container.createDiv({ cls: 'inspector-draft-preview-empty', text: 'Nothing to preview.' });
            return;
        }

        const component = new obsidian.Component();
        component.load();
        this.sceneDraftRenderComponent = component;
        try {
            await obsidian.MarkdownRenderer.render(this.plugin.app, source, container, scene.filePath, component);
        } catch (error) {
            if (generation === this.sceneDraftRenderGeneration) {
                console.warn('StoryLine: scene draft preview failed to render', error);
                container.empty();
                container.createDiv({ cls: 'inspector-draft-preview-empty', text: 'Preview unavailable.' });
            }
        }
    }

    private async renderInspectorNotesLive(container: HTMLElement, scene: Scene): Promise<void> {
        const generation = ++this.notesRenderGeneration;
        this.clearMarkdownRenderComponent();
        container.empty();
        const notesText = await this.getCurrentSceneNotesText(scene);
        if (generation !== this.notesRenderGeneration) return;
        scene.notes = notesText || undefined;

        if (!notesText) {
            // Empty state — show a clickable placeholder that opens the editor
            const placeholder = container.createDiv('inspector-notes-live is-empty');
            placeholder.createDiv({ cls: 'inspector-notes-placeholder', text: 'Click to add notes…' });
            placeholder.addEventListener('click', () => {
                this.renderInspectorNotesEditor(container, scene, '');
            });
            return;
        }

        // Rendered markdown preview
        const previewEl = container.createDiv('inspector-notes-live is-preview');
        obsidian.MarkdownRenderer.render(
            this.plugin.app,
            notesText,
            previewEl,
            scene.filePath,
            this.createMarkdownRenderComponent(),
        );

        // Click on preview → switch to editor (but not on links/checkboxes)
        previewEl.addEventListener('click', (e) => {
            const target = e.target as HTMLElement;
            if (target.tagName === 'A' || target.tagName === 'INPUT') return;
            void this.getCurrentSceneNotesText(scene).then((currentNotes) => {
                this.renderInspectorNotesEditor(container, scene, currentNotes);
            });
        });

        // Interactive checkboxes
        previewEl.querySelectorAll('input[type="checkbox"]').forEach((cb) => {
            const checkbox = cb as HTMLInputElement;
            checkbox.addEventListener('click',  (e) => runAsyncCallback(async () => {
                e.preventDefault();
                e.stopPropagation();
                const checked = checkbox.checked;
                const notes = await this.getCurrentSceneNotesText(scene);
                const lines = notes.split('\n');
                let lineIdx = 0;
                let foundIdx = -1;
                for (const line of lines) {
                    const match = line.match(/^(\s*-\s*)\[([ xX])\]/);
                    if (match) {
                        if (previewEl.querySelectorAll('input[type="checkbox"]')[lineIdx] === checkbox) {
                            foundIdx = lines.indexOf(line);
                            break;
                        }
                        lineIdx++;
                    }
                }
                if (foundIdx >= 0) {
                    lines[foundIdx] = lines[foundIdx].replace(/- \[[ xX]\]/, checked ? '- [x]' : '- [ ]');
                    const newNotes = lines.join('\n');
                    await this.sceneManager.updateScene(scene.filePath, { notes: newNotes });
                    scene.notes = newNotes;
                    await this.sceneManager.writeSceneNotes(scene, newNotes ? `${newNotes}\n` : '');
                    void this.renderInspectorNotesLive(container, scene);
                }
            }));
        });
    }

    private renderInspectorNotesEditor(container: HTMLElement, scene: Scene, currentNotes: string): void {
        this.notesRenderGeneration++;
        this.clearMarkdownRenderComponent();
        container.empty();
        const editorEl = container.createDiv('inspector-notes-live is-editing');

        const textarea = editorEl.createEl('textarea', {
            cls: 'inspector-notes-textarea',
            attr: { placeholder: 'Write notes in Markdown — use - [ ] for checkboxes, **bold**, [[wikilinks]]', rows: '4' },
        });
        textarea.value = currentNotes;

        // Issue #84 — attach a wikilink autocomplete (`[[…]]`) so users
        // can quickly link to other notes from the comments field.
        const suggest = new WikilinkSuggest({ app: this.plugin.app, textareaEl: textarea });
        // Tear down the dropdown when the inspector re-renders.
        this.plugin.register(() => suggest.destroy());

        // Auto-focus
        window.requestAnimationFrame(() => textarea.focus());

        // Save on blur → return to live preview
        textarea.addEventListener('blur',  () => runAsyncCallback(async () => {
            const val = textarea.value;
            const trimmed = val.trim();
            await this.sceneManager.updateScene(scene.filePath, { notes: trimmed || undefined });
            scene.notes = trimmed || undefined;
            await this.sceneManager.writeSceneNotes(scene, trimmed ? `${trimmed}\n` : '');
            void this.renderInspectorNotesLive(container, scene);
        }));

        // Escape to finish editing
        textarea.addEventListener('keydown', (e) => {
            if (e.key === 'Escape') {
                e.preventDefault();
                textarea.blur();
            }
        });
    }

    private stripRedundantNotesHeadings(content: string, scene: Scene): string {
        const title = (scene.title || 'Untitled').trim();
        const lines = content.replace(/^\uFEFF/, '').split(/\r?\n/);
        let index = 0;
        while (index < lines.length && lines[index].trim() === '') index++;
        while (index < lines.length) {
            const trimmed = lines[index].trim();
            const text = trimmed.replace(/^#{1,6}\s+/, '').trim();
            const isHeading = /^#{1,6}\s+/.test(trimmed);
            const isRedundant = isHeading && (text === title || text === `Notes: ${title}` || text === 'Notes');
            if (!isRedundant) break;
            lines.splice(index, 1);
            while (index < lines.length && lines[index].trim() === '') lines.splice(index, 1);
        }
        return lines.join('\n').trimStart();
    }

    private async getCurrentSceneNotesText(scene: Scene): Promise<string> {
        // Issue #200 — read-only lookup so rendering a scene doesn't create an
        // empty notes file. The file is created lazily by writeSceneNotes()
        // when the user actually types something.
        const notesPath = this.sceneManager.getSceneNotesFile(scene);
        const notesFile = notesPath
            ? this.plugin.app.vault.getAbstractFileByPath(notesPath)
            : null;
        const fileNotes = notesFile instanceof obsidian.TFile
            ? await this.plugin.app.vault.read(notesFile)
            : (scene.notes ?? '');
        return this.stripRedundantNotesHeadings(fileNotes, scene).trim();
    }

    /**
     * Render the Snapshots / Version History section.
     */
    private renderSnapshots(scene: Scene): void {
        const section = this.container.createDiv('inspector-section inspector-snapshots');
        const headerRow = section.createDiv('inspector-snapshots-header');
        const hdrIcon = headerRow.createSpan();
        obsidian.setIcon(hdrIcon, 'history');
        headerRow.createSpan({ cls: 'inspector-label', text: ' Snapshots' });

        const saveBtn = headerRow.createEl('button', {
            cls: 'inspector-snapshot-save-btn clickable-icon',
            attr: { title: 'Save snapshot' },
        });
        obsidian.setIcon(saveBtn, 'save');

        const listEl = section.createDiv('inspector-snapshot-list');

        // Load existing snapshots
        const mgr = this.plugin.snapshotManager;
        const loadList = async () => {
            listEl.empty();
            const snapshots = await mgr.listSnapshots(scene.filePath);
            if (snapshots.length === 0) {
                listEl.createSpan({ cls: 'inspector-sp-empty', text: 'No snapshots yet' });
                return;
            }
            for (const snap of snapshots) {
                const row = listEl.createDiv('inspector-snapshot-row');
                const info = row.createDiv('inspector-snapshot-info');
                info.createSpan({ cls: 'inspector-snapshot-label', text: snap.label });
                const dateStr = snap.timestamp.split('T')[0];
                const wcStr = snap.wordcount ? ` · ${snap.wordcount}w` : '';
                info.createSpan({ cls: 'inspector-snapshot-meta', text: `${dateStr}${wcStr}` });

                const btns = row.createDiv('inspector-snapshot-btns');

                // View — open the snapshot file in a new tab so the user
                // can compare it side-by-side with the current scene before
                // deciding whether to restore.
                const viewBtn = btns.createEl('button', {
                    cls: 'clickable-icon',
                    attr: { title: 'Open snapshot in a new tab (compare)' },
                });
                obsidian.setIcon(viewBtn, 'file-text');
                viewBtn.addEventListener('click',  () => runAsyncCallback(async () => {
                    const file = this.plugin.app.vault.getAbstractFileByPath(snap.filePath);
                    if (file instanceof obsidian.TFile) {
                        const leaf = this.plugin.app.workspace.getLeaf('tab');
                        await leaf.openFile(file);
                    } else {
                        new obsidian.Notice('Snapshot file not found.');
                    }
                }));

                const restoreBtn = btns.createEl('button', {
                    cls: 'clickable-icon',
                    attr: { title: 'Restore this snapshot' },
                });
                obsidian.setIcon(restoreBtn, 'undo-2');
                restoreBtn.addEventListener('click', () => {
                    openConfirmModal(this.plugin.app, {
                        title: 'Restore Snapshot',
                        message: `Replace scene with snapshot "${snap.label}"? Save a snapshot first to avoid losing current content.`,
                        confirmLabel: 'Restore',
                        onConfirm: async () => {
                            await mgr.restoreSnapshot(snap.filePath, scene.filePath);
                            // Refresh scene from disk
                            const fresh = this.sceneManager.getAllScenes().find(s => s.filePath === scene.filePath);
                            if (fresh) this.show(fresh);
                        },
                    });
                });

                const delBtn = btns.createEl('button', {
                    cls: 'clickable-icon',
                    attr: { title: 'Delete snapshot' },
                });
                obsidian.setIcon(delBtn, 'trash-2');
                delBtn.addEventListener('click',  () => runAsyncCallback(async () => {
                    await mgr.deleteSnapshot(snap.filePath);
                    await loadList();
                }));
            }
        };

        saveBtn.addEventListener('click', () => {
            // Prompt for label
            const modal = new SnapshotLabelModal(this.plugin.app,  (label) => runAsyncCallback(async () => {
                await mgr.saveSnapshot(scene.filePath, label);
                await loadList();
            }));
            modal.open();
        });

        loadList();
    }

    /**
     * Collect all known location names from LocationManager + scene metadata.
     */
    private getLocationNames(): string[] {
        const names = new Map<string, string>(); // lowercase → display

        // From LocationManager on the plugin
        const lm = this.plugin.locationManager;
        if (lm) {
            for (const loc of lm.getAllLocations()) {
                const key = loc.name.toLowerCase();
                if (!names.has(key)) names.set(key, loc.name);
            }
        }

        // From scene metadata (catches locations not yet profiled)
        const sceneLocations = this.sceneManager.queryService.getUniqueValues('location');
        for (const name of sceneLocations) {
            const key = name.toLowerCase();
            if (!names.has(key)) names.set(key, name);
        }

        return this.sortByFrequency(Array.from(names.values()), 'location');
    }

    /**
     * Issue #238 feedback — sort suggestion names by frequency (most-used
     * first) when the setting is enabled, falling back to alphabetical.
     */
    private sortByFrequency(names: string[], kind: 'character' | 'location'): string[] {
        if (this.plugin.settings.sortByFrequency !== true) {
            return names.sort((a, b) => a.toLowerCase().localeCompare(b.toLowerCase()));
        }
        const freq = kind === 'character'
            ? this.sceneManager.queryService.getCharacterFrequencies()
            : this.sceneManager.queryService.getLocationFrequencies();
        return names.sort((a, b) => {
            const fa = freq.get(a.toLowerCase()) || 0;
            const fb = freq.get(b.toLowerCase()) || 0;
            if (fa !== fb) return fb - fa;
            return a.toLowerCase().localeCompare(b.toLowerCase());
        });
    }

    /**
     * Build a display-label function for locations (e.g., "Parent > Child").
     */
    private getLocationDisplayLabel(): (value: string) => string {
        const lm = this.plugin.locationManager;
        if (!lm) return (v) => v;
        const displayMap = lm.getDisplayNameMap();
        return (value: string) => displayMap.get(value) || value;
    }
}

/**
 * Simple modal to enter a snapshot label
 */
class SnapshotLabelModal extends Modal {
    private onSubmit: (label: string) => void;

    constructor(app: App, onSubmit: (label: string) => void) {
        super(app);
        this.onSubmit = onSubmit;
    }

    onOpen(): void {
        const { contentEl } = this;
        contentEl.createEl('h3', { text: 'Save snapshot' });
        contentEl.createEl('p', { text: 'Enter a name for this snapshot (e.g. "before major rewrite")' });

        const input = contentEl.createEl('input', {
            attr: { type: 'text', placeholder: 'Snapshot label…' },
            cls: 'snapshot-label-input',
        });
        applyStaticStyleClasses(input, [{ property: "width", className: "sl-generated-style-width-100" }, { property: "margin-bottom", className: "sl-generated-style-margin-bottom-12px" }]);
        window.setTimeout(() => input.focus(), 50);

        const btnRow = contentEl.createDiv({ cls: 'snapshot-label-btns' });
        applyStaticStyleClasses(btnRow, [{ property: "display", className: "sl-generated-style-display-flex" }, { property: "gap", className: "sl-generated-style-gap-8px" }, { property: "justify-content", className: "sl-generated-style-justify-content-flex-end" }]);

        const cancelBtn = btnRow.createEl('button', { text: 'Cancel' });
        cancelBtn.addEventListener('click', () => this.close());

        const saveBtn = btnRow.createEl('button', { text: 'Save', cls: 'mod-cta' });
        const doSave = () => {
            const label = input.value.trim() || `Snapshot ${new Date().toLocaleDateString()}`;
            this.onSubmit(label);
            this.close();
        };
        saveBtn.addEventListener('click', doSave);
        input.addEventListener('keydown', (e) => {
            if (e.key === 'Enter') doSave();
        });
    }

    onClose(): void {
        this.contentEl.empty();
    }
}
/* eslint-enable @typescript-eslint/no-floating-promises -- end of file-wide suppression block opened at line 1 */
