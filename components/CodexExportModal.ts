/* eslint-disable @typescript-eslint/no-misused-promises -- Obsidian settings callbacks intentionally start async exports. */
import { Modal, Notice, Setting } from 'obsidian';
import type SceneCardsPlugin from '../main';
import { CodexExportService, type CodexExportSelection } from '../services/CodexExportService';

export class CodexExportModal extends Modal {
    private plugin: SceneCardsPlugin;
    private service: CodexExportService;

    constructor(plugin: SceneCardsPlugin) {
        super(plugin.app);
        this.plugin = plugin;
        this.service = new CodexExportService(plugin);
    }

    onOpen(): void {
        const { contentEl } = this;
        contentEl.empty();
        contentEl.addClass('storyline-export-modal');
        this.modalEl.addClass('mod-storyline-export');
        contentEl.createEl('h2', { text: 'Export Codex' });

        const project = this.plugin.sceneManager.activeProject;
        if (!project) {
            contentEl.createEl('p', { text: 'No active project. Open a project first.' });
            return;
        }

        contentEl.createEl('p', { text: `Project: ${project.title}`, cls: 'storyline-export-project-name' });
        const selection: CodexExportSelection = {
            characters: true,
            worlds: true,
            locations: true,
            codex: this.service.getCategoryOptions().map(category => category.id),
        };

        new Setting(contentEl)
            .setName('Characters')
            .addToggle(toggle => toggle.setValue(selection.characters).onChange(value => { selection.characters = value; }));
        new Setting(contentEl)
            .setName('Worlds')
            .addToggle(toggle => toggle.setValue(selection.worlds).onChange(value => { selection.worlds = value; }));
        new Setting(contentEl)
            .setName('Locations')
            .addToggle(toggle => toggle.setValue(selection.locations).onChange(value => { selection.locations = value; }));

        const categories = this.service.getCategoryOptions();
        if (categories.length) contentEl.createEl('h3', { text: 'Codex Categories' });
        for (const category of categories) {
            new Setting(contentEl)
                .setName(category.label)
                .addToggle(toggle => toggle.setValue(true).onChange(value => {
                    selection.codex = value
                        ? Array.from(new Set([...selection.codex, category.id]))
                        : selection.codex.filter(id => id !== category.id);
                }));
        }

        const actions = contentEl.createDiv({ cls: 'storyline-export-actions' });
        const exportButton = actions.createEl('button', { text: 'Export', cls: 'mod-cta' });
        exportButton.setAttr('type', 'button');
        exportButton.addEventListener('click', async () => {
            if (!selection.characters && !selection.worlds && !selection.locations && selection.codex.length === 0) {
                new Notice('Select at least one Codex group to export.');
                return;
            }
            exportButton.disabled = true;
            exportButton.textContent = 'Exporting…';
            try {
                await this.service.export(selection);
                this.close();
            } catch (error) {
                new Notice(`Codex export failed: ${String(error)}`);
                exportButton.disabled = false;
                exportButton.textContent = 'Export';
            }
        });

        const cancelButton = actions.createEl('button', { text: 'Cancel' });
        cancelButton.setAttr('type', 'button');
        cancelButton.addEventListener('click', () => this.close());
    }

    onClose(): void {
        this.contentEl.empty();
    }
}