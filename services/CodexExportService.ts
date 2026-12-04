import { App, normalizePath, Notice, TFile } from 'obsidian';
import { strToU8, zipSync } from 'fflate';
import type { Character } from '../models/Character';
import type { CodexCategoryDef, CodexEntry } from '../models/Codex';
import { BUILTIN_CODEX_CATEGORIES, makeCustomCodexCategory, withLinkingSection } from '../models/Codex';
import type { StoryLocation, StoryWorld } from '../models/Location';
import { LOCATION_CATEGORIES, WORLD_CATEGORIES } from '../models/Location';
import { normalizeField, type CustomSection } from '../components/CustomSectionsRenderer';
import type { UniversalFieldTemplate } from './FieldTemplateService';
import { MetadataParser } from './MetadataParser';
import type SceneCardsPlugin from '../main';

export interface CodexExportSelection {
    characters: boolean;
    worlds: boolean;
    locations: boolean;
    codex: string[];
}

interface ExportField {
    key: string;
    label: string;
}

interface ExportSection {
    title: string;
    fields: ExportField[];
}

interface ExportRecord {
    kind: 'character' | 'world' | 'location' | 'codex';
    categoryId?: string;
    categoryLabel?: string;
    categoryFolder?: string;
    name: string;
    type: string;
    filePath: string;
    values: Record<string, unknown>;
    sections: ExportSection[];
    customSections: CustomSection[];
    universalFields: UniversalFieldTemplate[];
    relationType?: 'character' | 'codex';
}

interface ManifestEntry {
    kind: ExportRecord['kind'];
    categoryId?: string;
    categoryLabel?: string;
    name: string;
    type: string;
    recordId?: string;
    sourcePath?: string;
    path: string;
}

const CHARACTER_SECTIONS: ExportSection[] = [
    { title: 'Basic Information', fields: [
        { key: 'tagline', label: 'Tagline' }, { key: 'nickname', label: 'Nickname' },
        { key: 'aliases', label: 'Aliases' }, { key: 'age', label: 'Age' },
        { key: 'role', label: 'Role' }, { key: 'occupation', label: 'Occupation' },
        { key: 'residency', label: 'Residency' }, { key: 'locations', label: 'Key Locations' },
        { key: 'family', label: 'Family' }, { key: 'roles', label: 'Role History' },
        { key: 'relations', label: 'Relations' }, { key: 'relationHistory', label: 'Relationship History' },
    ] },
    { title: 'Physical Characteristics', fields: [
        { key: 'appearance', label: 'Appearance' }, { key: 'distinguishingFeatures', label: 'Distinguishing Features' },
        { key: 'style', label: 'Style' }, { key: 'quirks', label: 'Quirks' },
    ] },
    { title: 'Personality', fields: [
        { key: 'personality', label: 'Personality' }, { key: 'internalMotivation', label: 'Internal Motivation' },
        { key: 'externalMotivation', label: 'External Motivation' }, { key: 'strengths', label: 'Strengths' },
        { key: 'flaws', label: 'Flaws' }, { key: 'fears', label: 'Fears' },
        { key: 'belief', label: 'Belief' }, { key: 'misbelief', label: 'Misbelief' },
        { key: 'motivation', label: 'Motivation (legacy field)' },
    ] },
    { title: 'Backstory', fields: [
        { key: 'formativeMemories', label: 'Formative Memories' }, { key: 'accomplishments', label: 'Accomplishments / Failures' },
        { key: 'secrets', label: 'Secrets' }, { key: 'backstory', label: 'Backstory (legacy field)' },
    ] },
    { title: 'Character Arc', fields: [
        { key: 'startingPoint', label: 'Starting Point' }, { key: 'goal', label: 'Goal' },
        { key: 'expectedChange', label: 'Expected Change' }, { key: 'arc', label: 'Arc (legacy field)' },
    ] },
    { title: 'Other', fields: [
        { key: 'habits', label: 'Habits' }, { key: 'props', label: 'Props' },
    ] },
    { title: 'Linking & Matching', fields: [
        { key: 'entryType', label: 'Type' }, { key: 'caseSensitive', label: 'Case-sensitive matching' },
        { key: 'excludeTerms', label: 'Exclude Terms' },
    ] },
];

const LINKING_FIELDS: ExportField[] = [
    { key: 'entryType', label: 'Type' }, { key: 'caseSensitive', label: 'Case-sensitive matching' },
    { key: 'excludeTerms', label: 'Exclude Terms' },
];

const CHARACTER_RELATION_FIELDS = [
    'allies', 'enemies', 'romantic', 'mentors', 'otherRelations', 'customRelations',
    'siblings', 'halfSiblings', 'twins', 'parents', 'children', 'stepParents', 'stepChildren',
    'adoptiveParents', 'adoptedChildren', 'guardians', 'wards', 'grandparents', 'grandchildren',
    'auntsUncles', 'niecesNephews', 'cousins', 'inLaws', 'spouses', 'exPartners', 'friends',
    'bestFriends', 'confidants', 'acquaintances', 'rivals', 'betrayers', 'avengers', 'mentees',
    'leaders', 'followers', 'bosses', 'subordinates', 'commanders', 'secondsInCommand', 'masters',
    'apprentices', 'colleagues', 'businessPartners', 'clients', 'handlers', 'assets', 'protectors',
    'dependents', 'owesDebtTo', 'swornTo', 'boundByOath', 'idolizes', 'fearsPeople', 'obsessedWith',
] as const;

const RESERVED_WINDOWS_NAMES = /^(con|prn|aux|nul|com[1-9]|lpt[1-9])(?:\..*)?$/i;

function compareText(left: string, right: string): number {
    return left < right ? -1 : left > right ? 1 : 0;
}

function displayValue(value: unknown): string {
    if (value === undefined || value === null || value === '') return '_Not set_';
    if (typeof value === 'boolean') return value ? 'Yes' : 'No';
    if (Array.isArray(value)) {
        if (value.length === 0) return '_Not set_';
        return value.every(item => item === null || ['string', 'number', 'boolean'].includes(typeof item))
            ? value.map(item => String(item)).join(', ')
            : JSON.stringify(value, null, 2);
    }
    if (typeof value === 'object') return JSON.stringify(value, null, 2);
    if (typeof value === 'bigint') return value.toString();
    if (typeof value === 'symbol') return value.description ?? value.toString();
    if (typeof value === 'function') return value.name || '[Function]';
    return '_Not set_';
}

function textValue(value: unknown, fallback: string): string {
    if (typeof value === 'string') return value || fallback;
    if (typeof value === 'number' || typeof value === 'boolean') return String(value);
    return fallback;
}

function asUint8Array(value: unknown): Uint8Array {
    if (value instanceof Uint8Array) return value;
    throw new TypeError('Expected ZIP data to be a Uint8Array');
}

function toArrayBuffer(bytes: Uint8Array): ArrayBuffer {
    const buffer = new ArrayBuffer(bytes.byteLength);
    new Uint8Array(buffer).set(bytes);
    return buffer;
}

function renderField(label: string, value: unknown): string[] {
    const formatted = displayValue(value);
    if (formatted === '_Not set_') return [`- **${label}:** _Not set_`];
    if (formatted.includes('\n')) return [`- **${label}:**`, ...formatted.split('\n').map(line => `  ${line}`)];
    return [`- **${label}:** ${formatted}`];
}

function safeComponent(value: string): string {
    const invalidCharacters = new Set('<>:"/\\|?*');
    let result = Array.from(value.normalize('NFKC'), character => {
        const codePoint = character.codePointAt(0) ?? 0;
        return codePoint < 0x20 || invalidCharacters.has(character) ? '-' : character;
    }).join('').replace(/[. ]+$/g, '');
    if (!result) result = 'Untitled';
    if (RESERVED_WINDOWS_NAMES.test(result)) result = `_${result}`;
    return result;
}

function allocateName(name: string, extension: string, used: Set<string>): string {
    const stem = safeComponent(name);
    let candidate = `${stem}${extension}`;
    let suffix = 2;
    while (used.has(candidate.toLowerCase())) candidate = `${stem} (${suffix++})${extension}`;
    used.add(candidate.toLowerCase());
    return candidate;
}

function asRecord(value: unknown): Record<string, unknown> {
    return value && typeof value === 'object' && !Array.isArray(value) ? value as Record<string, unknown> : {};
}

function customFieldKey(section: string, field: string): string {
    return `${section} :: ${field}`;
}

function toSections(categories: Array<{ title: string; fields: Array<{ key: string; label: string }> }>): ExportSection[] {
    return categories.map(section => ({
        title: section.title,
        fields: section.fields.map(field => ({ key: field.key, label: field.label })),
    }));
}

function relativeProjectPath(filePath: string, projectBase: string): string | undefined {
    const normalizedPath = normalizePath(filePath);
    const normalizedBase = normalizePath(projectBase).replace(/\/$/, '');
    return normalizedPath.startsWith(`${normalizedBase}/`) ? normalizedPath.slice(normalizedBase.length + 1) : undefined;
}

function decodeDataUri(source: string): { mime: string; bytes: Uint8Array } | null {
    const match = source.match(/^data:([^;,]+)?(;base64)?,([\s\S]*)$/i);
    if (!match) return null;
    const mime = match[1] || 'application/octet-stream';
    if (match[2]) {
        const binary = window.atob(match[3]);
        return { mime, bytes: Uint8Array.from(binary, char => char.charCodeAt(0)) };
    }
    return { mime, bytes: new TextEncoder().encode(decodeURIComponent(match[3])) };
}

function extensionForMime(mime: string): string {
    const known: Record<string, string> = {
        'image/jpeg': '.jpg', 'image/png': '.png', 'image/gif': '.gif', 'image/webp': '.webp',
        'image/svg+xml': '.svg', 'image/avif': '.avif', 'image/bmp': '.bmp',
    };
    return known[mime.toLowerCase()] || '.bin';
}

export class CodexExportService {
    private app: App;
    private plugin: SceneCardsPlugin;

    constructor(plugin: SceneCardsPlugin) {
        this.plugin = plugin;
        this.app = plugin.app;
    }

    getCategoryOptions(): Array<{ id: string; label: string }> {
        const definitions = this.categoryDefinitions();
        return definitions.map(category => ({ id: category.id, label: category.label }));
    }

    async export(selection: CodexExportSelection): Promise<string> {
        const project = this.plugin.sceneManager.activeProject;
        if (!project) throw new Error('No active project');

        const categories = this.categoryDefinitions();
        const records = this.collectRecords(selection, categories);
        const files: Record<string, Uint8Array> = {};
        const warnings: string[] = [];
        const copiedImages: string[] = [];
        const imagePathBySource = new Map<string, string>();
        const imageNames = new Set<string>();
        const usedEntryNames = new Map<string, Set<string>>();
        const manifestEntries: ManifestEntry[] = [];
        const projectBase = project.sceneFolder.replace(/\/Scenes\/?$/, '');

        records.sort((left, right) => compareText(left.kind, right.kind)
            || compareText(left.categoryId || '', right.categoryId || '')
            || compareText(left.name, right.name)
            || compareText(left.filePath, right.filePath));

        for (const record of records) {
            const directory = this.recordDirectory(record);
            const used = usedEntryNames.get(directory) || new Set<string>();
            usedEntryNames.set(directory, used);
            const filename = allocateName(record.name, '.md', used);
            const archivePath = `${directory}${filename}`;
            const markdown = await this.renderRecord(record, archivePath, files, copiedImages, imagePathBySource, imageNames, warnings);
            files[archivePath] = asUint8Array(strToU8(markdown));
            manifestEntries.push({
                kind: record.kind,
                ...(record.categoryId ? { categoryId: record.categoryId } : {}),
                ...(record.categoryLabel ? { categoryLabel: record.categoryLabel } : {}),
                name: record.name,
                type: record.type,
                ...(typeof record.values.entityId === 'string' ? { recordId: record.values.entityId } : {}),
                ...(relativeProjectPath(record.filePath, projectBase) ? { sourcePath: relativeProjectPath(record.filePath, projectBase) } : {}),
                path: archivePath,
            });
        }

        const selectedKeys = [
            ...(selection.characters ? ['characters'] : []),
            ...(selection.worlds ? ['worlds'] : []),
            ...(selection.locations ? ['locations'] : []),
            ...selection.codex.map(id => `codex:${id}`),
        ];
        const manifest = {
            format: 'storyline-scribe-codex-export',
            formatVersion: 1,
            exportedAt: new Date().toISOString(),
            project: { title: project.title, format: 'markdown' },
            selection: selectedKeys,
            categories: categories.map(category => ({ id: category.id, label: category.label, folder: category.folder, builtIn: category.builtIn === true })),
            enabledCategories: [...(this.plugin.settings.codexEnabledCategories || [])],
            entries: manifestEntries,
            images: copiedImages,
            warnings,
            schema: this.buildSchema(categories),
        };
        files['manifest.json'] = asUint8Array(strToU8(JSON.stringify(manifest, null, 2)));
        files['README.md'] = asUint8Array(strToU8(`# ${project.title} Codex Export\n\nExported ${new Date().toISOString()}.\n\nThis archive contains Markdown sheets for the selected Codex groups. See \`manifest.json\` for field definitions and entry mappings.\n`));

        const archive = asUint8Array(zipSync(files, { level: 6 }));
        const exportFolder = normalizePath(`${projectBase}/Exports`);
        if (!(await this.app.vault.adapter.exists(exportFolder))) await this.app.vault.createFolder(exportFolder);
        const target = await this.availableExportPath(exportFolder, `${safeComponent(project.title)}-codex.zip`);
        await this.app.vault.adapter.writeBinary(target, toArrayBuffer(archive));
        new Notice(`Codex exported to ${target}`);
        return target;
    }

    private categoryDefinitions(): CodexCategoryDef[] {
        const definitions = new Map<string, CodexCategoryDef>();
        for (const category of BUILTIN_CODEX_CATEGORIES) definitions.set(category.id, withLinkingSection(category));
        for (const category of this.plugin.codexManager.getCategories()) definitions.set(category.id, category);
        for (const category of this.plugin.settings.codexCustomCategories || []) {
            if (category?.id && !definitions.has(category.id)) {
                definitions.set(category.id, makeCustomCodexCategory(category.id, category.label || category.id, category.icon));
            }
        }
        for (const entry of this.plugin.codexManager.getAllEntries()) {
            if (!definitions.has(entry.type)) {
                definitions.set(entry.type, {
                    id: entry.type, label: entry.type, icon: 'file-text', folder: entry.type,
                    categories: [], fieldKeys: [], builtIn: false,
                });
            }
        }
        return Array.from(definitions.values()).sort((left, right) => compareText(left.id, right.id));
    }

    private collectRecords(selection: CodexExportSelection, categories: CodexCategoryDef[]): ExportRecord[] {
        const records: ExportRecord[] = [];
        const templates = this.plugin.fieldTemplates.getAll();
        if (selection.characters) {
            for (const item of this.plugin.characterManager.getAllCharacters()) {
                records.push(this.createRecord('character', item, CHARACTER_SECTIONS, this.plugin.settings.characterCustomSections || [], templates.filter(field => (field.category || 'character') === 'character'), 'character'));
            }
        }
        const worldSections = toSections(WORLD_CATEGORIES);
        if (!worldSections.some(section => section.title === 'Linking & Matching')) worldSections.push({ title: 'Linking & Matching', fields: LINKING_FIELDS });
        if (selection.worlds) {
            for (const item of this.plugin.locationManager.getAllWorlds()) {
                records.push(this.createRecord('world', item, worldSections, this.plugin.settings.locationCustomSections || [], templates.filter(field => field.category === 'world')));
            }
        }
        const locationSections = [{ title: 'Hierarchy', fields: [
            { key: 'world', label: 'World' }, { key: 'parent', label: 'Parent Location' },
        ] }, ...toSections(LOCATION_CATEGORIES)];
        if (!locationSections.some(section => section.title === 'Linking & Matching')) locationSections.push({ title: 'Linking & Matching', fields: LINKING_FIELDS });
        if (selection.locations) {
            for (const item of this.plugin.locationManager.getAllLocations()) {
                records.push(this.createRecord('location', item, locationSections, this.plugin.settings.locationCustomSections || [], templates.filter(field => field.category === 'location')));
            }
        }
        for (const categoryId of selection.codex) {
            const category = categories.find(item => item.id === categoryId);
            if (!category) continue;
            const sections = category.categories.map(section => ({
                title: section.title,
                fields: section.fields.filter(field => field.key !== 'name').map(field => ({ key: field.key, label: field.label })),
            }));
            const customSections = this.plugin.settings.codexCategoryCustomSections?.[categoryId] || [];
            const categoryTemplates = templates.filter(field => field.category === categoryId);
            for (const item of this.plugin.codexManager.getEntries(categoryId)) {
                records.push(this.createRecord('codex', item, sections, customSections, categoryTemplates, 'codex', category));
            }
        }
        return records;
    }

    private createRecord(
        kind: ExportRecord['kind'], item: Character | StoryWorld | StoryLocation | CodexEntry,
        sections: ExportSection[], customSections: CustomSection[], universalFields: UniversalFieldTemplate[],
        relationType?: ExportRecord['relationType'], category?: CodexCategoryDef,
    ): ExportRecord {
        const values = item as unknown as Record<string, unknown>;
        return {
            kind,
            ...(category ? { categoryId: category.id, categoryLabel: category.label, categoryFolder: category.folder } : {}),
            name: textValue(values.name, 'Untitled'),
            type: kind === 'codex' ? textValue(values.type, category?.id || 'unknown') : kind,
            filePath: textValue(values.filePath, ''),
            values,
            sections,
            customSections,
            universalFields,
            ...(relationType ? { relationType } : {}),
        };
    }

    private recordDirectory(record: ExportRecord): string {
        if (record.kind === 'character') return 'Codex/Characters/';
        if (record.kind === 'world') return 'Codex/Locations/Worlds/';
        if (record.kind === 'location') return 'Codex/Locations/Places/';
        const folder = record.categoryFolder || record.categoryId || 'Other';
        return `Codex/${folder.split(/[\\/]+/).filter(Boolean).map(safeComponent).join('/')}/`;
    }

    private async renderRecord(
        record: ExportRecord, archivePath: string, files: Record<string, Uint8Array>, copiedImages: string[],
        imagePathBySource: Map<string, string>, imageNames: Set<string>, warnings: string[],
    ): Promise<string> {
        const source = await this.readRecordSource(record.filePath);
        record = { ...record, values: { ...source.frontmatter, ...record.values } };
        const lines = [`---`, `type: ${JSON.stringify(record.type)}`, `---`, '', `# ${record.name}`, ''];
        const imageLines = await this.renderImages(record, archivePath, files, copiedImages, imagePathBySource, imageNames, warnings);
        if (imageLines.length) lines.push('## Images', '', ...imageLines, '');

        for (const section of record.sections) {
            lines.push(`## ${section.title}`, '');
            for (const field of section.fields) {
                if (field.key === 'image' || field.key === 'gallery') continue;
                if (field.key === 'relations' && record.relationType) {
                    lines.push(...this.renderRelations(record), '');
                } else if (field.key === 'roles') {
                    lines.push(...this.renderRoles(record.values.roles), '');
                } else if (field.key === 'relationHistory') {
                    lines.push(...this.renderRelationshipHistory(record.values.relationHistory), '');
                } else {
                    lines.push(...renderField(field.label, record.values[field.key]));
                }
            }
        }
        if (record.relationType === 'codex') {
            lines.push('## Relations', '', ...this.renderCodexRelations(record.values.relations), '');
        }

        const knownCustom = new Set<string>();
        const custom = asRecord(record.values.custom);
        for (const section of record.customSections) {
            lines.push(`## ${section.title}`, '');
            for (const rawField of section.fields) {
                const field = normalizeField(rawField);
                const key = customFieldKey(section.title, field.name);
                knownCustom.add(key);
                lines.push(...renderField(field.name, custom[key]));
            }
        }

        if (record.universalFields.length) {
            lines.push('## Universal Fields', '');
            for (const field of record.universalFields) lines.push(...renderField(field.label, asRecord(record.values.universalFields)[field.id]));
        }

        const knownKeys = new Set(record.sections.flatMap(section => section.fields.map(field => field.key)));
        for (const key of CHARACTER_RELATION_FIELDS) knownKeys.add(key);
        for (const key of ['name', 'type', 'image', 'gallery', 'filePath', 'entityId', 'created', 'modified', 'notes', 'books', 'booksById', 'sortOrder', 'custom', 'universalFields', 'relations', 'fromSeries']) knownKeys.add(key);
        knownKeys.add('customRelationType');
        const customValues = Object.entries(custom).filter(([key]) => !knownCustom.has(key));
        const extensionValues = Object.entries(record.values).filter(([key]) => !knownKeys.has(key));
        if (customValues.length || extensionValues.length) {
            lines.push('## Custom Fields', '');
            for (const [key, value] of [...customValues, ...extensionValues]) lines.push(...renderField(key, value));
        }

        lines.push('## Record Details', '');
        for (const [key, label] of [['created', 'Created'], ['modified', 'Modified'], ['books', 'Books'], ['booksById', 'Book IDs'], ['sortOrder', 'Sort Order']]) {
            lines.push(...renderField(label, record.values[key]));
        }
        lines.push('## Notes', '', ...renderField('Notes', source.frontmatter.notes));
        lines.push('', '## Story Notes', '', source.body.trim() || '_Not set_');
        return `${lines.join('\n').trimEnd()}\n`;
    }

    private async readRecordSource(filePath: string): Promise<{ frontmatter: Record<string, unknown>; body: string }> {
        const file = this.app.vault.getAbstractFileByPath(normalizePath(filePath));
        if (!(file instanceof TFile)) return { frontmatter: {}, body: '' };
        try {
            const content = await this.app.vault.read(file);
            return {
                frontmatter: MetadataParser.extractFrontmatter(content) || {},
                body: MetadataParser.extractBody(content),
            };
        } catch {
            return { frontmatter: {}, body: '' };
        }
    }

    private renderRelations(record: ExportRecord): string[] {
        const lines = ['- **Relations:**'];
        const relations = Array.isArray(record.values.relations) ? record.values.relations as Array<Record<string, unknown>> : [];
        if (!relations.length) lines.push('  - _Not set_');
        for (const relation of relations) {
            const category = textValue(relation.category, 'Custom');
            const type = textValue(relation.type, 'relation');
            const target = textValue(relation.target, '');
            const inverseType = textValue(relation.inverseType, '');
            const annotations = [
                inverseType ? `Inverse: ${inverseType}` : '',
                relation.twoWay === false ? 'Two-way: No' : relation.twoWay === true ? 'Two-way: Yes' : '',
            ].filter(Boolean);
            lines.push(`  - **${category} - ${type}:** ${target ? `[[${target}]]` : '_Not set_'}${annotations.length ? ` (${annotations.join('; ')})` : ''}`);
        }
        const legacy: Array<[string, string]> = CHARACTER_RELATION_FIELDS.map(key => [key, key.replace(/([A-Z])/g, ' $1').replace(/^./, char => char.toUpperCase())]);
        const legacyValues = legacy.filter(([key]) => Array.isArray(record.values[key]) && (record.values[key] as unknown[]).length > 0);
        if (legacyValues.length) {
            lines.push('  - **Legacy Relation Lists:**');
            for (const [key, label] of legacyValues) lines.push(`    - **${label}:** ${displayValue(record.values[key])}`);
        }
        lines.push(`  - **Custom Relation Type:** ${displayValue(record.values.customRelationType)}`);
        return lines;
    }

    private renderRoles(value: unknown): string[] {
        if (!Array.isArray(value) || value.length === 0) return ['- **Role History:** _Not set_'];
        return ['- **Role History:**', ...value.map(item => {
            const role = asRecord(item);
            const from = textValue(role.from, '');
            const plotline = textValue(role.plotline, '');
            const book = textValue(role.book, '');
            const details = [from ? `from ${from}` : '', plotline ? `plotline ${plotline}` : '', book ? `book ${book}` : ''].filter(Boolean);
            return `  - ${textValue(role.role, 'Role')}${details.length ? ` (${details.join('; ')})` : ''}`;
        })];
    }

    private renderRelationshipHistory(value: unknown): string[] {
        if (!Array.isArray(value) || value.length === 0) return ['- **Relationship History:** _Not set_'];
        return ['- **Relationship History:**', ...value.map(item => `  - ${JSON.stringify(item)}`)];
    }

    private renderCodexRelations(value: unknown): string[] {
        if (!Array.isArray(value) || value.length === 0) return ['- _Not set_'];
        return value.map(item => {
            const relation = asRecord(item);
            const inverseType = textValue(relation.inverseType, '');
            const annotations = [inverseType ? `Inverse: ${inverseType}` : '', relation.twoWay === false ? 'Two-way: No' : ''].filter(Boolean);
            return `- **${textValue(relation.category, 'Custom')} - ${textValue(relation.type, 'relation')}:** ${textValue(relation.target, '_Not set_')}${annotations.length ? ` (${annotations.join('; ')})` : ''}`;
        });
    }

    private async renderImages(
        record: ExportRecord, archivePath: string, files: Record<string, Uint8Array>, copiedImages: string[],
        imagePathBySource: Map<string, string>, imageNames: Set<string>, warnings: string[],
    ): Promise<string[]> {
        const result: string[] = [];
        const depth = archivePath.split('/').length - 1;
        const relativePrefix = '../'.repeat(depth);
        const primary = record.values.image;
        if (typeof primary === 'string' && primary) {
            const rendered = await this.resolveImage(primary, `${record.name} portrait`, relativePrefix, files, copiedImages, imagePathBySource, imageNames, warnings);
            result.push(...rendered);
        }
        if (Array.isArray(record.values.gallery)) {
            let index = 0;
            for (const raw of record.values.gallery) {
                const image = asRecord(raw);
                if (typeof image.path !== 'string' || !image.path) continue;
                index++;
                result.push(...await this.resolveImage(image.path, `${record.name} gallery image ${index}`, relativePrefix, files, copiedImages, imagePathBySource, imageNames, warnings));
                const caption = textValue(image.caption, '');
                if (caption) result.push(`  - Caption: ${caption}`);
            }
        }
        return result;
    }

    private async resolveImage(
        source: string, alt: string, relativePrefix: string, files: Record<string, Uint8Array>, copiedImages: string[],
        imagePathBySource: Map<string, string>, imageNames: Set<string>, warnings: string[],
    ): Promise<string[]> {
        if (/^(https?:|asset:|blob:)/i.test(source)) return [`![${alt}](<${source}>)`];
        let archiveImage = imagePathBySource.get(source);
        if (!archiveImage) {
            let bytes: Uint8Array;
            let filename: string;
            const dataUri = decodeDataUri(source);
            if (dataUri) {
                bytes = dataUri.bytes;
                filename = `image${extensionForMime(dataUri.mime)}`;
            } else {
                const normalized = normalizePath(source.replace(/^\//, ''));
                const file = this.app.vault.getAbstractFileByPath(normalized);
                if (!(file instanceof TFile)) {
                    warnings.push(`Image not included: ${source}`);
                    return [`- Image not included: ${source}`];
                }
                try {
                    bytes = new Uint8Array(await this.app.vault.readBinary(file));
                } catch {
                    warnings.push(`Image not included: ${normalized}`);
                    return [`- Image not included: ${normalized}`];
                }
                filename = file.name;
            }
            const extension = filename.match(/\.[^.]+$/)?.[0] || '.bin';
            const safeName = allocateName(filename.replace(/\.[^.]+$/, ''), extension, imageNames);
            archiveImage = `Images/${safeName}`;
            files[archiveImage] = bytes;
            imagePathBySource.set(source, archiveImage);
            copiedImages.push(archiveImage);
        }
        return [`![${alt}](<${relativePrefix}${archiveImage}>)`];
    }

    private buildSchema(categories: CodexCategoryDef[]): Record<string, unknown> {
        const templates = this.plugin.fieldTemplates.getAll();
        const worldSections = toSections(WORLD_CATEGORIES);
        if (!worldSections.some(section => section.title === 'Linking & Matching')) worldSections.push({ title: 'Linking & Matching', fields: LINKING_FIELDS });
        const locationSections = [{ title: 'Hierarchy', fields: [{ key: 'world', label: 'World' }, { key: 'parent', label: 'Parent Location' }] }, ...toSections(LOCATION_CATEGORIES)];
        if (!locationSections.some(section => section.title === 'Linking & Matching')) locationSections.push({ title: 'Linking & Matching', fields: LINKING_FIELDS });
        return {
            character: CHARACTER_SECTIONS,
            world: worldSections,
            location: locationSections,
            codex: categories.map(category => ({ id: category.id, label: category.label, folder: category.folder, sections: toSections(category.categories) })),
            universalFields: templates,
            customSections: {
                character: this.plugin.settings.characterCustomSections || [],
                location: this.plugin.settings.locationCustomSections || [],
                codex: this.plugin.settings.codexCategoryCustomSections || {},
            },
        };
    }

    private async availableExportPath(folder: string, filename: string): Promise<string> {
        const stem = filename.replace(/\.zip$/i, '');
        let target = normalizePath(`${folder}/${filename}`);
        let suffix = 2;
        while (await this.app.vault.adapter.exists(target)) target = normalizePath(`${folder}/${stem} (${suffix++}).zip`);
        return target;
    }
}