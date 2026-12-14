import { ItemView, TFile, WorkspaceLeaf } from 'obsidian';
import { renderViewSwitcher } from '../components/ViewSwitcher';
import { applyMobileClass } from '../components/MobileAdapter';
import { BOARD_VIEW_TYPE, SERIES_DASHBOARD_VIEW_TYPE } from '../constants';
import type { StoryLineProject } from '../models/StoryLineProject';
import type { SeriesBookSummary } from '../services/SeriesManager';
import type SceneCardsPlugin from '../main';
import { SceneManager } from '../services/SceneManager';

/** Read-only overview of the books and writing progress in the active series. */
export class SeriesDashboardView extends ItemView {
    private plugin: SceneCardsPlugin;
    private sceneManager: SceneManager;
    private rootContainer: HTMLElement | null = null;
    private renderVersion = 0;

    constructor(leaf: WorkspaceLeaf, plugin: SceneCardsPlugin, sceneManager: SceneManager) {
        super(leaf);
        this.plugin = plugin;
        this.sceneManager = sceneManager;
    }

    getViewType(): string {
        return SERIES_DASHBOARD_VIEW_TYPE;
    }

    getDisplayText(): string {
        return this.plugin.seriesManager.getActiveSeriesFolder() ? 'StoryLine - Series' : 'StoryLine - Series Dashboard';
    }

    getIcon(): string {
        return 'library';
    }

    async onOpen(): Promise<void> {
        this.plugin.storyLeaf = this.leaf;
        const container = this.containerEl.children[1] as HTMLElement;
        container.empty();
        container.addClass('sl-series-dashboard');
        applyMobileClass(container);
        this.rootContainer = container;
        await this.sceneManager.initialize();
        await this.renderView();
    }

    async refresh(): Promise<void> {
        await this.renderView();
    }

    private async renderView(): Promise<void> {
        const container = this.rootContainer;
        if (!container) return;
        const renderVersion = ++this.renderVersion;
        container.empty();

        const toolbar = container.createDiv('story-line-toolbar');
        const titleRow = toolbar.createDiv('story-line-title-row');
        titleRow.createEl('h3', { cls: 'story-line-view-title', text: 'StoryLine' });
        renderViewSwitcher(toolbar, SERIES_DASHBOARD_VIEW_TYPE, this.plugin, this.leaf);

        const content = container.createDiv('sl-series-dashboard__content');
        const seriesFolder = this.sceneManager.getSeriesFolder();
        if (!seriesFolder) {
            content.createEl('p', {
                cls: 'sl-series-dashboard__empty',
                text: 'The active project is not part of a series.',
            });
            return;
        }

        const metadata = await this.plugin.seriesManager.loadSeriesMetadata(seriesFolder);
        if (!metadata || renderVersion !== this.renderVersion) return;
        const books = await this.plugin.seriesManager.getSeriesBookSummaries(seriesFolder, metadata);
        if (renderVersion !== this.renderVersion) return;

        const totalScenes = books.reduce((total, book) => total + book.scenes, 0);
        const totalWords = books.reduce((total, book) => total + book.words, 0);
        const header = content.createDiv('sl-series-dashboard__header');
        header.createEl('h2', { text: metadata.name });
        header.createEl('p', {
            text: `${books.length} books · ${totalScenes.toLocaleString()} scenes · ${totalWords.toLocaleString()} words`,
        });

        const summary = content.createDiv('sl-series-dashboard__summary');
        this.renderSummaryValue(summary, 'Books', String(books.length));
        this.renderSummaryValue(summary, 'Scenes', totalScenes.toLocaleString());
        this.renderSummaryValue(summary, 'Words', totalWords.toLocaleString());

        const list = content.createDiv('sl-series-dashboard__books');
        if (books.length === 0) {
            list.createEl('p', { cls: 'sl-series-dashboard__empty', text: 'No books are listed in this series.' });
            return;
        }
        for (const [index, book] of books.entries()) this.renderBook(list, book, index);
    }

    private renderBook(parent: HTMLElement, book: SeriesBookSummary, index: number): void {
        const row = parent.createDiv('sl-series-dashboard__book');
        const coverFile = book.project.coverImage
            ? this.app.vault.getAbstractFileByPath(book.project.coverImage)
            : null;
        if (coverFile instanceof TFile) {
            row.createEl('img', {
                cls: 'sl-series-dashboard__cover',
                attr: {
                    src: this.app.vault.getResourcePath(coverFile),
                    alt: `${book.project.title} cover`,
                    loading: 'lazy',
                },
            });
        } else {
            row.createDiv({
                cls: 'sl-series-dashboard__cover-fallback',
                text: String(index + 1).padStart(2, '0'),
            });
        }

        const details = row.createDiv('sl-series-dashboard__book-details');
        details.createEl('h3', { text: book.project.title });
        const actCount = book.acts.size;
        const chapterCount = book.chapters.size;
        details.createEl('p', {
            cls: 'sl-series-dashboard__book-structure',
            text: `${book.scenes.toLocaleString()} scenes · ${actCount} acts · ${chapterCount} chapters`,
        });
        const statuses = Array.from(book.statuses.entries())
            .sort((a, b) => b[1] - a[1])
            .map(([status, count]) => `${count} ${status}`)
            .join(' · ');
        if (statuses) details.createEl('p', { cls: 'sl-series-dashboard__book-statuses', text: statuses });

        const goal = book.project.wordGoal ?? this.plugin.settings.projectWordGoal;
        const progress = goal > 0 ? Math.round((book.words / goal) * 100) : 0;
        const progressArea = row.createDiv('sl-series-dashboard__progress');
        progressArea.createEl('strong', { text: `${book.words.toLocaleString()} words` });
        progressArea.createSpan({
            text: `${book.project.wordGoal ? 'Book goal' : 'Default goal'} · ${goal.toLocaleString()}`,
        });
        const track = progressArea.createDiv('sl-series-dashboard__track');
        const fill = track.createDiv('sl-series-dashboard__fill');
        fill.style.width = `${Math.max(0, Math.min(100, progress))}%`;
        fill.setAttribute('aria-label', `${progress}% of goal`);
        progressArea.createSpan({ text: `${progress}%` });

        const openButton = row.createEl('button', {
            cls: 'sl-series-dashboard__open',
            text: 'Open book',
        });
        openButton.addEventListener('click', () => { void this.openBook(book.project); });
    }

    private renderSummaryValue(parent: HTMLElement, label: string, value: string): void {
        const item = parent.createDiv('sl-series-dashboard__summary-item');
        item.createEl('strong', { text: value });
        item.createSpan({ text: label });
    }

    private async openBook(project: StoryLineProject): Promise<void> {
        await this.sceneManager.setActiveProject(project);
        await this.leaf.setViewState({ type: BOARD_VIEW_TYPE, active: true, state: {} });
        await this.app.workspace.revealLeaf(this.leaf);
    }
}