/* eslint-disable @typescript-eslint/no-unsafe-member-access, @typescript-eslint/no-unsafe-assignment, @typescript-eslint/no-unsafe-argument, @typescript-eslint/no-unnecessary-type-assertion -- Obsidian's API surface and several untyped third-party libraries force dynamic dispatch; matching enable at end of file */
import { StoryLineProject, deriveProjectFolders, deriveProjectFoldersFromFilePath } from '../models/StoryLineProject';
import { MetadataParser, setWordcountLocale, setSceneTitleToStemMap } from './MetadataParser';
import { normalizeStoryLineLocale, resolveLocale, DEFAULT_STORYLINE_LOCALE, AUTO_DETECT_LOCALE, type StoryLineLocale } from '../utils/locale';
import { UndoManager } from './UndoManager';
import { SceneQueryService, ISceneStore } from './SceneQueryService';
import { formatActChapterPrefix, sanitizeActChapterForPath, compareActChapter } from '../utils/actChapter';
import type SceneCardsPlugin from '../main';
import { App, Notice, TFile, TFolder, normalizePath, parseYaml, stringifyYaml } from 'obsidian';
import { BeatSheetTemplate, FilterPreset, Scene, SceneFilter, SceneStatus, SortConfig, getStatusOrder } from '../models/Scene';
import { getVaultMarkdownFiles } from '../utils/vault';
import { normalizeVolumes } from '../utils/volumes';

/**
 * Normalize a frontmatter `acts` / `chapters` value into a clean sorted
 * number array. Accepts arrays, single numbers, or comma-separated strings
 * (which can appear after a sync conflict mangles the YAML). Issue #176.
 */
function normalizeActChapterList(raw: unknown): number[] {
    if (raw == null) return [];
    let arr: unknown[] = [];
    if (Array.isArray(raw)) {
        arr = raw;
    } else if (typeof raw === 'number' && Number.isFinite(raw)) {
        arr = [raw];
    } else if (typeof raw === 'string') {
        // Tolerate "1,2,3" or "1 - 5" style strings from corrupted frontmatter.
        const rangeMatch = raw.match(/^(\d+)\s*-\s*(\d+)$/);
        if (rangeMatch) {
            const lo = parseInt(rangeMatch[1], 10);
            const hi = parseInt(rangeMatch[2], 10);
            for (let i = Math.min(lo, hi); i <= Math.max(lo, hi); i++) arr.push(i);
        } else {
            arr = raw.split(',').map(s => s.trim());
        }
    } else {
        return [];
    }
    const nums = arr
        .map(v => Number(v))
        .filter(n => Number.isFinite(n))
        .map(n => Math.trunc(n));
    return Array.from(new Set(nums)).sort((a, b) => a - b);
}

interface SceneUpdateOptions {
    /** Move/rename the backing file as part of an explicit scene move. */
    moveFile?: boolean;
}

export interface SceneFilenameSyncChange {
    currentPath: string;
    newPath: string;
}

/**
 * Manages CRUD operations, indexing, and project management for scenes.
 *
 * Query/filter/sort/statistics logic is delegated to SceneQueryService.
 * SceneManager implements ISceneStore to provide read-only scene access.
 */
export class SceneManager implements ISceneStore {
    private app: App;
    private plugin: SceneCardsPlugin;
    private scenes: Map<string, Scene> = new Map();
    private projects: Map<string, StoryLineProject> = new Map();
    private initialized = false;
    private _activeProject: StoryLineProject | null = null;
    public undoManager: UndoManager;
    /** Read-only query service for filtering, sorting, aggregation */
    public readonly queryService: SceneQueryService;
    /** Monotonically increasing version — bumped on every scene mutation */
    private _cacheVersion = 0;
    get cacheVersion(): number { return this._cacheVersion; }
    /** Secondary index: tag → set of filePaths */
    private _tagIndex: Map<string, Set<string>> = new Map();
    /** Secondary index: plotline/tag list for fast reverse lookup */
    getScenesByTag(tag: string): Scene[] {
        const paths = this._tagIndex.get(tag);
        if (!paths) return [];
        const result: Scene[] = [];
        for (const p of paths) {
            const s = this.scenes.get(p);
            if (s) result.push(s);
        }
        return result;
    }
    /** Bump version and rebuild tag index for a single scene */
    private bumpVersion(filePath?: string): void {
        this._cacheVersion++;
        if (filePath) {
            // Remove old tag entries for this path
            for (const [, paths] of this._tagIndex) paths.delete(filePath);
            // Re-add from current scene
            const scene = this.scenes.get(filePath);
            if (scene?.tags) {
                for (const t of scene.tags) {
                    let set = this._tagIndex.get(t);
                    if (!set) { set = new Set(); this._tagIndex.set(t, set); }
                    set.add(filePath);
                }
            }
        } else {
            // Full rebuild (used after initialize/clear)
            this._tagIndex.clear();
            for (const [fp, scene] of this.scenes) {
                if (scene.tags) {
                    for (const t of scene.tags) {
                        let set = this._tagIndex.get(t);
                        if (!set) { set = new Set(); this._tagIndex.set(t, set); }
                        set.add(fp);
                    }
                }
            }
        }
    }

    constructor(app: App, plugin: SceneCardsPlugin) {
        this.app = app;
        this.plugin = plugin;
        this.undoManager = new UndoManager(app);
        this.queryService = new SceneQueryService(this);
    }

    // ── ISceneStore implementation ─────────────────────────

    /** Raw iterator over all scenes (for ISceneStore) */
    sceneValues(): Iterable<Scene> {
        return this.scenes.values();
    }

    // ────────────────────────────────────
    //  Project management
    // ────────────────────────────────────

    /** Get all discovered projects */
    getProjects(): StoryLineProject[] {
        return Array.from(this.projects.values());
    }

    /**
     * Find the project that owns an entity file path.
     *
     * A series-level Codex folder can belong to several projects, so the
     * active project wins when it is one of the matching projects.
     */
    getProjectForFile(filePath: string): StoryLineProject | null {
        const normalizedPath = normalizePath(filePath);
        const matches = this.getProjects()
            .map(project => {
                const folders = [
                    project.characterFolder,
                    project.locationFolder,
                    project.codexFolder,
                ];
                if (project.seriesId || project.seriesUuid) {
                    const baseFolder = deriveProjectFoldersFromFilePath(project.filePath).baseFolder;
                    const parentFolder = baseFolder.substring(0, baseFolder.lastIndexOf('/'));
                    folders.push(`${parentFolder}/Codex`);
                }
                const matchingFolder = folders
                    .map(folder => normalizePath(folder))
                    .filter(folder => this.isWithinFolder(normalizedPath, folder))
                    .sort((a, b) => b.length - a.length)[0];
                return matchingFolder ? { project, specificity: matchingFolder.length } : null;
            })
            .filter((match): match is { project: StoryLineProject; specificity: number } => match !== null)
            .sort((a, b) => b.specificity - a.specificity || a.project.filePath.localeCompare(b.project.filePath));

        const activePath = this._activeProject?.filePath;
        if (activePath) {
            const activeMatch = matches.find(match => match.project.filePath === activePath);
            if (activeMatch) return activeMatch.project;
        }
        return matches[0]?.project ?? null;
    }

    /** Get the currently active project (may be null) */
    get activeProject(): StoryLineProject | null {
        return this._activeProject;
    }

    /** Computed scene folder for the active project (falls back to derived default) */
    getSceneFolder(): string {
        if (this._activeProject) return this._activeProject.sceneFolder;
        const root = this.plugin.settings.storyLineRoot;
        return `${root}/Scenes`;
    }

    /** Computed character folder for the active project (series-aware) */
    getCharacterFolder(): string {
        if (this._activeProject?.seriesId || this._activeProject?.seriesUuid) {
            return normalizePath(`${this.getSeriesCodexFolder()}/Characters`);
        }
        if (this._activeProject) return this._activeProject.characterFolder;
        const root = this.plugin.settings.storyLineRoot;
        return `${root}/Characters`;
    }

    /** Computed location folder for the active project (series-aware) */
    getLocationFolder(): string {
        if (this._activeProject?.seriesId || this._activeProject?.seriesUuid) {
            return normalizePath(`${this.getSeriesCodexFolder()}/Locations`);
        }
        if (this._activeProject) return this._activeProject.locationFolder;
        const root = this.plugin.settings.storyLineRoot;
        return `${root}/Locations`;
    }

    /** Computed codex folder for the active project (series-aware) */
    getCodexFolder(): string {
        if (this._activeProject?.seriesId || this._activeProject?.seriesUuid) {
            return this.getSeriesCodexFolder();
        }
        if (this._activeProject) return this._activeProject.codexFolder;
        const root = this.plugin.settings.storyLineRoot;
        return `${root}/Codex`;
    }

    /** Computed notes folder for the active project (corkboard sticky notes) */
    getNotesFolder(): string {
        if (this._activeProject) return this._activeProject.notesFolder;
        const root = this.plugin.settings.storyLineRoot;
        return `${root}/Notes`;
    }

    /** Computed scene notes folder for the active project (external per-scene notes files) */
    getSceneNotesFolder(): string {
        if (this._activeProject) return this._activeProject.sceneNotesFolder;
        const root = this.plugin.settings.storyLineRoot;
        return `${root}/SceneNotes`;
    }

    /** Computed archive folder for the active project (cut / archived scenes) */
    getArchiveFolder(): string {
        if (this._activeProject) return this._activeProject.archiveFolder;
        const root = this.plugin.settings.storyLineRoot;
        return `${root}/Archive`;
    }

    /**
     * Return the series-level Codex folder (parent of book folder + `/Codex`).
     * Only meaningful when the active project has a seriesId.
     */
    getSeriesCodexFolder(): string {
        if (this._activeProject) {
            const base = deriveProjectFoldersFromFilePath(this._activeProject.filePath).baseFolder;
            const parentDir = base.substring(0, base.lastIndexOf('/'));
            return normalizePath(`${parentDir}/Codex`);
        }
        return `${this.plugin.settings.storyLineRoot}/Codex`;
    }

    /**
     * Return the series folder (parent of the book folder).
     * Only meaningful when the active project has a seriesId.
     */
    getSeriesFolder(): string | null {
        if (this._activeProject?.seriesId || this._activeProject?.seriesUuid) {
            const base = deriveProjectFoldersFromFilePath(this._activeProject.filePath).baseFolder;
            return base.substring(0, base.lastIndexOf('/'));
        }
        return null;
    }

    /**
     * Return the per-project Characters folder, regardless of series
     * redirection. Used by the Promote / Demote actions and by the
     * series-aware multi-folder scan so book-only characters can live
     * alongside series-shared ones.
     */
    getProjectLocalCharacterFolder(): string | null {
        if (!this._activeProject) return null;
        return normalizePath(this._activeProject.characterFolder);
    }

    /**
     * Return the per-project Locations folder, regardless of series
     * redirection. See {@link getProjectLocalCharacterFolder}.
     */
    getProjectLocalLocationFolder(): string | null {
        if (!this._activeProject) return null;
        return normalizePath(this._activeProject.locationFolder);
    }

    /**
     * Title of the active project — used as the "book name" for the
     * `books?: string[]` membership field on series-shared characters
     * and locations. Returns null when no project is active.
     */
    getCurrentBookTitle(): string | null {
        return this._activeProject?.title ?? null;
    }

    /** Stable UUID used by Scribe and preferred for cross-book membership. */
    getCurrentBookId(): string | null {
        return this._activeProject?.bookId ?? null;
    }

    getProjectRelativeSceneId(filePath: string): string {
        const projectBase = this._activeProject
            ? deriveProjectFoldersFromFilePath(this._activeProject.filePath).baseFolder
            : this.plugin.settings.storyLineRoot;
        const normalizedBase = normalizePath(projectBase).replace(/\/+$/, '');
        const normalizedPath = normalizePath(filePath);
        return normalizedBase && normalizedPath.startsWith(`${normalizedBase}/`)
            ? normalizedPath.substring(normalizedBase.length + 1)
            : normalizedPath;
    }

    getSetupPayoffLabel(setupScene: Scene, payoffScene: Scene, rawReference?: string): string | undefined {
        const labels = setupScene.setup_payoff_labels;
        if (!labels) return undefined;
        const payoffId = this.getProjectRelativeSceneId(payoffScene.filePath);
        return labels[payoffId] || labels[payoffScene.title] || (rawReference ? labels[rawReference] : undefined);
    }

    async setSetupPayoffLabel(setupScene: Scene, payoffScene: Scene, rawLabel: string): Promise<void> {
        const currentSetup = this.scenes.get(setupScene.filePath) ?? setupScene;
        const labels = { ...(currentSetup.setup_payoff_labels ?? {}) };
        const payoffId = this.getProjectRelativeSceneId(payoffScene.filePath);
        const label = rawLabel.trim();
        if (label) labels[payoffId] = label;
        else delete labels[payoffId];
        await this.updateScene(setupScene.filePath, { setup_payoff_labels: labels });
    }

    /**
     * Scan the StoryLine root folder for project .md files
     * (files with `type: storyline` in frontmatter).
     *
     * Uses the vault adapter (filesystem) API so that externally-created
     * files (e.g. sample projects, Dropbox-synced files) are discovered
     * even before Obsidian's vault index has caught up.
     */
    async scanProjects(): Promise<StoryLineProject[]> {
        this.projects.clear();
        const rootPath = this.plugin.settings.storyLineRoot;
        const adapter = this.app.vault.adapter;

        // A project may have been created outside the configured root. Keep
        // scanning so vault-wide discovery and the saved-path fallback can
        // still restore it when the configured root does not exist.
        const rootListing = await adapter.exists(rootPath)
            ? await adapter.list(rootPath)
            : { files: [], folders: [] };

        // Helper: try to parse a .md file at the given path as a project
        const tryParse = async (filePath: string) => {
            if (!filePath.endsWith('.md')) return;
            try {
                const content = await adapter.read(filePath);
                const project = this.parseProjectContent(content, filePath);
                if (project) {
                    await this.ensureBookId(project, content);
                    if (this.plugin.seriesManager) {
                        await this.plugin.seriesManager.inferLegacyProjectSeries(project);
                        await this.plugin.seriesManager.ensureProjectSeriesIdentity(project);
                    }
                    await this.detectLegacyFolders(project);
                    this.projects.set(filePath, project);
                }
            } catch { /* file unreadable — skip */ }
        };

        // Recursively scan subfolders for project .md files
        // Supports: StoryLine/Project/Project.md AND StoryLine/Series/Book/Book.md
        const scanFolder = async (folderPath: string) => {
            try {
                const listing = await adapter.list(folderPath);
                for (const f of listing.files) {
                    await tryParse(f);
                }
                for (const sub of listing.folders) {
                    // Skip internal folders that never contain project files
                    const folderName = sub.split('/').pop() ?? '';
                    if (['System', 'Scenes', 'Characters', 'Locations', 'Codex', 'Notes', 'Archive', 'Research'].includes(folderName)) continue;
                    await scanFolder(sub);
                }
            } catch { /* folder unreadable — skip */ }
        };

        // Root-level .md files (legacy layout)
        for (const f of rootListing.files) {
            await tryParse(f);
        }
        // Subfolder scan (handles both single projects and series)
        for (const folder of rootListing.folders) {
            const folderName = folder.split('/').pop() ?? '';
            if (['System'].includes(folderName)) continue;
            await scanFolder(folder);
        }

        // ── Vault-wide discovery ──────────────────────────────────
        // Scan the entire vault for .md files with type: storyline
        // that live outside the root folder (custom locations).
        try {
            const allFiles = getVaultMarkdownFiles(this.app);
            for (const file of allFiles) {
                if (this.projects.has(file.path)) continue; // already found in root scan
                const cache = this.app.metadataCache.getFileCache(file);
                if (cache?.frontmatter?.type === 'storyline') {
                    await tryParse(file.path);
                }
            }
        } catch { /* vault-wide scan is best-effort */ }

        // ── Saved-active-project fallback ──────────────────────────
        // Issue #207 — projects created in a custom vault folder (outside
        // storyLineRoot) can be missed by both the root scan and the
        // vault-wide metadataCache scan when the cache hasn't indexed the
        // newly-created file yet (common on mobile, with synced folders,
        // or immediately after creation). When a saved activeProjectFile
        // path exists on disk but wasn't picked up, read it directly and
        // parse it from its file contents — bypassing the metadata cache
        // entirely — so the project is never orphaned on reload.
        const savedPath = this.plugin.settings.activeProjectFile;
        if (savedPath && !this.projects.has(savedPath)) {
            try {
                if (await this.app.vault.adapter.exists(savedPath)) {
                    const content = await this.app.vault.adapter.read(savedPath);
                    const project = this.parseProjectContent(content, savedPath);
                    if (project) {
                        await this.ensureBookId(project, content);
                        if (this.plugin.seriesManager) {
                            await this.plugin.seriesManager.inferLegacyProjectSeries(project);
                            await this.plugin.seriesManager.ensureProjectSeriesIdentity(project);
                        }
                        await this.detectLegacyFolders(project);
                        this.projects.set(savedPath, project);
                    }
                }
            } catch { /* file unreadable or missing — skip */ }
        }

        // Restore active project from settings
        if (savedPath && this.projects.has(savedPath)) {
            this._activeProject = this.projects.get(savedPath)!;
        } else if (this.projects.size > 0) {
            // Default to first project found
            this._activeProject = this.projects.values().next().value ?? null;
            if (this._activeProject) {
                this.plugin.settings.activeProjectFile = this._activeProject.filePath;
                // Persist only the activeProjectFile — avoid a full saveSettings()
                // here because it strips per-project keys from data.json before
                // the migration code has had a chance to move them to System/ files.
                await this.plugin.saveData(this.plugin.settings);
            }
        }

        // Propagate the active project's language to wordcount tokenisation.
        this.applyActiveProjectLocale();

        return this.getProjects();
    }

    /**
     * Push the active project's `locale` to module-level word-count state so
     * `MetadataParser.countWords` tokenises with the right script profile.
     * Falls back to the global default-language setting, then English.
     */
    public getEffectiveLocale(sampleText = ''): StoryLineLocale {
        const projectLocale = this._activeProject?.locale;
        const settingsDefault = (this.plugin.settings as { defaultProjectLanguage?: string }).defaultProjectLanguage;
        const stored = projectLocale ?? settingsDefault ?? DEFAULT_STORYLINE_LOCALE;
        if (stored === AUTO_DETECT_LOCALE) {
            const sample = sampleText || this._activeProject?.description || '';
            return sample ? resolveLocale(stored, sample, DEFAULT_STORYLINE_LOCALE) : AUTO_DETECT_LOCALE;
        }
        return normalizeStoryLineLocale(stored);
    }

    private applyActiveProjectLocale(): void {
        const projectLocale = this._activeProject?.locale;
        const settingsDefault = (this.plugin.settings as { defaultProjectLanguage?: string }).defaultProjectLanguage;
        const stored = projectLocale ?? settingsDefault ?? DEFAULT_STORYLINE_LOCALE;
        setWordcountLocale(normalizeStoryLineLocale(stored));
    }

    /**
     * Create a new StoryLine project
     */
    async createProject(title: string, description = '', customBasePath?: string): Promise<StoryLineProject> {
        const rootPath = customBasePath || this.plugin.settings.storyLineRoot;
        await this.ensureFolder(rootPath);

        const safeName = title.replace(/[\\/:*?"<>|]/g, '-');
        const baseFolder = normalizePath(`${rootPath}/${safeName}`);
        const filePath = normalizePath(`${baseFolder}/${safeName}.md`);

        const folders = deriveProjectFolders(rootPath, safeName);
        const now = new Date().toISOString().split('T')[0];

        const defaultLang = (this.plugin.settings as { defaultProjectLanguage?: string }).defaultProjectLanguage ?? DEFAULT_STORYLINE_LOCALE;
        const projectLocale = normalizeStoryLineLocale(defaultLang);

        const frontmatter: Record<string, unknown> = {
            type: 'storyline',
            title,
            created: now,
            language: projectLocale,
            bookId: crypto.randomUUID(),
        };
        const content = `---\n${stringifyYaml(frontmatter)}---\n${description}\n`;

        try {
            // Create base project folder first
            await this.ensureFolder(baseFolder);

            // Create project file inside the folder
            await this.app.vault.create(filePath, content);

            // Create subfolders (Codex first — Characters & Locations live inside it)
            await this.ensureFolder(folders.sceneFolder);
            await this.ensureFolder(folders.codexFolder);
            await this.ensureFolder(folders.characterFolder);
            await this.ensureFolder(folders.locationFolder);
            await this.ensureFolder(folders.notesFolder);
            await this.ensureFolder(folders.sceneNotesFolder);
            await this.ensureFolder(folders.archiveFolder);
            await this.ensureFolder(folders.researchFolder);

            // Create System folder for project data files
            const systemFolder = normalizePath(`${baseFolder}/System`);
            await this.ensureFolder(systemFolder);

            // Create default data files inside System/
            const viewFiles = ['plotgrid.json', 'timeline.json', 'board.json', 'plotlines.json', 'stats.json', 'characters.json'];
            const createdFiles: string[] = [];
            const updatedFiles: string[] = [];
            for (const vf of viewFiles) {
                const vfPath = normalizePath(`${systemFolder}/${vf}`);
                const contents = JSON.stringify({}, null, 2);
                const existing = this.app.vault.getAbstractFileByPath(vfPath);
                if (!existing) {
                    await this.app.vault.create(vfPath, contents);
                    createdFiles.push(vfPath);
                } else if (existing instanceof TFile) {
                    try {
                        await this.app.vault.modify(existing, contents);
                        updatedFiles.push(vfPath);
                    } catch {
                        // If modify fails (rare), ignore and continue
                    }
                }
            }

            const project: StoryLineProject = {
                filePath,
                title,
                created: now,
                bookId: frontmatter.bookId as string,
                description,
                locale: projectLocale,
                ...folders,
                definedActs: [],
                volumes: [],
                volumeIdSeq: 0,
                definedChapters: [],
                actLabels: {},
                chapterLabels: {},
                chapterWordGoals: {},
                chapterCharGoals: {},
                actDescriptions: {},
                chapterDescriptions: {},
                filterPresets: [],
                manuscriptFilter: {},
                manuscriptSort: { field: 'sequence', direction: 'asc' },
                corkboardPositions: {},
            };

            this.projects.set(filePath, project);
            new Notice(`Project "${title}" created`);
            return project;
        } catch (err) {
            new Notice('Failed to create project file or folders: ' + String(err));
            throw err;
        }
    }

    /**
     * Switch to a different active project and re-index scenes.
     */
    async setActiveProject(project: StoryLineProject): Promise<void> {
        // Save per-project data for the previous project before switching
        this.plugin.flushPendingWritingChanges();
        await this.plugin.saveProjectSystemData();

        this._activeProject = project;
        this.plugin.settings.activeProjectFile = project.filePath;
        this.applyActiveProjectLocale();

        // Load per-project data from the new project's System/ folder BEFORE
        // saveSettings (which also calls saveProjectSystemData — with the new
        // project's data already loaded this is a harmless round-trip).
        await this.plugin.loadProjectSystemData();
        // Reload universal field templates for the new project
        await this.plugin.fieldTemplates.load();
        await this.loadCorkboardPositions();
        await this.plugin.saveSettings();
        await this.initialize(true);
        await this.plugin.arcManager.migrateLegacyEndings(this.getAllScenes());
        // Issue #271 follow-up: explicitly invalidate and re-scan LinkScanner cache
        // when the active project changes, so entities don't appear "unlinked" on reload.
        // This ensures the dashboard views (Codex, Characters, Locations) show the correct
        // entity references even after the app was closed and reopened.
        if (this.plugin && typeof this.plugin.invalidateAndReScanLinks === 'function') {
            await this.plugin.invalidateAndReScanLinks();
        }
        // Ask the plugin to refresh any open StoryLine views so the UI updates
        try {
            if (this.plugin && typeof this.plugin.refreshOpenViews === 'function') {
                await this.plugin.refreshOpenViews();
            }
        } catch {
            // non-fatal; UI may refresh on next file event
        }
    }

    /** Rename a project's display title without moving its folder or file. */
    async renameProject(project: StoryLineProject, newTitle: string): Promise<StoryLineProject> {
        project.title = newTitle.trim();
        await this.saveProjectFrontmatter(project);
        if (this._activeProject?.filePath === project.filePath) {
            this._activeProject = project;
            await this.plugin.saveSettings();
        }
        return project;
    }

    /** Explicit legacy folder/file rename operation, kept separate from title rename. */
    async renameProjectFolder(project: StoryLineProject, newTitle: string): Promise<StoryLineProject> {
        const safeName = newTitle.replace(/[\\/:*?"<>|]/g, '-');
        const folders = deriveProjectFoldersFromFilePath(project.filePath);
        const oldBaseFolder = folders.baseFolder;
        const parentDir = oldBaseFolder.substring(0, oldBaseFolder.lastIndexOf('/'));
        const newBaseFolder = normalizePath(`${parentDir}/${safeName}`);
        const newFilePath = normalizePath(`${newBaseFolder}/${safeName}.md`);

        // Rename the project folder first (moves everything inside it)
        if (normalizePath(oldBaseFolder) !== newBaseFolder) {
            const folderFile = this.app.vault.getAbstractFileByPath(oldBaseFolder);
            if (folderFile) {
                await this.app.fileManager.renameFile(folderFile, newBaseFolder);
            }
        }

        // Rename the project .md file inside the folder
        const oldFileInNewFolder = normalizePath(`${newBaseFolder}/${oldBaseFolder.split('/').pop()}.md`);
        if (normalizePath(oldFileInNewFolder) !== newFilePath) {
            const mdFile = this.app.vault.getAbstractFileByPath(oldFileInNewFolder);
            if (mdFile) {
                await this.app.fileManager.renameFile(mdFile, newFilePath);
            }
        }

        // Remove old project entry and add new one
        this.projects.delete(project.filePath);
        project.filePath = newFilePath;
        project.title = newTitle;
        // Re-derive folder paths
        const newFolders = deriveProjectFoldersFromFilePath(newFilePath);
        project.sceneFolder = newFolders.sceneFolder;
        project.characterFolder = newFolders.characterFolder;
        project.locationFolder = newFolders.locationFolder;
        project.codexFolder = newFolders.codexFolder;
        project.notesFolder = newFolders.notesFolder;
        project.archiveFolder = newFolders.archiveFolder;
        this.projects.set(newFilePath, project);

        // Update frontmatter
        await this.saveProjectFrontmatter(project);

        // If this was the active project, update settings
        if (this._activeProject?.filePath === newFilePath || this.plugin.settings.activeProjectFile === project.filePath) {
            this._activeProject = project;
            this.plugin.settings.activeProjectFile = newFilePath;
            await this.plugin.saveSettings();
        }

        // If in a series, update bookOrder in series.json
        if (project.seriesId || project.seriesUuid) {
            const seriesFolder = this.getSeriesFolder();
            if (seriesFolder) {
                const meta = await this.plugin.seriesManager.loadSeriesMetadata(seriesFolder);
                if (meta) {
                    const oldName = oldBaseFolder.split('/').pop() ?? '';
                    const idx = meta.bookOrder.indexOf(oldName);
                    if (idx !== -1) {
                        meta.bookOrder[idx] = safeName;
                        await this.plugin.seriesManager.saveSeriesMetadata(seriesFolder, meta);
                    }
                }
            }
        }

        return project;
    }

    /**
     * Delete a project and its entire folder from the vault.
     *
     * - Trashes the project's base folder via Obsidian's `fileManager.trashFile()`
     *   so the user's "Deleted files" setting is respected (system trash vs. `.trash`).
     * - Removes the project from any series it belongs to (updates `series.json`).
     * - Clears `activeProjectFile` if the deleted project was active and switches
     *   to another project when one is available.
     * - Re-scans so the in-memory project map stays in sync.
     *
     * Returns `true` if the project was deleted, `false` if it could not be found.
     */
    async deleteProject(project: StoryLineProject): Promise<boolean> {
        const filePath = normalizePath(project.filePath);
        if (!this.projects.has(filePath)) {
            new Notice(`Project "${project.title}" was not found. It may have already been deleted.`);
            return false;
        }

        const folders = deriveProjectFoldersFromFilePath(filePath);
        const baseFolder = normalizePath(folders.baseFolder);

        // ── Remove from series metadata (if applicable) ──────────────
        if (project.seriesId || project.seriesUuid) {
            // Series folder is the parent of the book's base folder.
            const seriesFolder = baseFolder.substring(0, baseFolder.lastIndexOf('/'));
            const meta = await this.plugin.seriesManager.loadSeriesMetadata(seriesFolder);
            if (meta) {
                const bookBaseName = baseFolder.split('/').pop() ?? '';
                meta.bookOrder = meta.bookOrder.filter(b => b !== bookBaseName);
                await this.plugin.seriesManager.saveSeriesMetadata(seriesFolder, meta);
            }
        }

        // ── Trash the project folder (and everything inside) ─────────
        // `fileManager.trashFile()` accepts a TFile or TFolder and recursively
        // trashes all children. It respects the user's "Deleted files" setting
        // (Settings → Files & Links → Deleted files).
        const folderEntry = this.app.vault.getAbstractFileByPath(baseFolder);
        if (folderEntry) {
            await this.app.fileManager.trashFile(folderEntry);
        } else {
            // Folder entry not found — try to trash the .md file directly
            // so the project stops being discovered by the vault-wide scan.
            const mdEntry = this.app.vault.getAbstractFileByPath(filePath);
            if (mdEntry) {
                await this.app.fileManager.trashFile(mdEntry);
            }
        }

        // ── Update in-memory state ───────────────────────────────────
        this.projects.delete(filePath);

        // If the deleted project was active, pick a replacement
        const wasActive = this._activeProject?.filePath === filePath;
        if (wasActive) {
            const remaining = this.getProjects();
            if (remaining.length > 0) {
                await this.setActiveProject(remaining[0]);
            } else {
                this._activeProject = null;
                this.plugin.settings.activeProjectFile = '';
                await this.plugin.saveSettings();
            }
        }

        // Re-scan to make sure the project map is fully in sync (handles
        // any stray files that may have been left behind).
        await this.scanProjects();

        new Notice(`Project "${project.title}" deleted.`);
        return true;
    }

    /**
     * Duplicate an existing project (fork a variant).
     */
    async forkProject(source: StoryLineProject, newTitle: string): Promise<StoryLineProject> {
        const newProject = await this.createProject(newTitle, source.description);

        // Copy all scene files from source to new project
        const sourceFolder = this.app.vault.getAbstractFileByPath(source.sceneFolder);
        if (sourceFolder && sourceFolder instanceof TFolder) {
            for (const child of sourceFolder.children) {
                if (child instanceof TFile && child.extension === 'md') {
                    const content = await this.app.vault.read(child);
                    const newPath = normalizePath(`${newProject.sceneFolder}/${child.name}`);
                    await this.app.vault.create(newPath, content);
                }
            }
        }

        // Copy all note files from source to new project
        const sourceNotesFolder = this.app.vault.getAbstractFileByPath(source.notesFolder);
        if (sourceNotesFolder && sourceNotesFolder instanceof TFolder) {
            for (const child of sourceNotesFolder.children) {
                if (child instanceof TFile && child.extension === 'md') {
                    const content = await this.app.vault.read(child);
                    const newPath = normalizePath(`${newProject.notesFolder}/${child.name}`);
                    await this.app.vault.create(newPath, content);
                }
            }
        }

        // Copy archived scenes from source to new project
        const sourceArchiveFolder = this.app.vault.getAbstractFileByPath(source.archiveFolder);
        if (sourceArchiveFolder && sourceArchiveFolder instanceof TFolder) {
            for (const child of sourceArchiveFolder.children) {
                if (child instanceof TFile && child.extension === 'md') {
                    const content = await this.app.vault.read(child);
                    const newPath = normalizePath(`${newProject.archiveFolder}/${child.name}`);
                    await this.app.vault.create(newPath, content);
                }
            }
        }

        const sceneCount = sourceFolder instanceof TFolder ? sourceFolder.children.filter(c => c instanceof TFile).length : 0;
        new Notice(`Forked "${source.title}" → "${newTitle}" (${sceneCount} scenes copied)`);
        return newProject;
    }
    /**
     * Parse raw markdown/YAML content as a StoryLine project.
     * Used by both TFile-based and adapter-based scanning.
     * Handles both LF and CRLF line endings.
     */
    private parseProjectContent(content: string, filePath: string): StoryLineProject | null {
        const fmMatch = content.match(/^---\r?\n([\s\S]*?)\r?\n---/);
        if (!fmMatch) return null;

        try {
            const fm = parseYaml(fmMatch[1]);
            if (fm?.type !== 'storyline') return null;
            const normalizedVolumes = normalizeVolumes(fm.volumes, fm.volumeIdSeq);

            // Derive basename from file path (strip directory + extension)
            const basename = filePath.split('/').pop()?.replace(/\.md$/i, '') ?? filePath;
            const title = fm.title || basename;

            // Derive folders from the file's actual location (works for any vault path)
            const folders = deriveProjectFoldersFromFilePath(filePath);

            return {
                filePath,
                title,
                created: fm.created || '',
                wordGoal: Number.isSafeInteger(Number(fm.wordGoal)) && Number(fm.wordGoal) > 0
                    ? Number(fm.wordGoal)
                    : undefined,
                charGoal: Number.isSafeInteger(Number(fm.charGoal)) && Number(fm.charGoal) > 0
                    ? Number(fm.charGoal)
                    : undefined,
                volumes: normalizedVolumes.volumes,
                volumeIdSeq: normalizedVolumes.volumeIdSeq,
                description: content.slice(fmMatch[0].length).trim(),
                // Issue: multi-language support — accept both `language:` (preferred)
                // and `storyline-locale:` (community PR #90 spelling) for forward/back compat.
                locale: (fm.language || fm['storyline-locale'])
                    ? normalizeStoryLineLocale(fm.language ?? fm['storyline-locale'])
                    : undefined,
                ...folders,
                definedActs: normalizeActChapterList(fm.acts),
                definedChapters: normalizeActChapterList(fm.chapters),
                actLabels: (fm.actLabels && typeof fm.actLabels === 'object') ? Object.fromEntries(Object.entries(fm.actLabels).map(([k, v]) => [Number(k), String(v)])) : {},
                chapterLabels: (fm.chapterLabels && typeof fm.chapterLabels === 'object') ? Object.fromEntries(Object.entries(fm.chapterLabels).map(([k, v]) => [Number(k), String(v)])) : {},
                chapterWordGoals: fm.chapterWordGoals && typeof fm.chapterWordGoals === 'object'
                    ? Object.fromEntries(Object.entries(fm.chapterWordGoals)
                        .map(([key, value]) => [Number(key), typeof value === 'number' || typeof value === 'string' ? Number(value) : NaN] as const)
                        .filter(([chapter, goal]) => Number.isSafeInteger(chapter) && chapter > 0 && Number.isSafeInteger(goal) && goal > 0))
                    : {},
                chapterCharGoals: fm.chapterCharGoals && typeof fm.chapterCharGoals === 'object'
                    ? Object.fromEntries(Object.entries(fm.chapterCharGoals)
                        .map(([key, value]) => [Number(key), typeof value === 'number' || typeof value === 'string' ? Number(value) : NaN] as const)
                        .filter(([chapter, goal]) => Number.isSafeInteger(chapter) && chapter > 0 && Number.isSafeInteger(goal) && goal > 0))
                    : {},
                actDescriptions: (fm.actDescriptions && typeof fm.actDescriptions === 'object') ? Object.fromEntries(Object.entries(fm.actDescriptions).map(([k, v]) => [Number(k), String(v)])) : {},
                chapterDescriptions: (fm.chapterDescriptions && typeof fm.chapterDescriptions === 'object') ? Object.fromEntries(Object.entries(fm.chapterDescriptions).map(([k, v]) => [Number(k), String(v)])) : {},
                filterPresets: Array.isArray(fm.filterPresets) ? fm.filterPresets : [],
                manuscriptFilter: fm.manuscriptFilter && typeof fm.manuscriptFilter === 'object' ? fm.manuscriptFilter as SceneFilter : {},
                manuscriptSort: fm.manuscriptSort && typeof fm.manuscriptSort === 'object'
                    ? fm.manuscriptSort as SortConfig
                    : { field: 'sequence', direction: 'asc' },
                corkboardPositions: {},
                seriesId: fm.seriesId || undefined,
                bookId: typeof fm.bookId === 'string' ? fm.bookId : undefined,
                seriesUuid: typeof fm.seriesUuid === 'string' ? fm.seriesUuid : undefined,
                coverImage: fm.coverImage || undefined,
                activeBeatSheet: fm.activeBeatSheet || undefined,
            };
        } catch {
            return null;
        }
    }

    /** Assign the additive Scribe book identity to legacy projects on first scan. */
    private async ensureBookId(project: StoryLineProject, content: string): Promise<void> {
        if (project.bookId) return;
        project.bookId = crypto.randomUUID();
        const fmMatch = content.match(/^---\r?\n([\s\S]*?)\r?\n---/);
        if (!fmMatch) return;
        try {
            const existingFm = (parseYaml(fmMatch[1]) || {}) as Record<string, unknown>;
            existingFm.bookId = project.bookId;
            const body = content.slice(fmMatch[0].length);
            const updated = `---\n${stringifyYaml(existingFm)}---${body}`;
            const file = this.app.vault.getAbstractFileByPath(project.filePath);
            if (file instanceof TFile) {
                await this.app.vault.modify(file, updated);
            } else {
                await this.app.vault.adapter.write(project.filePath, updated);
            }
        } catch {
            // Identity remains in memory; a later normal save can persist it.
        }
    }

    /**
     * Legacy detection: if the project has Characters/ and Locations/ at the
     * project root (old layout) instead of inside Codex/, patch the paths so
     * CharacterManager and LocationManager still find the right folders.
     */
    private async detectLegacyFolders(project: StoryLineProject): Promise<void> {
        const adapter = this.app.vault.adapter;
        const folders = deriveProjectFoldersFromFilePath(project.filePath);
        const legacyCharFolder = normalizePath(`${folders.baseFolder}/Characters`);
        const legacyLocFolder = normalizePath(`${folders.baseFolder}/Locations`);
        // If old-style Characters/ exists at project root, use legacy paths
        if (await adapter.exists(legacyCharFolder)) {
            project.characterFolder = legacyCharFolder;
        }
        if (await adapter.exists(legacyLocFolder)) {
            project.locationFolder = legacyLocFolder;
        }
    }

    // ────────────────────────────────────
    //  Scene management
    // ────────────────────────────────────

    /**
     * Initialize: scan configured folders and build scene index.
     * Uses the vault adapter (filesystem) for reliable discovery of
     * externally-created or synced files.
     */
    async initialize(force = false): Promise<void> {
        if (this.initialized && !force) return;
        this.scenes.clear();
        const sceneFolder = this.getSceneFolder();
        await this.scanFolderAdapter(sceneFolder);
        const notesFolder = this.getNotesFolder();
        await this.scanFolderAdapter(notesFolder, true);
        this.initialized = true;
        this.bumpVersion();
    }

    /**
     * Add a single file from an external folder scan.
     * Returns true if the file was recognised as a scene.
     */
    addFile(content: string, filePath: string): boolean {
        if (this.scenes.has(filePath)) return false;
        if (filePath.split('/').some(segment => segment === '_snapshots' || segment === '.snapshots')) return false; // issue #100 — snapshots aren't scenes
        const scene = MetadataParser.parseContent(content, filePath);
        if (scene) {
            this.scenes.set(filePath, scene);
            this.bumpVersion(filePath);
            return true;
        }
        return false;
    }

    /**
     * Recursively scan a folder for scene files using the adapter API.
     *
     * Issue #100 — Files under any `_snapshots/` folder are version history
     * artifacts of scenes (see SnapshotManager); they must not be counted as
     * scenes themselves. Skip both the snapshot files directly and any
     * recursion into a `_snapshots` subfolder.
     */
    private async scanFolderAdapter(folderPath: string, corkboardNotesOnly = false): Promise<void> {
        const adapter = this.app.vault.adapter;
        if (!await adapter.exists(folderPath)) return;

        const listing = await adapter.list(folderPath);
        for (const f of listing.files) {
            if (!f.endsWith('.md')) continue;
            if (f.split('/').some(segment => segment === '_snapshots' || segment === '.snapshots')) continue; // issue #100 — skip snapshot files
            try {
                const content = await adapter.read(f);
                const scene = MetadataParser.parseContent(content, f);
                if (scene && (!corkboardNotesOnly || scene.corkboardNote === true)) {
                    this.scenes.set(f, scene);
                }
            } catch { /* file unreadable — skip */ }
        }
        for (const sub of listing.folders) {
            const segment = sub.split('/').pop() ?? '';
            if (segment === '_snapshots' || segment === '.snapshots') continue; // issue #100 — don't recurse into snapshots
            await this.scanFolderAdapter(sub, corkboardNotesOnly);
        }
    }

    private isWithinFolder(filePath: string, folderPath: string): boolean {
        const file = normalizePath(filePath);
        const folder = normalizePath(folderPath).replace(/\/$/, '');
        return file === folder || file.startsWith(`${folder}/`);
    }

    /**
     * Get all scenes
     */
    getAllScenes(): Scene[] {
        return Array.from(this.scenes.values());
    }

    /**
     * Infer the act for a chapter when that chapter is used as a Board column.
     * A chapter can theoretically occur in more than one act, so only return
     * an act when the existing project data gives us one unambiguous answer.
     */
    inferActForChapter(chapter: number | string | undefined): number | string | undefined {
        if (chapter === undefined || chapter === null || String(chapter).trim() === '') return undefined;

        const acts = new Map<string, number | string>();
        for (const scene of this.getAllScenes()) {
            if (scene.corkboardNote || scene.act === undefined || scene.act === null) continue;
            if (String(scene.chapter) !== String(chapter)) continue;
            acts.set(String(scene.act), scene.act);
        }

        const act = Array.from(acts.values())[0];
        return acts.size === 1 ? act : undefined;
    }

    /**
     * Get a scene by file path
     */
    getScene(filePath: string): Scene | undefined {
        const direct = this.scenes.get(filePath);
        if (direct) return direct;

        const normalizedPath = normalizePath(filePath);
        const normalized = this.scenes.get(normalizedPath);
        if (normalized) return normalized;

        for (const [indexedPath, scene] of this.scenes) {
            if (normalizePath(indexedPath) === normalizedPath || normalizePath(scene.filePath) === normalizedPath) {
                return scene;
            }
        }
        return undefined;
    }

    /**
     * Apply filters and sorting to scenes
     * @deprecated Use queryService.getFilteredScenes() directly
     */
    getFilteredScenes(filter?: SceneFilter, sort?: SortConfig): Scene[] {
        return this.queryService.getFilteredScenes(filter, sort);
    }

    /**
     * Get scenes grouped by a field (for board view columns)
     * @deprecated Use queryService.getScenesGroupedBy() directly
     */
    getScenesGroupedBy(
        field: string,
        filter?: SceneFilter,
        sort?: SortConfig
    ): Map<string, Scene[]> {
        return this.queryService.getScenesGroupedBy(field, filter, sort);
    }

    /**
     * Create a new scene
     */
    async createScene(sceneData: Partial<Scene>, afterScene?: Scene): Promise<TFile> {
        sceneData.id ||= crypto.randomUUID();
        // Route corkboard notes to the Notes/ folder
        const isNote = sceneData.corkboardNote === true;
        const baseFolder = isNote ? this.getNotesFolder() : this.getSceneFolder();

        // Ensure folder exists
        await this.ensureFolder(baseFolder);

        // Determine subfolder based on act (only for scenes, not notes).
        // Sanitize the act value so non-numeric acts like "1.1" or "Prologue"
        // produce a valid Windows/macOS folder name (illegal characters are
        // replaced with "-" by sanitizeActChapterForPath).
        let targetFolder = baseFolder;
        if (!isNote && sceneData.act !== undefined) {
            const actFolderSegment = sanitizeActChapterForPath(String(sceneData.act));
            if (actFolderSegment) {
                targetFolder = normalizePath(`${baseFolder}/Act ${actFolderSegment}`);
                await this.ensureFolder(targetFolder);
            }
        }

        // Auto-generate sequence if enabled (skip when caller already set one).
        // Corkboard notes are layout/brainstorming aids, not story scenes, so
        // they must NOT consume a sequence number — otherwise they create gaps
        // in the scene numbering and pollute globalResequence / Timeline order.
        if (!isNote && this.plugin.settings.autoGenerateSequence && sceneData.sequence === undefined) {
            sceneData.sequence = this.getNextSequence(afterScene);
        }

        // Generate filename. formatActChapterPrefix zero-pads pure-numeric
        // acts ("1" → "01") and emits string acts verbatim with illegal
        // characters replaced ("1.1" → "1.1", "Prologue" → "Prologue").
        const seqStr = sceneData.sequence !== undefined
            ? String(sceneData.sequence).padStart(2, '0')
            : '00';
        const actStr = formatActChapterPrefix(sceneData.act, '00');
        const safeTitle = (sceneData.title || 'Untitled')
            .replace(/[\\/:*?"<>|]/g, '-')
            .substring(0, 60);
        const baseName = `${actStr}-${seqStr} ${safeTitle}`;
        // Issue #81: when auto-generate sequence is off (or the caller didn't
        // provide one), multiple new notes/scenes can collide on the same
        // "00-00 Untitled.md" filename. Append a numeric suffix to ensure
        // uniqueness so vault.create() doesn't fail with "File already exists".
        let fileName = `${baseName}.md`;
        let filePath = normalizePath(`${targetFolder}/${fileName}`);
        let dedupe = 1;
        while (this.app.vault.getAbstractFileByPath(filePath)) {
            fileName = `${baseName} (${dedupe}).md`;
            filePath = normalizePath(`${targetFolder}/${fileName}`);
            dedupe++;
        }

        // Auto-populate beatsheet from project's active beat sheet template
        if (!isNote && !sceneData.beatsheet && this._activeProject?.activeBeatSheet) {
            sceneData.beatsheet = this._activeProject.activeBeatSheet;
        }

        // Issue #77 \u2014 seed universalFields with template defaults for any
        // scene-category fields that have a defaultValue and aren't already set.
        if (!isNote) {
            sceneData.universalFields = this.seedSceneUniversalDefaults(sceneData.universalFields) as Record<string, string | string[] | boolean | number> | undefined;
        }

        // Issue #238 feedback \u2014 apply the default PoV character when the
        // caller didn't supply one. Only applies to real scenes (not notes).
        if (!isNote && sceneData.pov === undefined && this.plugin.settings.defaultPovCharacter) {
            sceneData.pov = this.plugin.settings.defaultPovCharacter;
        }

        // Issue #77 \u2014 parse the user's "Default scene frontmatter" YAML
        // snippet into extra keys to merge. StoryLine keys win on conflict.
        const extraFm = isNote ? undefined : this.parseDefaultSceneFrontmatter();

        // Generate content
        const content = MetadataParser.generateSceneContent(sceneData, undefined, extraFm);

        // Create file
        const file = await this.app.vault.create(filePath, content);

        // Record undo snapshot for create
        this.undoManager.recordCreate(file.path, content, `Create "${sceneData.title || 'scene'}"`);

        // Add to index
        const scene = await MetadataParser.parseFile(this.app, file);
        if (scene) {
            this.scenes.set(file.path, scene);
            this.bumpVersion(file.path);
        }

        return file;
    }

    /**
     * Update an existing scene's metadata
     */
    async updateScene(
        filePath: string,
        updates: Partial<Scene>,
        options: SceneUpdateOptions = {},
    ): Promise<string | void> {
        const file = this.app.vault.getAbstractFileByPath(filePath);
        if (!file || !(file instanceof TFile)) {
            new Notice('Scene file not found');
            return;
        }

        // Record undo snapshot before applying changes
        const oldSnap = this.scenes.get(filePath);
        if (oldSnap) {
            const label = `Update "${oldSnap.title}"`;
            this.undoManager.recordUpdate(filePath, oldSnap as unknown as Record<string, unknown>, updates, label);
        }

        // Issue #212 — populate the title→fileStem map so setup/payoff wikilinks
        // are written as `[[stem|title]]`, letting Obsidian’s graph resolve the
        // link to the real file while StoryLine still matches by title.
        if (updates.setup_scenes !== undefined || updates.payoff_scenes !== undefined) {
            const stemMap = new Map<string, string>();
            for (const [p, s] of this.scenes) {
                if (s.title) {
                    const stem = p.split('/').pop()?.replace(/\.md$/, '') ?? s.title;
                    stemMap.set(s.title, stem);
                }
            }
            setSceneTitleToStemMap(stemMap);
        }

        await MetadataParser.updateFrontmatter(this.app, file, updates);

        // Refresh index
        const scene = await MetadataParser.parseFile(this.app, file);
        if (scene) {
            this.scenes.set(filePath, scene);
            this.bumpVersion(filePath);
        }

        let currentPath = filePath;

        // Act changes are metadata-only unless the caller explicitly requested
        // a physical scene move.
        if (options.moveFile && updates.act !== undefined && oldSnap && updates.act !== oldSnap.act) {
            currentPath = await this.relocateSceneForAct(filePath, updates.act);
        }

        // Corkboard positions are keyed by file path, so migrate the layout
        // when an explicitly requested act move changes the physical path.
        if (currentPath !== filePath) {
            await this.plugin.flushCorkboardPositions();
            await this.migrateCorkboardPosition(filePath, currentPath);
            this.plugin.invalidateCorkboardCache();
        }

        return currentPath;
    }

    /** Move a scene's saved corkboard position when its file path changes. */
    private async migrateCorkboardPosition(oldPath: string, newPath: string): Promise<void> {
        const positions = this._activeProject?.corkboardPositions;
        if (!positions) return;

        const oldKey = normalizePath(oldPath);
        const newKey = normalizePath(newPath);
        if (oldKey === newKey) return;

        const oldEntries = Object.entries(positions)
            .filter(([key]) => normalizePath(key) === oldKey);
        if (oldEntries.length === 0) return;

        const position = oldEntries[0][1];
        for (const [key] of oldEntries) {
            delete positions[key];
        }
        positions[newKey] = position;
        await this.setCorkboardPositions(positions);
    }

    /**
     * Move a scene file to the correct Act subfolder and update the act/sequence
     * prefix in the filename (e.g. `01-05 Title.md` → `02-03 Title.md`).
     * Returns the new file path, or the original path if no move was needed.
     */
    private async relocateSceneForAct(filePath: string, newAct: number | string | undefined): Promise<string> {
        const file = this.app.vault.getAbstractFileByPath(filePath);
        if (!file || !(file instanceof TFile)) return filePath;

        const sceneFolder = this.getSceneFolder();

        // Determine target folder. Same sanitization as createScene so a
        // string act like "1.1" or "Prologue" produces a valid folder name.
        let targetFolder = sceneFolder;
        if (newAct !== undefined) {
            const actFolderSegment = sanitizeActChapterForPath(String(newAct));
            if (actFolderSegment) {
                targetFolder = normalizePath(`${sceneFolder}/Act ${actFolderSegment}`);
            }
        }
        await this.ensureFolder(targetFolder);

        // Rebuild the complete name from metadata so stale or duplicated
        // prefixes in an older filename cannot survive another act move.
        const updatedScene = this.scenes.get(filePath);
        const newName = updatedScene
            ? this.getSceneFileNameForMetadata({ ...updatedScene, act: newAct }, file)
            : file.name;

        const newPath = normalizePath(`${targetFolder}/${newName}`);
        if (normalizePath(filePath) === newPath) return filePath;

        // Remove old index
        this.scenes.delete(filePath);

        // Rename/move via fileManager so vault links update
        await this.app.fileManager.renameFile(file, newPath);
        await this.migrateSetupPayoffLabelKeys(filePath, newPath);

        // Re-index at new path
        const movedFile = this.app.vault.getAbstractFileByPath(newPath);
        if (movedFile && movedFile instanceof TFile) {
            const updated = await MetadataParser.parseFile(this.app, movedFile);
            if (updated) this.scenes.set(newPath, updated);
        }
        this.bumpVersion(newPath);

        return newPath;
    }

    private getSceneSafeTitle(title: string | undefined): string {
        return (title || 'Untitled')
            .replace(/[\\/:*?"<>|]/g, '-')
            .substring(0, 60)
            .trim() || 'Untitled';
    }

    private getSceneFileNameForMetadata(scene: Scene, currentFile: TFile): string {
        let safeTitle = this.getSceneSafeTitle(scene.title);
        const hasPrefix = /^([^\s/-]+)-(\d+(?:\.\d+)?)\s/.test(currentFile.name);
        if (hasPrefix || scene.sequence !== undefined || scene.act !== undefined) {
            while (/^[^\s/-]+-\d+(?:\.\d+)?\s+/.test(safeTitle)) {
                safeTitle = safeTitle.replace(/^[^\s/-]+-\d+(?:\.\d+)?\s+/, '');
            }
            const actStr = formatActChapterPrefix(scene.act, '00');
            const seqStr = scene.sequence !== undefined
                ? String(scene.sequence).padStart(2, '0')
                : '00';
            return `${actStr}-${seqStr} ${safeTitle}.md`;
        }
        return `${safeTitle}.md`;
    }

    /** Preview an explicit filename synchronization without changing files. */
    getSceneFilenameSyncPreview(): SceneFilenameSyncChange[] {
        const sceneFolder = normalizePath(this.getSceneFolder());
        const scenes = [...this.scenes.entries()]
            .filter(([filePath, scene]) => {
                const normalized = normalizePath(filePath);
                return !scene.corkboardNote
                    && normalized.startsWith(`${sceneFolder}/`)
                    && this.app.vault.getAbstractFileByPath(filePath) instanceof TFile;
            })
            .sort(([a], [b]) => a.localeCompare(b));

        const currentPaths = new Set(scenes.map(([filePath]) => normalizePath(filePath)));
        const preferred = scenes.map(([filePath, scene]) => {
            const file = this.app.vault.getAbstractFileByPath(filePath);
            if (!(file instanceof TFile)) return { filePath, scene, preferredPath: normalizePath(filePath) };
            const folder = file.parent?.path ? normalizePath(file.parent.path) : sceneFolder;
            return {
                filePath,
                scene,
                preferredPath: normalizePath(`${folder}/${this.getSceneFileNameForMetadata(scene, file)}`),
            };
        });
        const movingPaths = new Set(
            preferred
                .filter(item => normalizePath(item.filePath) !== item.preferredPath)
                .map(item => normalizePath(item.filePath)),
        );
        const occupied = new Set<string>();
        const changes: SceneFilenameSyncChange[] = [];

        for (const item of preferred) {
            const currentPath = normalizePath(item.filePath);
            const file = this.app.vault.getAbstractFileByPath(item.filePath);
            if (!(file instanceof TFile)) continue;
            const dot = item.preferredPath.lastIndexOf('.');
            const preferredName = item.preferredPath.slice(item.preferredPath.lastIndexOf('/') + 1);
            const base = dot >= 0 ? preferredName.slice(0, preferredName.lastIndexOf('.')) : preferredName;
            const ext = dot >= 0 ? item.preferredPath.slice(dot) : '';
            const folder = file.parent?.path ? normalizePath(file.parent.path) : sceneFolder;
            let candidate = item.preferredPath;
            let dedupe = 1;
            while (
                occupied.has(candidate)
                || (candidate !== currentPath
                    && this.app.vault.getAbstractFileByPath(candidate)
                    && (!currentPaths.has(candidate) || !movingPaths.has(candidate)))
            ) {
                candidate = normalizePath(`${folder}/${base} (${dedupe})${ext}`);
                dedupe++;
            }
            occupied.add(candidate);
            if (currentPath !== candidate) changes.push({ currentPath: item.filePath, newPath: candidate });
        }
        return changes;
    }

    /** Apply an explicit filename synchronization using temporary paths for swaps. */
    async synchronizeSceneFileNames(): Promise<number> {
        const changes = this.getSceneFilenameSyncPreview();
        if (changes.length === 0) return 0;

        const staged: Array<SceneFilenameSyncChange & { temporaryPath: string }> = [];
        const token = `__storyline_filename_sync_${Date.now()}__`;
        for (let i = 0; i < changes.length; i++) {
            const change = changes[i];
            const slash = change.currentPath.lastIndexOf('/');
            const folder = slash >= 0 ? change.currentPath.slice(0, slash) : '';
            let temporaryPath = normalizePath(`${folder}/${token}${i}.md`);
            let suffix = 1;
            while (this.app.vault.getAbstractFileByPath(temporaryPath)) {
                temporaryPath = normalizePath(`${folder}/${token}${i}-${suffix}.md`);
                suffix++;
            }
            const file = this.app.vault.getAbstractFileByPath(change.currentPath);
            if (!(file instanceof TFile)) continue;
            await this.app.fileManager.renameFile(file, temporaryPath);
            staged.push({ ...change, temporaryPath });
        }

        for (const change of staged) {
            const file = this.app.vault.getAbstractFileByPath(change.temporaryPath);
            if (!(file instanceof TFile)) continue;
            await this.app.fileManager.renameFile(file, change.newPath);
            const updated = this.app.vault.getAbstractFileByPath(change.newPath);
            if (updated instanceof TFile) {
                const scene = await MetadataParser.parseFile(this.app, updated);
                if (scene) this.scenes.set(change.newPath, scene);
            }
            this.scenes.delete(change.currentPath);
            await this.migrateCorkboardPosition(change.currentPath, change.newPath);
        }
        this.bumpVersion();
        return staged.length;
    }

    /**
     * Move a corkboard note from the Notes/ folder to the Scenes/ folder,
     * flipping corkboardNote to false.  Returns the new file path.
     */
    async moveNoteToSceneFolder(filePath: string): Promise<string> {
        const file = this.app.vault.getAbstractFileByPath(filePath);
        if (!file || !(file instanceof TFile)) {
            new Notice('Note file not found');
            return filePath;
        }

        const scene = this.scenes.get(filePath);

        // Update frontmatter first (still at old path)
        await this.updateScene(filePath, {
            corkboardNote: false,
            plotgridOrigin: undefined,
        });

        // Determine target location in the Scenes/ folder
        const sceneFolder = this.getSceneFolder();
        await this.ensureFolder(sceneFolder);

        let targetFolder = sceneFolder;
        if (scene?.act !== undefined) {
            targetFolder = normalizePath(`${sceneFolder}/Act ${scene.act}`);
            await this.ensureFolder(targetFolder);
        }

        const newPath = normalizePath(`${targetFolder}/${file.name}`);

        // Only move if the file is actually in a different folder
        if (normalizePath(filePath) !== newPath) {
            // Remove old index entry
            this.scenes.delete(filePath);
            // Use fileManager.renameFile so vault links update
            await this.app.fileManager.renameFile(file, newPath);
            // Re-index at the new path
            const movedFile = this.app.vault.getAbstractFileByPath(newPath);
            if (movedFile && movedFile instanceof TFile) {
                const updated = await MetadataParser.parseFile(this.app, movedFile);
                if (updated) this.scenes.set(newPath, updated);
            }
            this.bumpVersion(newPath);
            return newPath;
        }

        return filePath;
    }

    /**
     * Issue #83 \u2014 Convert an arbitrary markdown file (an orphan note created
     * by typing a `[[wikilink]]` to a non-existent file, for example) into a
     * proper StoryLine scene. Adds the required scene frontmatter, assigns the
     * next sequence number, and moves the file into the active project's
     * Scenes/ folder so it appears in every view.
     *
     * Returns the new file path (which may equal `filePath` if no move was
     * needed) or `null` on failure.
     */
    async convertFileToScene(filePath: string): Promise<string | null> {
        if (!this._activeProject) {
            new Notice('No active StoryLine project. Open one first.');
            return null;
        }
        const file = this.app.vault.getAbstractFileByPath(filePath);
        if (!file || !(file instanceof TFile) || file.extension !== 'md') {
            new Notice('Selected file is not a Markdown note.');
            return null;
        }

        // Refuse if it's already indexed as a real (non-corkboard) scene.
        const existing = this.scenes.get(filePath);
        if (existing && existing.type === 'scene' && !existing.corkboardNote) {
            new Notice('This file is already a scene.');
            return filePath;
        }

        const today = new Date().toISOString().split('T')[0];
        const content = await this.app.vault.read(file);
        const fm = (MetadataParser.extractFrontmatter(content) || {}) as Partial<Scene> & Record<string, unknown>;

        const updates: Partial<Scene> = {
            type: 'scene',
            title: String(fm.title || file.basename),
            status: (fm.status || 'idea') as Scene['status'],
            created: String(fm.created || today),
            corkboardNote: false,
            plotgridOrigin: undefined,
        };
        if (fm.sequence === undefined) {
            updates.sequence = this.getNextSequence();
        }

        // Write frontmatter (also recomputes wordcount + modified date)
        await MetadataParser.updateFrontmatter(this.app, file, updates);

        // Index the file so moveNoteToSceneFolder can reference it
        const parsed = await MetadataParser.parseFile(this.app, file);
        if (parsed) {
            this.scenes.set(filePath, parsed);
            this.bumpVersion(filePath);
        }

        // Now move it into Scenes/<Act N> if needed (reuses existing logic).
        const newPath = await this.moveNoteToSceneFolder(filePath);
        new Notice(`Converted "${file.basename}" to a scene.`);
        return newPath;
    }

    async archiveScene(filePath: string): Promise<string> {
        const file = this.app.vault.getAbstractFileByPath(filePath);
        if (!file || !(file instanceof TFile)) {
            new Notice('Scene file not found');
            return filePath;
        }

        const scene = this.scenes.get(filePath);
        const archiveFolder = this.getArchiveFolder();
        await this.ensureFolder(archiveFolder);

        const newPath = normalizePath(`${archiveFolder}/${file.name}`);

        // Remove from active index
        this.scenes.delete(filePath);
        this.bumpVersion(filePath);

        // Move the file
        await this.app.fileManager.renameFile(file, newPath);

        new Notice(`"${scene?.title || file.basename}" archived`);
        return newPath;
    }

    /**
     * Restore a scene from the Archive/ folder back to Scenes/.
     * Handles filename collisions and assigns a new sequence number
     * to avoid clashing with existing scenes.
     */
    async restoreScene(filePath: string): Promise<string> {
        const file = this.app.vault.getAbstractFileByPath(filePath);
        if (!file || !(file instanceof TFile)) {
            new Notice('Archived file not found');
            return filePath;
        }

        const sceneFolder = this.getSceneFolder();
        await this.ensureFolder(sceneFolder);
        let newPath = normalizePath(`${sceneFolder}/${file.name}`);

        // Handle filename collision — append " (restored)" if needed
        if (this.app.vault.getAbstractFileByPath(newPath)) {
            const baseName = file.basename;
            newPath = normalizePath(`${sceneFolder}/${baseName} (restored).md`);
            // If even that exists, add a number
            let counter = 2;
            while (this.app.vault.getAbstractFileByPath(newPath)) {
                newPath = normalizePath(`${sceneFolder}/${baseName} (restored ${counter}).md`);
                counter++;
            }
        }

        await this.app.fileManager.renameFile(file, newPath);

        // Re-index at new path
        const movedFile = this.app.vault.getAbstractFileByPath(newPath);
        if (movedFile && movedFile instanceof TFile) {
            const scene = await MetadataParser.parseFile(this.app, movedFile);
            if (scene) {
                // Assign a new sequence number at the end to avoid clashes
                const newSeq = this.getNextSequence();
                await MetadataParser.updateFrontmatter(this.app, movedFile, { sequence: newSeq });
                scene.sequence = newSeq;
                this.scenes.set(newPath, scene);
                this.bumpVersion(newPath);
            }
        }

        new Notice(`"${file.basename}" restored from archive (sequence renumbered)`);
        return newPath;
    }

    /**
     * List all archived scene files.
     */
    async getArchivedScenes(): Promise<{ filePath: string; title: string }[]> {
        const archiveFolder = this.getArchiveFolder();
        const adapter = this.app.vault.adapter;
        if (!await adapter.exists(archiveFolder)) return [];

        const results: { filePath: string; title: string }[] = [];
        try {
            const listing = await adapter.list(archiveFolder);
            for (const f of listing.files) {
                if (!f.endsWith('.md')) continue;
                try {
                    const content = await adapter.read(f);
                    const scene = MetadataParser.parseContent(content, f);
                    results.push({ filePath: f, title: scene?.title || f.split('/').pop()?.replace(/\.md$/, '') || f });
                } catch { /* skip unreadable files */ }
            }
        } catch { /* folder unreadable */ }
        return results;
    }

    /**
     * Delete a scene
     */
    async deleteScene(filePath: string): Promise<void> {
        const file = this.app.vault.getAbstractFileByPath(filePath);
        if (!file || !(file instanceof TFile)) return;

        // Record undo snapshot before deleting
        const fileContent = await this.app.vault.read(file);
        const scene = this.scenes.get(filePath);
        const label = scene ? `Delete "${scene.title}"` : 'Delete scene';
        this.undoManager.recordDelete(filePath, fileContent, label);

        await this.app.fileManager.trashFile(file);
        this.scenes.delete(filePath);
        this.bumpVersion(filePath);

    }

    /**
     * Duplicate a scene
     */
    async duplicateScene(filePath: string): Promise<TFile | null> {
        const scene = this.scenes.get(filePath);
        if (!scene) return null;

         
        const rest: Partial<Scene> = { ...scene };
        delete rest.filePath;
        delete rest.body;
        const newScene: Partial<Scene> = {
            ...rest,
            title: `${scene.title} (copy)`,
            sequence: this.getNextSequence(scene),
        };

        return this.createScene(newScene);
    }

    /**
     * Move a scene to a different act/position (for drag-and-drop)
     */
    async moveScene(
        filePath: string,
        targetAct?: number | string,
        newSequence?: number
    ): Promise<void> {
        const updates: Partial<Scene> = {};
        if (targetAct !== undefined) updates.act = targetAct;
        if (newSequence !== undefined) updates.sequence = newSequence;

        await this.updateScene(filePath, updates, { moveFile: true });
    }

    /**
     * Resequence scenes after drag-and-drop.
     *
     * Writes a flat, globally unique `sequence` value 1..N in the supplied
     * order. Does NOT touch `chapter` (that destroys user-meaningful chapter
     * assignments). For #118: `sequence` is the single global authoritative
     * counter; `act` / `chapter` are independent organizational fields.
     */
    async resequenceScenes(orderedPaths: string[]): Promise<void> {
        for (let i = 0; i < orderedPaths.length; i++) {
            await this.updateScene(orderedPaths[i], { sequence: i + 1 });
        }
    }

    /**
     * Renumber every scene in the project with a flat, globally unique
     * `sequence` 1..N. Ordering is act → chapter → current `sequence`, so
     * a scene's relative position is preserved while the counter becomes
     * unique across the whole project. Does NOT modify `act` / `chapter`.
     *
     * Spec for #118: there is exactly ONE authoritative scene order —
     * the global `sequence` value. Per-chapter "sequence within chapter"
     * is a display concern only.
     *
     * @param ordered Optional explicit ordering; otherwise computed from
     * the current act/chapter/sequence of all scenes.
     */
    async globalResequence(ordered?: Scene[]): Promise<void> {
        // Corkboard notes are excluded from the global sequence space so they
        // don't create gaps in scene numbering or steal slots from real scenes.
        const list = (ordered ?? [...this.getAllScenes()])
            .filter(s => !s.corkboardNote)
            .sort((a, b) => {
                const ac = compareActChapter(a.act, b.act);
                if (ac !== 0) return ac;
                const cc = compareActChapter(a.chapter, b.chapter);
                if (cc !== 0) return cc;
                return (a.sequence ?? 0) - (b.sequence ?? 0);
            });
        for (let i = 0; i < list.length; i++) {
            const want = i + 1;
            if (list[i].sequence !== want) {
                await this.updateScene(list[i].filePath, { sequence: want });
            }
        }
    }

    /**
     * Handle file changes (for watching file modifications)
     */
    async handleFileChange(file: TFile): Promise<void> {
        if (file.extension !== 'md') return;

        if (file.path.split('/').some(segment => segment === '_snapshots' || segment === '.snapshots')) {
            this.scenes.delete(file.path);
            this.bumpVersion(file.path);
            return;
        }

        const inSceneFolder = this.isWithinFolder(file.path, this.getSceneFolder());
        const inNotesFolder = this.isWithinFolder(file.path, this.getNotesFolder());
        if (!inSceneFolder && !inNotesFolder) return;

        const scene = await MetadataParser.parseFile(this.app, file);
        if (scene && (inSceneFolder || scene.corkboardNote === true)) {
            this.scenes.set(file.path, scene);
        } else {
            this.scenes.delete(file.path);
        }
        this.bumpVersion(file.path);
    }

    /**
     * Handle file deletion
     */
    handleFileDelete(filePath: string): void {
        this.scenes.delete(filePath);
        this.bumpVersion(filePath);
    }

    /**
     * Handle file rename
     */
    async handleFileRename(file: TFile, oldPath: string): Promise<void> {
        this.scenes.delete(oldPath);
        const isFilenameSyncRename = this.isFilenameSyncTemporaryPath(file.path)
            || this.isFilenameSyncTemporaryPath(oldPath);
        const isSnapshot = file.path.split('/').some(segment => segment === '_snapshots' || segment === '.snapshots');
        if (isSnapshot) {
            this.scenes.delete(file.path);
            this.bumpVersion(file.path);
            return;
        }
        const inSceneFolder = this.isWithinFolder(file.path, this.getSceneFolder());
        const inNotesFolder = this.isWithinFolder(file.path, this.getNotesFolder());
        const wasInSceneFolder = this.isWithinFolder(oldPath, this.getSceneFolder());
        const wasInNotesFolder = this.isWithinFolder(oldPath, this.getNotesFolder());
        const isProjectContent = inSceneFolder || inNotesFolder || wasInSceneFolder || wasInNotesFolder;
        if (file.extension === 'md' && inSceneFolder && wasInSceneFolder && oldPath !== file.path) {
            await this.migrateSetupPayoffLabelKeys(oldPath, file.path);
        }
        if (file.extension === 'md' && inSceneFolder && wasInSceneFolder && oldPath !== file.path) {
            await this.plugin.arcManager.renameScenePath(oldPath, file.path);
        }
        if (isProjectContent) {
            await this.plugin.flushCorkboardPositions();
            await this.migrateCorkboardPosition(oldPath, file.path);
            this.plugin.invalidateCorkboardCache();
        }
        if (file.extension === 'md' && (inSceneFolder || inNotesFolder)) {
            const scene = await MetadataParser.parseFile(this.app, file);
            if (scene && (inSceneFolder || scene.corkboardNote === true)) {
                this.scenes.set(file.path, scene);
                if (!scene.corkboardNote && inSceneFolder) {
                    await this.plugin.snapshotManager?.renameSceneSnapshots(oldPath, file.path);
                    if (!isFilenameSyncRename) {
                        const titleFromFile = this.getTitleFromSceneFileName(file);
                        if (titleFromFile && titleFromFile !== scene.title) {
                            const oldTitle = scene.title;
                            await this.updateScene(file.path, { title: titleFromFile });
                            if (oldTitle) await this.updateSceneTitleReferences(oldTitle, titleFromFile);
                        }
                    }
                }
            }
        }
        this.bumpVersion(file.path);
    }

    private async migrateSetupPayoffLabelKeys(oldPath: string, newPath: string): Promise<void> {
        const oldId = this.getProjectRelativeSceneId(oldPath);
        const newId = this.getProjectRelativeSceneId(newPath);
        if (oldId === newId) return;

        for (const scene of this.getAllScenes()) {
            const labels = scene.setup_payoff_labels;
            if (!labels || !Object.prototype.hasOwnProperty.call(labels, oldId)) continue;
            const updatedLabels = { ...labels, [newId]: labels[oldId] };
            delete updatedLabels[oldId];
            await this.updateScene(scene.filePath, { setup_payoff_labels: updatedLabels });
        }
    }

    private isFilenameSyncTemporaryPath(filePath: string): boolean {
        const basename = filePath.split('/').pop() ?? '';
        return basename.startsWith('__storyline_filename_sync_');
    }

    private getTitleFromSceneFileName(file: TFile): string | undefined {
        let title = file.basename.trim();
        title = title.replace(/^[^\s/-]+-\d+(?:\.\d+)?\s+/, '').trim();
        return title || undefined;
    }

    private async updateSceneTitleReferences(oldTitle: string, newTitle: string): Promise<void> {
        if (!oldTitle || oldTitle === newTitle) return;
        const scenes = Array.from(this.scenes.values());
        for (const scene of scenes) {
            const updates: Partial<Scene> = {};
            if (scene.setup_scenes?.includes(oldTitle)) {
                updates.setup_scenes = scene.setup_scenes.map(title => title === oldTitle ? newTitle : title);
            }
            if (scene.payoff_scenes?.includes(oldTitle)) {
                updates.payoff_scenes = scene.payoff_scenes.map(title => title === oldTitle ? newTitle : title);
            }
            if (Object.keys(updates).length > 0) {
                await this.updateScene(scene.filePath, updates);
            }
        }
    }

    /**
     * Get unique values for a field (for filter dropdowns)
     * @deprecated Use queryService.getUniqueValues() directly
     */
    getUniqueValues(field: 'act' | 'chapter' | 'pov' | 'status' | 'emotion' | 'location'): string[] {
        return this.queryService.getUniqueValues(field);
    }

    /**
     * Get all unique characters across scenes
     * @deprecated Use queryService.getAllCharacters() directly
     */
    getAllCharacters(): string[] {
        return this.queryService.getAllCharacters();
    }

    /**
     * Get all unique tags
     * @deprecated Use queryService.getAllTags() directly
     */
    getAllTags(): string[] {
        return this.queryService.getAllTags();
    }

    /**
     * Rename a plotline tag across all scenes that use it.
     */
    async renameTag(oldTag: string, newTag: string): Promise<number> {
        let count = 0;
        for (const scene of this.scenes.values()) {
            if (scene.tags && scene.tags.includes(oldTag)) {
                const newTags = Array.from(new Set(scene.tags.map(t => t === oldTag ? newTag : t)));
                await this.updateScene(scene.filePath, { tags: newTags });
                count++;
            }
        }
        return count;
    }

    /**
     * Delete a plotline tag from all scenes that use it.
     */
    async deleteTag(tag: string): Promise<number> {
        let count = 0;
        for (const scene of this.scenes.values()) {
            if (scene.tags && scene.tags.includes(tag)) {
                const newTags = scene.tags.filter(t => t !== tag);
                await this.updateScene(scene.filePath, { tags: newTags });
                count++;
            }
        }
        return count;
    }

    /**
     * Get project statistics
     * @deprecated Use queryService.getStatistics() directly
     */
    getStatistics() {
        return this.queryService.getStatistics();
    }

    // ────────────────────────────────────
    //  Story structure (empty acts/chapters)
    // ────────────────────────────────────

    /** Get all defined act numbers (including those with scenes) */
    getDefinedActs(): number[] {
        const fromProject = this._activeProject?.definedActs ?? [];
        const fromScenes = new Set<number>();
        for (const scene of this.scenes.values()) {
            if (scene.act !== undefined && typeof scene.act === 'number') {
                fromScenes.add(scene.act);
            } else if (scene.act !== undefined) {
                const n = Number(scene.act);
                if (!isNaN(n)) fromScenes.add(n);
            }
        }
        const merged = new Set([...fromProject, ...fromScenes]);
        return Array.from(merged).sort((a, b) => a - b);
    }

    /** Get all defined chapter numbers (including those with scenes) */
    getDefinedChapters(): number[] {
        const fromProject = this._activeProject?.definedChapters ?? [];
        const fromScenes = new Set<number>();
        for (const scene of this.scenes.values()) {
            if (scene.chapter !== undefined && typeof scene.chapter === 'number') {
                fromScenes.add(scene.chapter);
            } else if (scene.chapter !== undefined) {
                const n = Number(scene.chapter);
                if (!isNaN(n)) fromScenes.add(n);
            }
        }
        const merged = new Set([...fromProject, ...fromScenes]);
        return Array.from(merged).sort((a, b) => a - b);
    }

    /** Add empty acts (they persist even without scenes) */
    async addActs(actNumbers: number[]): Promise<void> {
        if (!this._activeProject) return;
        // Issue #176 — sanitize input: drop NaN/non-finite values and dedupe
        // so repeated calls (e.g. on mobile where the dialog gave no feedback)
        // don't stack redundant frontmatter writes that can race with sync.
        const clean = actNumbers
            .map(Number)
            .filter(n => Number.isFinite(n))
            .map(n => Math.trunc(n));
        if (clean.length === 0) return;

        const existing = this._activeProject.definedActs;
        const merged = new Set([...existing, ...clean]);
        const next = Array.from(merged).sort((a, b) => a - b);
        // Skip the write entirely if nothing actually changed — prevents the
        // "nothing happened, so I tapped it again" loop that corrupted projects.
        if (next.length === existing.length && next.every((v, i) => v === existing[i])) return;
        this._activeProject.definedActs = next;
        await this.saveProjectFrontmatter(this._activeProject);
    }

    /** Remove an act definition (scenes in it are NOT deleted) */
    async removeAct(actNumber: number): Promise<void> {
        if (!this._activeProject) return;
        this._activeProject.definedActs = this._activeProject.definedActs.filter(a => a !== actNumber);
        await this.saveProjectFrontmatter(this._activeProject);
    }

    /** Add empty chapters */
    async addChapters(chapterNumbers: number[]): Promise<void> {
        if (!this._activeProject) return;
        // Issue #176 — sanitize + skip no-op writes (see addActs).
        const clean = chapterNumbers
            .map(Number)
            .filter(n => Number.isFinite(n))
            .map(n => Math.trunc(n));
        if (clean.length === 0) return;
        const existing = this._activeProject.definedChapters;
        const merged = new Set([...existing, ...clean]);
        const next = Array.from(merged).sort((a, b) => a - b);
        if (next.length === existing.length && next.every((v, i) => v === existing[i])) return;
        this._activeProject.definedChapters = next;
        await this.saveProjectFrontmatter(this._activeProject);
    }

    /**
     * Remove a chapter. This is the mirror of `insertChapter`: every chapter
     * above `chapterNumber` is renumbered down by one so chapter numbers
     * stay contiguous, and every scene assigned to those chapters has its
     * `chapter:` frontmatter field decremented to match. Scenes that lived
     * in the deleted chapter itself have their `chapter` cleared — they
     * become unassigned. The caller is expected to have already prompted
     * the user about that.
     *
     * (Prior to 1.10.44 this was a bare list-filter that only removed the
     * number from `definedChapters`, leaving all other chapter numbers and
     * scene metadata untouched — so deleting Chapter 2 left Chapter 3 still
     * numbered 3. Merged with `deleteChapterAndShift` for consistency.)
     */
    async removeChapter(chapterNumber: number): Promise<void> {
        return this.deleteChapterAndShift(chapterNumber);
    }

    /**
     * Delete a chapter and renumber every chapter above it down by one, so
     * chapter numbers stay contiguous (mirror of `insertChapter`). Every
     * scene assigned to a chapter greater than `chapterNumber` has its
     * `chapter` field decremented, and the chapter labels / descriptions
     * are shifted down to match. Scenes that were in the deleted chapter
     * itself have their `chapter` cleared (they become unassigned) — the
     * caller is expected to have already prompted the user about that.
     */
    async deleteChapterAndShift(chapterNumber: number): Promise<void> {
        if (!this._activeProject) return;

        // 1. Clear the chapter field on scenes that lived in the deleted chapter.
        for (const scene of this.scenes.values()) {
            if (Number(scene.chapter) === chapterNumber) {
                await this.updateScene(scene.filePath, { chapter: undefined });
            }
        }

        // 2. Shift every chapter > chapterNumber down by one. Process in
        //    ascending order so we never overwrite a value we still need
        //    to read (ch → ch-1, so reading ch-1 first would clobber it
        //    on the next iteration; ascending is safe here).
        const existing = this.getDefinedChapters();
        const above = existing.filter(c => c > chapterNumber).sort((a, b) => a - b);
        for (const ch of above) {
            const newCh = ch - 1;

            // Move label
            const label = this._activeProject.chapterLabels?.[ch];
            if (label !== undefined) {
                this._activeProject.chapterLabels[newCh] = label;
                delete this._activeProject.chapterLabels[ch];
            }

            // Move description
            const desc = this._activeProject.chapterDescriptions?.[ch];
            if (desc !== undefined) {
                this._activeProject.chapterDescriptions[newCh] = desc;
                delete this._activeProject.chapterDescriptions[ch];
            }

            const wordGoal = this._activeProject.chapterWordGoals?.[ch];
            if (wordGoal !== undefined) {
                this._activeProject.chapterWordGoals[newCh] = wordGoal;
                delete this._activeProject.chapterWordGoals[ch];
            }

            const charGoal = this._activeProject.chapterCharGoals?.[ch];
            if (charGoal !== undefined) {
                this._activeProject.chapterCharGoals[newCh] = charGoal;
                delete this._activeProject.chapterCharGoals[ch];
            }

            // Move scenes
            for (const scene of this.scenes.values()) {
                if (Number(scene.chapter) === ch) {
                    await this.updateScene(scene.filePath, { chapter: newCh });
                }
            }
        }

        // 3. Drop the deleted chapter number and any label/desc left on it.
        this._activeProject.definedChapters = existing
            .filter(c => c !== chapterNumber)
            .map(c => (c > chapterNumber ? c - 1 : c))
            .sort((a, b) => a - b);
        if (this._activeProject.chapterLabels?.[chapterNumber] !== undefined) {
            delete this._activeProject.chapterLabels[chapterNumber];
        }
        if (this._activeProject.chapterDescriptions?.[chapterNumber] !== undefined) {
            delete this._activeProject.chapterDescriptions[chapterNumber];
        }
        if (this._activeProject.chapterWordGoals?.[chapterNumber] !== undefined) {
            delete this._activeProject.chapterWordGoals[chapterNumber];
        }
        if (this._activeProject.chapterCharGoals?.[chapterNumber] !== undefined) {
            delete this._activeProject.chapterCharGoals[chapterNumber];
        }
        await this.saveProjectFrontmatter(this._activeProject);
    }

    /**
     * Issue #220 — Insert a new chapter at a specific position, renumbering
     * existing chapters (and their scenes) to make room.
     *
     * @param beforeChapter  The chapter number the new one should appear
     *                       *before*. Chapters >= this value are shifted up
     *                       by 1. Use `undefined` (or a number larger than
     *                       any existing chapter) to append at the end.
     * @returns The chapter number that was assigned to the new chapter.
     */
    async insertChapter(beforeChapter?: number): Promise<number> {
        if (!this._activeProject) throw new Error('No active project');

        const existing = this.getDefinedChapters();
        if (existing.length === 0 || beforeChapter === undefined ||
            beforeChapter > Math.max(...existing)) {
            // Append at the end
            const nextNum = existing.length > 0 ? Math.max(...existing) + 1 : 1;
            await this.addChapters([nextNum]);
            return nextNum;
        }

        // Shift every chapter >= beforeChapter up by one: both the defined
        // list, the labels, descriptions, goals, and every scene's `chapter`
        // field. Process in descending order so we never overwrite a value
        // we still need to read.
        const sorted = [...existing].sort((a, b) => b - a);
        for (const ch of sorted) {
            if (ch < beforeChapter) break;
            const newCh = ch + 1;

            // Move label
            const label = this._activeProject.chapterLabels?.[ch];
            if (label) {
                this._activeProject.chapterLabels[newCh] = label;
                delete this._activeProject.chapterLabels[ch];
            }

            // Move description
            const desc = this._activeProject.chapterDescriptions?.[ch];
            if (desc) {
                this._activeProject.chapterDescriptions[newCh] = desc;
                delete this._activeProject.chapterDescriptions[ch];
            }

            const wordGoal = this._activeProject.chapterWordGoals?.[ch];
            if (wordGoal !== undefined) {
                this._activeProject.chapterWordGoals[newCh] = wordGoal;
                delete this._activeProject.chapterWordGoals[ch];
            }

            const charGoal = this._activeProject.chapterCharGoals?.[ch];
            if (charGoal !== undefined) {
                this._activeProject.chapterCharGoals[newCh] = charGoal;
                delete this._activeProject.chapterCharGoals[ch];
            }

            // Move scenes
            for (const scene of this.scenes.values()) {
                if (Number(scene.chapter) === ch) {
                    await this.updateScene(scene.filePath, { chapter: newCh });
                }
            }
        }

        // Register the new (now-free) chapter number and persist.
        // Shift every defined chapter >= beforeChapter up by one (matching
        // the scene/label/description shift above) and then insert the new
        // chapter number. Dedupe via Set in case beforeChapter was already
        // present (shouldn't happen, but guards against corrupted state).
        this._activeProject.definedChapters = Array.from(new Set(
            this._activeProject.definedChapters
                .map(c => (c >= beforeChapter ? c + 1 : c))
                .concat(beforeChapter)
        )).sort((a, b) => a - b);
        await this.saveProjectFrontmatter(this._activeProject);
        return beforeChapter;
    }

    // ────────────────────────────────────
    //  Act labels (beat names)
    // ────────────────────────────────────

    /** Get the label for a specific act, or undefined */
    getActLabel(actNumber: number): string | undefined {
        return this._activeProject?.actLabels?.[actNumber];
    }

    /** Get all act labels */
    getActLabels(): Record<number, string> {
        return this._activeProject?.actLabels ?? {};
    }

    /** Set / update the label for a given act */
    async setActLabel(actNumber: number, label: string): Promise<void> {
        if (!this._activeProject) return;
        if (label.trim()) {
            this._activeProject.actLabels[actNumber] = label.trim();
        } else {
            delete this._activeProject.actLabels[actNumber];
        }
        await this.saveProjectFrontmatter(this._activeProject);
    }

    /** Get the label for a specific chapter, or undefined */
    getChapterLabel(chapterNumber: number): string | undefined {
        return this._activeProject?.chapterLabels?.[chapterNumber];
    }

    /** Get all chapter labels */
    getChapterLabels(): Record<number, string> {
        return this._activeProject?.chapterLabels ?? {};
    }

    /** Set / update the label for a given chapter */
    async setChapterLabel(chapterNumber: number, label: string): Promise<void> {
        if (!this._activeProject) return;
        if (label.trim()) {
            this._activeProject.chapterLabels[chapterNumber] = label.trim();
        } else {
            delete this._activeProject.chapterLabels[chapterNumber];
        }
        await this.saveProjectFrontmatter(this._activeProject);
    }

    /** Get all chapter word goals */
    getChapterWordGoals(): Record<number, number> {
        return this._activeProject?.chapterWordGoals ?? {};
    }

    /** Get all chapter character goals */
    getChapterCharGoals(): Record<number, number> {
        return this._activeProject?.chapterCharGoals ?? {};
    }

    /** Set or clear a chapter's word goal */
    async setChapterWordGoal(chapterNumber: number, wordGoal?: number): Promise<void> {
        if (!this._activeProject || !Number.isSafeInteger(chapterNumber) || chapterNumber < 1) return;
        if (wordGoal !== undefined && (!Number.isSafeInteger(wordGoal) || wordGoal < 1)) return;
        if (wordGoal === undefined) {
            delete this._activeProject.chapterWordGoals[chapterNumber];
        } else {
            this._activeProject.chapterWordGoals[chapterNumber] = wordGoal;
        }
        await this.saveProjectFrontmatter(this._activeProject);
    }

    /** Set or clear a chapter's character goal */
    async setChapterCharGoal(chapterNumber: number, charGoal?: number): Promise<void> {
        if (!this._activeProject || !Number.isSafeInteger(chapterNumber) || chapterNumber < 1) return;
        if (charGoal !== undefined && (!Number.isSafeInteger(charGoal) || charGoal < 1)) return;
        if (charGoal === undefined) {
            delete this._activeProject.chapterCharGoals[chapterNumber];
        } else {
            this._activeProject.chapterCharGoals[chapterNumber] = charGoal;
        }
        await this.saveProjectFrontmatter(this._activeProject);
    }

    // ────────────────────────────────────
    //  Act / chapter descriptions
    // ────────────────────────────────────

    /** Get the description for a specific act */
    getActDescription(actNumber: number): string | undefined {
        return this._activeProject?.actDescriptions?.[actNumber];
    }

    /** Get all act descriptions */
    getActDescriptions(): Record<number, string> {
        return this._activeProject?.actDescriptions ?? {};
    }

    /** Set / update the description for a given act */
    async setActDescription(actNumber: number, description: string): Promise<void> {
        if (!this._activeProject) return;
        if (description.trim()) {
            this._activeProject.actDescriptions[actNumber] = description.trim();
        } else {
            delete this._activeProject.actDescriptions[actNumber];
        }
        await this.saveProjectFrontmatter(this._activeProject);
    }

    /** Get the description for a specific chapter */
    getChapterDescription(chapterNumber: number): string | undefined {
        return this._activeProject?.chapterDescriptions?.[chapterNumber];
    }

    /** Get all chapter descriptions */
    getChapterDescriptions(): Record<number, string> {
        return this._activeProject?.chapterDescriptions ?? {};
    }

    /** Set / update the description for a given chapter */
    async setChapterDescription(chapterNumber: number, description: string): Promise<void> {
        if (!this._activeProject) return;
        if (description.trim()) {
            this._activeProject.chapterDescriptions[chapterNumber] = description.trim();
        } else {
            delete this._activeProject.chapterDescriptions[chapterNumber];
        }
        await this.saveProjectFrontmatter(this._activeProject);
    }

    /** Apply a beat sheet template — sets acts, chapters, and act labels */
    async applyBeatSheet(template: BeatSheetTemplate): Promise<void> {
        if (!this._activeProject) return;
        // Merge acts
        const mergedActs = new Set([...this._activeProject.definedActs, ...template.acts]);
        this._activeProject.definedActs = Array.from(mergedActs).sort((a, b) => a - b);
        // Merge chapters
        if (template.chapters.length > 0) {
            const mergedChapters = new Set([...this._activeProject.definedChapters, ...template.chapters]);
            this._activeProject.definedChapters = Array.from(mergedChapters).sort((a, b) => a - b);
        }
        // Apply act labels (overwrite existing for matching acts)
        for (const [act, label] of Object.entries(template.actLabels)) {
            this._activeProject.actLabels[Number(act)] = label;
        }
        // Apply chapter labels (overwrite existing for matching chapters)
        if (template.chapterLabels) {
            for (const [ch, label] of Object.entries(template.chapterLabels)) {
                this._activeProject.chapterLabels[Number(ch)] = label;
            }
        }
        this._activeProject.activeBeatSheet = template.name;
        await this.saveProjectFrontmatter(this._activeProject);
    }

    /**
     * Create placeholder scenes from a beat sheet template's beat definitions.
     * Each beat becomes a scene with act, chapter, title, synopsis, and status='idea'.
     *
     * Chapter assignment logic:
     *  - If the beat has an explicit `chapter` field, use it.
     *  - If the template has a `chapters` array, derive chapter from beat index
     *    (beat index → template.chapters[index]).
     *  - Otherwise, derive chapter from beat order within each act
     *    (1st beat in act 1 → chapter 1, 2nd → chapter 2, etc.).
     */
    async createScenesFromBeats(template: BeatSheetTemplate): Promise<number> {
        if (!this._activeProject) return 0;
        let created = 0;

        // Global chapter counter for templates without a chapters array.
        // Each beat gets the next chapter number globally so chapters are
        // unique across all acts (beat 1 in act 1 → ch 1, beat 1 in act 2 → ch 4, etc.).
        let globalChapter = 0;

        // Global sequence counter — always assign sequential sequence numbers
        // so placeholder scenes sort correctly regardless of autoGenerateSequence.
        const allSequences = this.getAllScenes()
            .map(s => s.sequence ?? 0)
            .sort((a, b) => a - b);
        let nextSeq = allSequences.length > 0 ? allSequences[allSequences.length - 1] + 1 : 1;

        for (let i = 0; i < template.beats.length; i++) {
            const beat = template.beats[i];

            // Determine chapter
            let chapter: number | undefined;
            if (beat.chapter !== undefined) {
                // Explicit chapter on beat definition
                chapter = beat.chapter;
            } else if (template.chapters.length > 0 && i < template.chapters.length) {
                // Template has chapters array — map beat index to chapter
                chapter = template.chapters[i];
            } else {
                // No chapters array — assign globally incrementing chapter numbers
                globalChapter++;
                chapter = globalChapter;
            }

            // Fill missing chapter labels from beat labels for act-only templates
            if (chapter !== undefined && !this._activeProject.chapterLabels[chapter]) {
                this._activeProject.chapterLabels[chapter] = beat.label;
            }

            await this.createScene({
                title: beat.label,
                act: beat.act,
                chapter,
                sequence: nextSeq++,
                beatsheet: template.name,
                synopsis: beat.description,
                subtitle: beat.subtitle,
                arcAnchor: beat.arcAnchor,
                status: 'idea' as SceneStatus,
            });
            created++;
        }

        // Save any chapter labels we filled in
        if (created > 0) {
            await this.saveProjectFrontmatter(this._activeProject);
        }

        return created;
    }

    /**
     * Apply a custom story structure with the given number of acts,
     * chapters per act, and optionally create placeholder scenes.
     */
    async applyCustomStructure(
        numActs: number,
        chaptersPerAct: number,
        scenesPerChapter: number,
        createScenes: boolean,
    ): Promise<{ acts: number; chapters: number; scenes: number }> {
        if (!this._activeProject) return { acts: 0, chapters: 0, scenes: 0 };

        const acts: number[] = [];
        const chapters: number[] = [];
        let scenesCreated = 0;

        // Global sequence counter for placeholder scenes
        const allSequences = this.getAllScenes()
            .map(s => s.sequence ?? 0)
            .sort((a, b) => a - b);
        let nextSeq = allSequences.length > 0 ? allSequences[allSequences.length - 1] + 1 : 1;

        for (let a = 1; a <= numActs; a++) {
            acts.push(a);
            for (let c = 1; c <= chaptersPerAct; c++) {
                const chapterNum = (a - 1) * chaptersPerAct + c;
                chapters.push(chapterNum);

                if (createScenes) {
                    for (let s = 1; s <= scenesPerChapter; s++) {
                        const chLabel = this._activeProject.chapterLabels[chapterNum];
                        const title = chLabel
                            ? `Chapter ${chapterNum} — ${chLabel}`
                            : `Chapter ${chapterNum}`;
                        await this.createScene({
                            title,
                            act: a,
                            chapter: chapterNum,
                            sequence: nextSeq++,
                            status: 'idea' as SceneStatus,
                        });
                        scenesCreated++;
                    }
                }
            }
        }

        // Merge into project
        const mergedActs = new Set([...this._activeProject.definedActs, ...acts]);
        this._activeProject.definedActs = Array.from(mergedActs).sort((a, b) => a - b);
        const mergedChapters = new Set([...this._activeProject.definedChapters, ...chapters]);
        this._activeProject.definedChapters = Array.from(mergedChapters).sort((a, b) => a - b);

        await this.saveProjectFrontmatter(this._activeProject);

        return { acts: acts.length, chapters: chapters.length, scenes: scenesCreated };
    }

    // ────────────────────────────────────
    //  Scene Notes (external files)
    // ────────────────────────────────────

    /**
     * Get or create the external notes file path for a scene.
     * Returns the vault-relative path to the notes .md file.
     * If the scene doesn't have a notesFile yet, one is created.
     */
    async getOrCreateSceneNotesFile(scene: Scene): Promise<string> {
        if (scene.notesFile) {
            // Verify the file still exists
            const existing = this.resolveSceneNotesFile(scene);
            if (existing) {
                return this.migrateLegacySceneNotesName(scene, existing);
            }
        }

        // Create a new notes file
        const notesFolder = this.getSceneNotesFolder();
        await this.ensureFolder(notesFolder);

        const filePath = this.getUniqueSceneNotesPath(scene);

        // Migrate existing inline notes to the file. Do not add a title
        // heading here; the Scene Detail sidebar already shows the scene title.
        const initialContent = scene.notes ? `${scene.notes}\n` : '';

        await this.app.vault.create(filePath, initialContent);

        // Update scene frontmatter with the notesFile path
        await this.updateScene(scene.filePath, { notesFile: filePath });
        scene.notesFile = filePath;

        return filePath;
    }

    /**
     * Read-only lookup of a scene's external notes file path.
     *
    * Returns the vault-relative path if the scene has a `notesFile` *and* the
    * file still exists on disk. Both vault-relative paths and Scribe's
    * project-relative paths are accepted; otherwise returns `undefined`.
    * Crucially this does
     * **not** create a file — render paths (Inspector / InfoPanel / NotesView)
     * use it so that merely opening a scene doesn't sprout an empty
     * `Title - Notes.md`. Creation is deferred to `writeSceneNotes()` /
     * `getOrCreateSceneNotesFile()`, which are only called when the user
     * actually types something or explicitly opens the notes file.
     *
     * Issue #200.
     */
    getSceneNotesFile(scene: Scene): string | undefined {
        return this.resolveSceneNotesFile(scene)?.path;
    }

    /** Resolve a notesFile stored either relative to the vault or its project. */
    private resolveSceneNotesFile(scene: Scene): TFile | undefined {
        if (!scene.notesFile) return undefined;

        const notesPath = normalizePath(scene.notesFile);
        const direct = this.app.vault.getAbstractFileByPath(notesPath);
        if (direct instanceof TFile) return direct;

        if (!this._activeProject) return undefined;
        const baseFolder = deriveProjectFoldersFromFilePath(this._activeProject.filePath).baseFolder;
        const projectPath = normalizePath(`${baseFolder}/${notesPath}`);
        const projectRelative = this.app.vault.getAbstractFileByPath(projectPath);
        return projectRelative instanceof TFile ? projectRelative : undefined;
    }

    private getSceneNotesBaseName(scene: Scene): string {
        const safeTitle = (scene.title || 'Untitled')
            .replace(/[\\/:*?"<>|]/g, '-')
            .substring(0, 52)
            .trim() || 'Untitled';
        return `${safeTitle} - Notes`;
    }

    private getLegacySceneNotesBaseName(scene: Scene): string {
        return (scene.title || 'Untitled')
            .replace(/[\\/:*?"<>|]/g, '-')
            .substring(0, 60)
            .trim() || 'Untitled';
    }

    private getUniqueSceneNotesPath(scene: Scene, currentPath?: string): string {
        const notesFolder = this.getSceneNotesFolder();
        const baseName = this.getSceneNotesBaseName(scene);
        const current = currentPath ? normalizePath(currentPath) : '';
        let filePath = normalizePath(`${notesFolder}/${baseName}.md`);
        let dedupe = 1;
        while (this.app.vault.getAbstractFileByPath(filePath) && normalizePath(filePath) !== current) {
            filePath = normalizePath(`${notesFolder}/${baseName} (${dedupe}).md`);
            dedupe++;
        }
        return filePath;
    }

    private isLegacySceneNotesName(scene: Scene, file: TFile): boolean {
        const notesFolder = normalizePath(this.getSceneNotesFolder());
        if (!normalizePath(file.path).startsWith(`${notesFolder}/`)) return false;
        const legacyBase = this.getLegacySceneNotesBaseName(scene);
        if (file.basename === legacyBase) return true;
        const escaped = legacyBase.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
        return new RegExp(`^${escaped} \\(\\d+\\)$`).test(file.basename);
    }

    private async migrateLegacySceneNotesName(scene: Scene, file: TFile): Promise<string> {
        if (!this.isLegacySceneNotesName(scene, file)) return file.path;
        const targetPath = this.getUniqueSceneNotesPath(scene, file.path);
        if (normalizePath(targetPath) === normalizePath(file.path)) return file.path;
        await this.app.fileManager.renameFile(file, targetPath);
        await this.updateScene(scene.filePath, { notesFile: targetPath });
        scene.notesFile = targetPath;
        return targetPath;
    }

    /**
     * Read the content of a scene's external notes file.
     * Returns the raw markdown content, or undefined if no notes file exists.
     */
    async readSceneNotes(scene: Scene): Promise<string | undefined> {
        if (!scene.notesFile) return scene.notes || undefined;
        const file = this.resolveSceneNotesFile(scene);
        if (!file) return scene.notes || undefined;
        return this.app.vault.read(file);
    }

    /**
     * Write content to a scene's external notes file.
     * Creates the file if it doesn't exist yet.
     */
    async writeSceneNotes(scene: Scene, content: string): Promise<void> {
        const notesPath = await this.getOrCreateSceneNotesFile(scene);
        const file = this.app.vault.getAbstractFileByPath(notesPath);
        if (file && file instanceof TFile) {
            await this.app.vault.modify(file, content);
            void this.plugin.refreshOpenViews();
        }
    }

    /**
     * Open a scene's external notes file in an Obsidian editor tab.
     * Creates the file if it doesn't exist yet.
     */
    async openSceneNotes(scene: Scene): Promise<void> {
        const notesPath = await this.getOrCreateSceneNotesFile(scene);
        const file = this.app.vault.getAbstractFileByPath(notesPath);
        if (file && file instanceof TFile) {
            await this.app.workspace.getLeaf(false).openFile(file);
        }
    }

    /**
     * Delete a scene's external notes file and clear the notesFile reference.
     */
    async deleteSceneNotes(scene: Scene): Promise<void> {
        if (!scene.notesFile) return;
        const file = this.resolveSceneNotesFile(scene);
        if (file) {
            await this.app.fileManager.trashFile(file);
        }
        await this.updateScene(scene.filePath, { notesFile: undefined });
        scene.notesFile = undefined;
    }

    // ────────────────────────────────────
    //  Filter presets (per-project)
    // ────────────────────────────────────

    /** Get filter presets for the active project */
    getFilterPresets(): FilterPreset[] {
        return this._activeProject?.filterPresets ?? [];
    }

    /** Add a filter preset to the active project */
    async addFilterPreset(preset: FilterPreset): Promise<void> {
        if (!this._activeProject) return;
        this._activeProject.filterPresets.push(preset);
        await this.saveProjectFrontmatter(this._activeProject);
    }

    /** Remove a filter preset by index */
    async removeFilterPreset(index: number): Promise<void> {
        if (!this._activeProject) return;
        this._activeProject.filterPresets.splice(index, 1);
        await this.saveProjectFrontmatter(this._activeProject);
    }

    /** Persist the active Manuscript filter and sort for the current project. */
    async saveManuscriptViewState(filter: SceneFilter, sort: SortConfig): Promise<void> {
        if (!this._activeProject) return;

        const hasFilter = Object.values(filter).some(value =>
            value !== undefined && value !== '' && (!Array.isArray(value) || value.length > 0)
        );
        this._activeProject.manuscriptFilter = hasFilter
            ? JSON.parse(JSON.stringify(filter)) as SceneFilter
            : {};
        this._activeProject.manuscriptSort = { ...sort };
        await this.saveProjectFrontmatter(this._activeProject);
    }

    /** Get persisted corkboard positions from System/board.json */
    getCorkboardPositions(): Record<string, { x: number; y: number; z?: number; h?: number }> {
        // Return the in-memory cache (populated by loadCorkboardPositions)
        return this._activeProject?.corkboardPositions ?? {};
    }

    /** Load corkboard positions from System/board.json into the active project */
    async loadCorkboardPositions(): Promise<void> {
        if (!this._activeProject) return;
        try {
            const adapter = this.plugin.app.vault.adapter;
            const sysFolder = this.plugin.getProjectSystemFolder();
            const path = `${sysFolder}/board.json`;
            if (!await adapter.exists(path)) {
                this._activeProject.corkboardPositions = {};
                this.plugin.invalidateCorkboardCache();
                return;
            }
            const raw = JSON.parse(await adapter.read(path));
            const positions: Record<string, { x: number; y: number; z?: number; h?: number }> = {};
            if (raw.corkboardPositions && typeof raw.corkboardPositions === 'object') {
                for (const [key, value] of Object.entries(raw.corkboardPositions)) {
                    const v = value as { x?: unknown; y?: unknown; z?: unknown; h?: unknown };
                    const x = Number(v?.x);
                    const y = Number(v?.y);
                    const z = Number(v?.z);
                    if (!Number.isFinite(x) || !Number.isFinite(y)) continue;
                    const entry: { x: number; y: number; z?: number; h?: number } = Number.isFinite(z) ? { x, y, z } : { x, y };
                    const h = Number(v?.h);
                    if (Number.isFinite(h) && h > 0) entry.h = h;
                    positions[key] = entry;
                }
            }
            this._activeProject.corkboardPositions = positions;
            this.plugin.invalidateCorkboardCache();
        } catch {
            if (this._activeProject) {
                this._activeProject.corkboardPositions = {};
                this.plugin.invalidateCorkboardCache();
            }
        }
    }

    /** Persist corkboard positions to System/board.json */
    async setCorkboardPositions(positions: Record<string, { x: number; y: number; z?: number; h?: number }>): Promise<void> {
        if (!this._activeProject) return;

        const cleaned: Record<string, { x: number; y: number; z?: number; h?: number }> = {};
        for (const [path, pos] of Object.entries(positions)) {
            const x = Number(pos?.x);
            const y = Number(pos?.y);
            if (!Number.isFinite(x) || !Number.isFinite(y)) continue;
            const z = Number(pos?.z);
            const entry: { x: number; y: number; z?: number; h?: number } = Number.isFinite(z) ? { x, y, z } : { x, y };
            const h = Number((pos as unknown as Record<string, unknown>)?.h);
            if (Number.isFinite(h) && h > 0) entry.h = h;
            cleaned[path] = entry;
        }

        this._activeProject.corkboardPositions = cleaned;

        // Write to System/board.json
        try {
            const adapter = this.plugin.app.vault.adapter;
            const sysFolder = this.plugin.getProjectSystemFolder();
            if (!await adapter.exists(sysFolder)) {
                await this.plugin.app.vault.createFolder(sysFolder);
            }
            await adapter.write(`${sysFolder}/board.json`, JSON.stringify({ corkboardPositions: cleaned }, null, 2));
        } catch (e) {
            console.error('[StoryLine] Failed to save corkboard positions:', e);
        }
    }

    // ────────────────────────────────────
    //  Project frontmatter persistence
    // ────────────────────────────────────

    /**
     * Save project-specific data back to the project .md frontmatter.
     * Preserves the body content below the frontmatter.
     */
    async saveProjectFrontmatter(project: StoryLineProject): Promise<void> {
        const file = this.app.vault.getAbstractFileByPath(project.filePath);
        if (!file || !(file instanceof TFile)) return;

        const content = await this.app.vault.read(file);
        const fmMatch = content.match(/^---\r?\n([\s\S]*?)\r?\n---/);
        let existingFm: Record<string, unknown> = {};
        let body = content;

        if (fmMatch) {
            try {
                existingFm = parseYaml(fmMatch[1]) || {};
            } catch {
                existingFm = {};
            }
            body = content.slice(fmMatch[0].length);
        }

        // Update project-specific fields
        existingFm.type = 'storyline';
        existingFm.title = project.title;
        existingFm.created = project.created;
        if (typeof project.wordGoal === 'number' && Number.isSafeInteger(project.wordGoal) && project.wordGoal > 0) {
            existingFm.wordGoal = project.wordGoal;
        } else {
            delete existingFm.wordGoal;
        }
        if (typeof project.charGoal === 'number' && Number.isSafeInteger(project.charGoal) && project.charGoal > 0) {
            existingFm.charGoal = project.charGoal;
        } else {
            delete existingFm.charGoal;
        }

        if (project.bookId) {
            existingFm.bookId = project.bookId;
        }

        // Multi-language support — persist BCP-47 locale.
        if (project.locale) {
            existingFm.language = normalizeStoryLineLocale(project.locale);
            // Drop the legacy/community-PR key if both were present.
            if ('storyline-locale' in existingFm) delete existingFm['storyline-locale'];
        }

        // If we're rewriting the *active* project's frontmatter, also bring the
        // module-level word-count tokeniser in sync immediately.
        if (this._activeProject?.filePath === project.filePath) {
            this.applyActiveProjectLocale();
        }

        // Acts & chapters — only write if non-empty, remove if empty
        if (project.definedActs.length > 0) {
            existingFm.acts = project.definedActs;
        } else {
            delete existingFm.acts;
        }
        if (project.definedChapters.length > 0) {
            existingFm.chapters = project.definedChapters;
        } else {
            delete existingFm.chapters;
        }

        // Act labels (beat names)
                const normalizedVolumes = normalizeVolumes(project.volumes, project.volumeIdSeq);
                project.volumes = normalizedVolumes.volumes;
                project.volumeIdSeq = normalizedVolumes.volumeIdSeq;
                if (project.volumes.length > 0) {
                    existingFm.volumes = project.volumes;
                } else {
                    delete existingFm.volumes;
                }
                if (project.volumeIdSeq > 0) {
                    existingFm.volumeIdSeq = project.volumeIdSeq;
                } else {
                    delete existingFm.volumeIdSeq;
                }

                // Act labels (beat names)
        if (Object.keys(project.actLabels).length > 0) {
            existingFm.actLabels = project.actLabels;
        } else {
            delete existingFm.actLabels;
        }

        // Chapter labels
        if (Object.keys(project.chapterLabels).length > 0) {
            existingFm.chapterLabels = project.chapterLabels;
        } else {
            delete existingFm.chapterLabels;
        }

        if (Object.keys(project.chapterWordGoals).length > 0) {
            existingFm.chapterWordGoals = project.chapterWordGoals;
        } else {
            delete existingFm.chapterWordGoals;
        }
        if (Object.keys(project.chapterCharGoals).length > 0) {
            existingFm.chapterCharGoals = project.chapterCharGoals;
        } else {
            delete existingFm.chapterCharGoals;
        }

        // Act descriptions
        if (Object.keys(project.actDescriptions).length > 0) {
            existingFm.actDescriptions = project.actDescriptions;
        } else {
            delete existingFm.actDescriptions;
        }

        // Chapter descriptions
        if (Object.keys(project.chapterDescriptions).length > 0) {
            existingFm.chapterDescriptions = project.chapterDescriptions;
        } else {
            delete existingFm.chapterDescriptions;
        }

        // Filter presets
        if (project.filterPresets.length > 0) {
            existingFm.filterPresets = project.filterPresets;
        } else {
            delete existingFm.filterPresets;
        }

        if (project.manuscriptFilter && Object.keys(project.manuscriptFilter).length > 0) {
            existingFm.manuscriptFilter = project.manuscriptFilter;
        } else {
            delete existingFm.manuscriptFilter;
        }
        if (project.manuscriptSort && (project.manuscriptSort.field !== 'sequence' || project.manuscriptSort.direction !== 'asc')) {
            existingFm.manuscriptSort = project.manuscriptSort;
        } else {
            delete existingFm.manuscriptSort;
        }

        // corkboardPositions no longer stored in frontmatter — lives in System/board.json
        delete existingFm.corkboardPositions;

        // Series ID
        if (project.seriesId) {
            existingFm.seriesId = project.seriesId;
        } else {
            delete existingFm.seriesId;
        }
        if (project.seriesUuid) {
            existingFm.seriesUuid = project.seriesUuid;
        } else {
            delete existingFm.seriesUuid;
        }

        // Cover image
        if (project.coverImage) {
            existingFm.coverImage = project.coverImage;
        } else {
            delete existingFm.coverImage;
        }

        // Active beat sheet template
        if (project.activeBeatSheet) {
            existingFm.activeBeatSheet = project.activeBeatSheet;
        } else {
            delete existingFm.activeBeatSheet;
        }

        const newContent = `---\n${stringifyYaml(existingFm)}---${body}`;
        await this.app.vault.modify(file, newContent);
    }

    /**
     * Get scenes grouped by field, including empty groups for defined acts/chapters
     */
    /**
     * Get scenes grouped by field, including empty groups for defined acts/chapters
     * @deprecated Use queryService.getScenesGroupedByWithEmpty() directly
     */
    getScenesGroupedByWithEmpty(
        field: string,
        filter?: SceneFilter,
        sort?: SortConfig
    ): Map<string, Scene[]> {
        return this.queryService.getScenesGroupedByWithEmpty(
            field, filter, sort,
            this.getDefinedActs(),
            this.getDefinedChapters()
        );
    }

    // --- Private helpers ---

    private getNextSequence(afterScene?: Scene): number {
        // Only real scenes participate in the sequence space; corkboard notes
        // are excluded so they don't inflate the next sequence number.
        const allSequences = this.getAllScenes()
            .filter(s => !s.corkboardNote)
            .map(s => s.sequence ?? 0)
            .sort((a, b) => a - b);

        if (afterScene?.sequence !== undefined) {
            return afterScene.sequence + 1;
        }

        return allSequences.length > 0 ? allSequences[allSequences.length - 1] + 1 : 1;
    }

    private async ensureFolder(folderPath: string): Promise<void> {
        const normalized = normalizePath(folderPath);
        const existing = this.app.vault.getAbstractFileByPath(normalized);
        if (!existing) {
            await this.app.vault.createFolder(normalized);
        }
    }

    /**
     * Issue #77 \u2014 parse the user's `defaultSceneFrontmatter` setting (raw
     * YAML) into a plain object suitable for merging into a new scene's
     * frontmatter. Returns `undefined` when the setting is empty or invalid
     * so the caller can skip the merge cleanly.
     */
    private parseDefaultSceneFrontmatter(): Record<string, unknown> | undefined {
        const raw = this.plugin.settings.defaultSceneFrontmatter;
        if (!raw || !raw.trim()) return undefined;
        try {
            const parsed = parseYaml(raw);
            if (parsed && typeof parsed === 'object' && !Array.isArray(parsed)) {
                return parsed as unknown as Record<string, unknown>;
            }
        } catch (err) {
            console.warn('StoryLine: invalid YAML in defaultSceneFrontmatter setting', err);
        }
        return undefined;
    }

    /**
     * Issue #77 \u2014 seed `universalFields` with `defaultValue` from every
     * scene-category template that defines one, without overwriting any
     * value the caller already supplied.
     */
    private seedSceneUniversalDefaults(existing: Record<string, unknown> | undefined): Record<string, unknown> | undefined {
        const templates = this.plugin?.fieldTemplates?.getAll?.() ?? [];
        const sceneTemplates = templates.filter(t => (t.category || 'character') === 'scene' && t.defaultValue);
        if (sceneTemplates.length === 0) return existing;
        const out: Record<string, unknown> = { ...(existing || {}) };
        for (const t of sceneTemplates) {
            if (out[t.id] !== undefined && out[t.id] !== '' && !(Array.isArray(out[t.id]) && (out[t.id] as unknown[]).length === 0)) continue;
            const dv = t.defaultValue!;
            if (t.type === 'multi-select') {
                out[t.id] = dv.split(',').map(s => s.trim()).filter(Boolean);
            } else if (t.type === 'number') {
                const numberValue = Number(dv);
                if (Number.isFinite(numberValue)) out[t.id] = numberValue;
            } else {
                out[t.id] = dv;
            }
        }
        return Object.keys(out).length > 0 ? out : undefined;
    }

    // ────────────────────────────────────
    //  Split & Merge
    // ────────────────────────────────────

    /**
     * Split a scene into two at a given character offset in the body text.
     * Scene A keeps the original's metadata. Scene B inherits all metadata
     * (including status) but gets a new sequence number.
     *
     * Returns [sceneA file, sceneB file].
     */
    async splitScene(
        filePath: string,
        splitOffset: number,
        titleA?: string,
        titleB?: string,
    ): Promise<[TFile, TFile]> {
        const scene = this.scenes.get(filePath);
        if (!scene) throw new Error('Scene not found');

        const body = scene.body || '';
        const bodyA = body.substring(0, splitOffset).trim();
        const bodyB = body.substring(splitOffset).trim();

        // Scene A: update existing file with first half
        const file = this.app.vault.getAbstractFileByPath(filePath);
        if (!file || !(file instanceof TFile)) throw new Error('Scene file not found');

        const updatesA: Partial<Scene> = { body: bodyA };
        if (titleA) updatesA.title = titleA;
        await MetadataParser.updateFrontmatter(this.app, file, updatesA);
        const parsedA = await MetadataParser.parseFile(this.app, file);
        if (parsedA) this.scenes.set(file.path, parsedA);
        this.bumpVersion(file.path);

        // Shift sequence numbers for all scenes after the original
        const origSeq = scene.sequence ?? 0;
        const allScenes = this.getAllScenes()
            .filter(s => (s.sequence ?? 0) > origSeq)
            .sort((a, b) => (b.sequence ?? 0) - (a.sequence ?? 0)); // descending to avoid collisions
        for (const s of allScenes) {
            await this.updateScene(s.filePath, { sequence: (s.sequence ?? 0) + 1 });
        }

        // Scene B: create new file inheriting metadata
         
        const inherited: Partial<Scene> = { ...scene };
        delete inherited.filePath;
        delete inherited.body;
        delete inherited.wordcount;
        delete inherited.created;
        delete inherited.modified;
        const sceneB: Partial<Scene> = {
            ...inherited,
            title: titleB || `${scene.title} (part 2)`,
            sequence: origSeq + 1,
            body: bodyB,
        };

        const fileB = await this.createScene(sceneB);
        new Notice(`Split "${scene.title}" into two scenes`);
        return [file, fileB];
    }

    /**
     * Merge two or more adjacent scenes into one.
     * The first scene's file is kept; subsequent scenes are deleted.
     * Metadata is combined: characters unioned, lower status kept, etc.
     *
     * @param filePaths  Ordered list of scene file paths to merge
     * @param mergedTitle  Optional title for the merged scene
     * @returns The merged scene's TFile
     */
    async mergeScenes(filePaths: string[], mergedTitle?: string): Promise<TFile> {
        if (filePaths.length < 2) throw new Error('Need at least 2 scenes to merge');

        const scenes = filePaths.map(fp => this.scenes.get(fp)).filter(Boolean) as Scene[];
        if (scenes.length < 2) throw new Error('Could not find all scenes');

        const primary = scenes[0];
        const rest = scenes.slice(1);

        // Combine body text with separators
        const combinedBody = scenes
            .map(s => (s.body || '').trim())
            .filter(b => b.length > 0)
            .join('\n\n---\n\n');

        // Union characters (deduplicated)
        const charSet = new Set<string>();
        for (const s of scenes) {
            if (s.pov) charSet.add(s.pov);
            if (s.characters) s.characters.forEach(c => charSet.add(c));
        }

        // Union tags (deduplicated)
        const tagSet = new Set<string>();
        for (const s of scenes) {
            if (s.tags) (s.tags as string[]).forEach((t: string) => tagSet.add(t));
        }

        // Keep lower (earlier) status
        const lowestStatus = scenes.reduce((lowest, s) => {
            const statusOrder = getStatusOrder();
            const idxCurrent = statusOrder.indexOf(s.status as SceneStatus);
            const idxLowest = statusOrder.indexOf(lowest as SceneStatus);
            // -1 means not found; treat as highest so it doesn't win
            const safeCurrent = idxCurrent >= 0 ? idxCurrent : statusOrder.length;
            const safeLowest = idxLowest >= 0 ? idxLowest : statusOrder.length;
            return safeCurrent < safeLowest ? s.status : lowest;
        }, primary.status || 'idea');

        // Combine locations if different
        const locations = [...new Set(scenes.map(s => s.location).filter(Boolean))];
        const mergedLocation = locations.length === 1 ? locations[0] : locations.join(', ');

        // Union setup/payoff links
        const setupSet = new Set<string>();
        const payoffSet = new Set<string>();
        for (const s of scenes) {
            if (s.setup_scenes) s.setup_scenes.forEach(x => setupSet.add(x));
            if (s.payoff_scenes) s.payoff_scenes.forEach(x => payoffSet.add(x));
        }

        // Build merged updates for primary scene
        const updates: Partial<Scene> = {
            body: combinedBody,
            title: mergedTitle || primary.title,
            characters: [...charSet],
            tags: [...tagSet],
            status: lowestStatus,
            location: mergedLocation,
            setup_scenes: setupSet.size > 0 ? [...setupSet] : undefined,
            payoff_scenes: payoffSet.size > 0 ? [...payoffSet] : undefined,
        };

        // Update the primary scene
        const primaryFile = this.app.vault.getAbstractFileByPath(primary.filePath);
        if (!primaryFile || !(primaryFile instanceof TFile)) throw new Error('Primary scene file not found');
        await MetadataParser.updateFrontmatter(this.app, primaryFile, updates);
        const parsed = await MetadataParser.parseFile(this.app, primaryFile);
        if (parsed) this.scenes.set(primaryFile.path, parsed);
        this.bumpVersion(primaryFile.path);

        // Delete the other scenes
        for (const s of rest) {
            await this.deleteScene(s.filePath);
        }

        // Resequence remaining scenes to close gaps
        const ordered = this.getAllScenes()
            .sort((a, b) => (a.sequence ?? 0) - (b.sequence ?? 0))
            .map(s => s.filePath);
        await this.resequenceScenes(ordered);

        new Notice(`Merged ${scenes.length} scenes into "${updates.title}"`);
        return primaryFile;
    }
}
/* eslint-enable @typescript-eslint/no-unsafe-member-access, @typescript-eslint/no-unsafe-assignment, @typescript-eslint/no-unsafe-argument, @typescript-eslint/no-unnecessary-type-assertion -- end of file-wide suppression block opened at line 1 */
