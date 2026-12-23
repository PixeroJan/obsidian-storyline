/* eslint-disable @typescript-eslint/no-floating-promises, @typescript-eslint/no-unnecessary-type-assertion -- Obsidian's API surface and several untyped third-party libraries force dynamic dispatch; floating promises are intentional in DOM/event handlers; matching enable at end of file */
import type SceneCardsPlugin from './main';
import { SLDocxSettings, SL_DEFAULT_DOCX_SETTINGS } from './services/DocxConverter';
import { SLPdfSettings, SL_DEFAULT_PDF_SETTINGS } from './services/PdfConverter';
import { AddFieldModal } from './components/AddFieldModal';
import type { UniversalFieldTemplate } from './services/FieldTemplateService';
import { BeatSheetTemplate, BuiltinSceneStatus, BUILTIN_STATUS_DEFAULT_COLORS, BUILTIN_STATUS_ORDER, ColorCodingMode, CustomStatusDef, SceneStatus, SceneTemplate, ViewType, getStatusConfig, getStatusOrder, registerBuiltinStatusColors, registerCustomStatuses } from './models/Scene';
import type { CharacterRelationCategory } from './models/Character';
import { App, Modal, Notice, PluginSettingTab, Setting, SettingGroup, TFolder, TextAreaComponent, AbstractInputSuggest, type DropdownComponent } from 'obsidian';
import * as obsidian from 'obsidian';
import { QUOTE_STYLE_OPTIONS, SUPPORTED_STORYLINE_LOCALES, normalizeStoryLineLocale, type QuoteStyle } from './utils/locale';
import { runAsyncCallback } from './utils/asyncCallback';
import { applyStaticStyleClasses } from './utils/staticStyles';

export interface CodexVisualGroup {
    id: string;
    name: string;
    entryPaths: string[];
}

// ═══════════════════════════════════════════════════════
//  COLOR PALETTES — Catppuccin + Mood-based
// ═══════════════════════════════════════════════════════

export type ColorScheme =
    // Catppuccin
    | 'latte' | 'frappe' | 'macchiato' | 'mocha'
    // Mood-based
    | 'spring' | 'morning' | 'summer' | 'dusk'
    | 'midnight' | 'autumn' | 'ocean' | 'forest'
    | 'sunset' | 'arctic' | 'vintage' | 'neon'
    // Manual
    | 'custom';

export type PlotlineColorView = 'plotgrid' | 'timeline' | 'inspector' | 'filters' | 'navigator';

export const COLOR_SCHEME_LABELS: Record<ColorScheme, string> = {
    // Catppuccin
    latte:     'Latte',
    frappe:    'Frappé',
    macchiato: 'Macchiato',
    mocha:     'Mocha',
    // Mood
    spring:    'Spring',
    morning:   'Morning',
    summer:    'Summer',
    dusk:      'Dusk',
    midnight:  'Midnight',
    autumn:    'Autumn',
    ocean:     'Ocean',
    forest:    'Forest',
    sunset:    'Sunset',
    arctic:    'Arctic',
    vintage:   'Vintage',
    neon:      'Neon',
    // Manual
    custom:    'Custom',
};

/** Short mood descriptions for the settings UI */
export const COLOR_SCHEME_HINTS: Record<ColorScheme, string> = {
    latte:     'Pastel on light',
    frappe:    'Soft on mid-dark',
    macchiato: 'Muted on dark',
    mocha:     'Pastel on darkest',
    spring:    'Fresh & floral',
    morning:   'Warm & golden',
    summer:    'Vivid & bold',
    dusk:      'Warm & moody',
    midnight:  'Deep & mysterious',
    autumn:    'Earthy & harvest',
    ocean:     'Aquatic blues',
    forest:    'Woodland greens',
    sunset:    'Fiery & dramatic',
    arctic:    'Icy & crisp',
    vintage:   'Muted & nostalgic',
    neon:      'Electric & vivid',
    custom:    'Manual per-tag',
};

/** 14 accent colors per palette, ordered for maximum visual distinction */
const COLOR_PALETTES: Record<Exclude<ColorScheme, 'custom'>, string[]> = {
    // ── Catppuccin ──────────────────────────────────
    latte: [
        '#8839ef', '#fe640b', '#1e66f5', '#40a02b', '#e64553',
        '#179299', '#df8e1d', '#7287fd', '#ea76cb', '#04a5e5',
        '#d20f39', '#209fb5', '#dd7878', '#dc8a78',
    ],
    frappe: [
        '#ca9ee6', '#ef9f76', '#8caaee', '#a6d189', '#e78284',
        '#81c8be', '#e5c890', '#babbf1', '#f4b8e4', '#99d1db',
        '#ea999c', '#85c1dc', '#eebebe', '#f2d5cf',
    ],
    macchiato: [
        '#c6a0f6', '#f5a97f', '#8aadf4', '#a6da95', '#ed8796',
        '#8bd5ca', '#eed49f', '#b7bdf8', '#f5bde6', '#91d7e3',
        '#ee99a0', '#7dc4e4', '#f0c6c6', '#f4dbd6',
    ],
    mocha: [
        '#cba6f7', '#fab387', '#89b4fa', '#a6e3a1', '#f38ba8',
        '#94e2d5', '#f9e2af', '#b4befe', '#f5c2e7', '#89dceb',
        '#eba0ac', '#74c7ec', '#f2cdcd', '#f5e0dc',
    ],

    // ── Mood-based ──────────────────────────────────

    spring: [
        '#e87898', // rose
        '#d458a0', // fuchsia
        '#b07cc8', // wisteria
        '#7888d8', // iris
        '#58a8e0', // cornflower
        '#48c4a8', // mint
        '#68c468', // clover
        '#98c448', // lime
        '#d4c040', // primrose
        '#e8a848', // marigold
        '#e87858', // coral
        '#c868a8', // peony
        '#58b8c8', // brook
        '#a8a858', // moss
    ],
    morning: [
        '#d89838', // sunrise
        '#c88040', // amber
        '#e0a870', // peach
        '#c88080', // blush
        '#a86898', // plum
        '#8880b8', // lavender
        '#6898c8', // sky
        '#58a890', // dewdrop
        '#80a860', // sage
        '#c8b850', // wheat
        '#d87840', // clay
        '#a85840', // brick
        '#589898', // mist
        '#9870a8', // violet
    ],
    summer: [
        '#e03058', // cherry
        '#e86020', // flame
        '#e8b008', // sun
        '#40b828', // lime
        '#08a868', // jade
        '#08b8c0', // cyan
        '#1880e0', // azure
        '#4058e0', // indigo
        '#8830d0', // violet
        '#d028a0', // pink
        '#c89818', // gold
        '#e84870', // raspberry
        '#189898', // teal
        '#984818', // rust
    ],
    dusk: [
        '#c07838', // glow
        '#986040', // umber
        '#886088', // mauve
        '#6868a0', // slate
        '#507888', // steel
        '#588870', // sage
        '#888850', // olive
        '#b89838', // ochre
        '#b06858', // terra
        '#785888', // plum
        '#907848', // bronze
        '#688868', // fern
        '#984858', // wine
        '#b89070', // sand
    ],
    midnight: [
        '#4858a8', // navy
        '#6040a0', // indigo
        '#384878', // deep
        '#286868', // teal
        '#703878', // plum
        '#587098', // steel
        '#784050', // wine
        '#607088', // storm
        '#305898', // sapphire
        '#287878', // cyan
        '#885888', // twilight
        '#506878', // slate
        '#388860', // aurora
        '#985878', // rose
    ],
    autumn: [
        '#c87020', // pumpkin
        '#a83020', // crimson
        '#788828', // olive
        '#c89820', // golden
        '#702820', // auburn
        '#984018', // rust
        '#689040', // sage
        '#b08020', // bronze
        '#901828', // cranberry
        '#a86830', // copper
        '#507028', // moss
        '#984838', // clay
        '#806028', // umber
        '#782030', // merlot
    ],
    ocean: [
        '#183870', // deep navy
        '#e07060', // coral
        '#188880', // teal
        '#70c8a8', // seafoam
        '#2870b8', // cobalt
        '#c8b070', // sand
        '#38b8a8', // aquamarine
        '#5070a0', // steel
        '#18a8c0', // turquoise
        '#c0a898', // driftwood
        '#085858', // abyss
        '#3090a0', // lagoon
        '#4888c8', // wave
        '#d08088', // shell
    ],
    forest: [
        '#2e6b3e', // pine
        '#5b7b3b', // moss
        '#4b9b4b', // fern
        '#7b6b4b', // bark
        '#9b8b7b', // mushroom
        '#7b9b5b', // sage
        '#2b8b5b', // emerald
        '#6b7b3b', // olive
        '#8b5b3b', // cedar
        '#8ba87b', // lichen
        '#b8883b', // amber
        '#4b5b3b', // understory
        '#8b3b5b', // berry
        '#b8a04b', // golden leaf
    ],
    sunset: [
        '#e86018', // blaze
        '#c82030', // crimson
        '#e838a0', // hot pink
        '#d8a010', // gold
        '#7830a8', // royal
        '#d018a0', // magenta
        '#e84828', // vermilion
        '#c89018', // amber
        '#8048c0', // violet
        '#d82838', // scarlet
        '#f08018', // tangerine
        '#c85878', // rose
        '#882878', // plum
        '#e86838', // flame
    ],
    arctic: [
        '#8ab8d8', // ice
        '#b0c8d8', // frost
        '#60c8a0', // aurora
        '#90b0d8', // polar
        '#a0a8b8', // cool gray
        '#58a8b8', // arctic teal
        '#b0a8c8', // snow lavender
        '#78c0d0', // glacier
        '#8898a8', // steel
        '#b0c0c8', // moonstone
        '#78c8d8', // pale cyan
        '#88d0b8', // mint
        '#a8b0b8', // silver
        '#68d0b0', // jade
    ],
    vintage: [
        '#c08888', // dusty rose
        '#88a880', // sage
        '#c0a050', // mustard
        '#883848', // burgundy
        '#508888', // teal
        '#a080a0', // mauve
        '#b8a060', // straw
        '#687840', // olive
        '#6878a0', // slate
        '#a86038', // rust
        '#885878', // plum
        '#487858', // forest
        '#a87850', // clay
        '#6888a8', // denim
    ],
    neon: [
        '#ff2890', // hot pink
        '#0098ff', // electric blue
        '#88ff28', // lime
        '#a828ff', // purple
        '#00e8e8', // cyan
        '#ffe800', // yellow
        '#ff28d8', // magenta
        '#28ff88', // neon green
        '#ff7800', // orange
        '#7828ff', // violet
        '#00d8d8', // turquoise
        '#ff2828', // red
        '#b8ff28', // chartreuse
        '#28ffd8', // aqua
    ],
};

/**
 * Get the palette array for a given scheme.
 * Returns undefined for 'custom'.
 */
export function getSchemeColors(scheme: ColorScheme): string[] | undefined {
    return scheme === 'custom' ? undefined : COLOR_PALETTES[scheme];
}

// ── Sticky Note Color System ────────────────────────────────

/** 14 named base colors for sticky notes */
export const STICKY_NOTE_COLOR_NAMES = [
    'Yellow', 'Gold', 'Orange', 'Coral', 'Pink', 'Rose', 'Lavender',
    'Violet', 'Blue', 'Sky', 'Teal', 'Mint', 'Green', 'Sage',
] as const;

export type StickyNoteThemeId = 'classic' | 'pastel' | 'warm' | 'cool' | 'earth' | 'vivid';

export const STICKY_NOTE_THEME_LABELS: Record<StickyNoteThemeId, string> = {
    classic: 'Classic',
    pastel:  'Pastel',
    warm:    'Warm',
    cool:    'Cool',
    earth:   'Earth',
    vivid:   'Vivid',
};

export const STICKY_NOTE_THEME_HINTS: Record<StickyNoteThemeId, string> = {
    classic: 'Traditional sticky note tones',
    pastel:  'Very light & airy',
    warm:    'Sunny, warm-shifted tones',
    cool:    'Crisp, cool-shifted tones',
    earth:   'Muted, natural colours',
    vivid:   'Brighter, punchy pastels',
};

/** 14 harmonized colours per theme (order matches STICKY_NOTE_COLOR_NAMES) */
export const STICKY_NOTE_THEMES: Record<StickyNoteThemeId, string[]> = {
    classic: [
        '#F5EDAA', // Yellow
        '#F0DDA0', // Gold
        '#F5D3A6', // Orange
        '#F5C4B8', // Coral
        '#F5C4D4', // Pink
        '#F0BBDA', // Rose
        '#DDBEF0', // Lavender
        '#C8BCF0', // Violet
        '#B8CBF5', // Blue
        '#B0DAF5', // Sky
        '#B0E0DA', // Teal
        '#B8E8C8', // Mint
        '#C8E8B8', // Green
        '#D8E0B0', // Sage
    ],
    pastel: [
        '#FDF6C8', // Yellow
        '#FAE8B8', // Gold
        '#FADED0', // Orange
        '#FAD6D6', // Coral
        '#FAD2E4', // Pink
        '#F5CCE6', // Rose
        '#E8D4F8', // Lavender
        '#DCD2F8', // Violet
        '#CEDAF8', // Blue
        '#C8E6FA', // Sky
        '#C4EAE4', // Teal
        '#CCF0DA', // Mint
        '#D6F0CC', // Green
        '#E4EABC', // Sage
    ],
    warm: [
        '#F5E8A0', // Yellow
        '#F0D498', // Gold
        '#F0C4A0', // Orange
        '#F0B4AA', // Coral
        '#F0B0C4', // Pink
        '#E8AAC8', // Rose
        '#D8B0D8', // Lavender
        '#C8ACD8', // Violet
        '#B8C0D8', // Blue
        '#B0CFD8', // Sky
        '#B0D4CA', // Teal
        '#B8DABB', // Mint
        '#C6D8AA', // Green
        '#D4D4A0', // Sage
    ],
    cool: [
        '#ECE8B0', // Yellow
        '#E0DAB0', // Gold
        '#E0D0C0', // Orange
        '#E0C8CC', // Coral
        '#E0C2DA', // Pink
        '#D6BEE0', // Rose
        '#C8C2F0', // Lavender
        '#B8BCF0', // Violet
        '#A8C4F5', // Blue
        '#A0D4F5', // Sky
        '#A0DCD8', // Teal
        '#A8E4CA', // Mint
        '#B8E4B8', // Green
        '#CCD8AA', // Sage
    ],
    earth: [
        '#E0D8A0', // Yellow
        '#D6C898', // Gold
        '#D6BA9C', // Orange
        '#D4ACA8', // Coral
        '#D0A8B8', // Pink
        '#C8A0BA', // Rose
        '#BAA4C8', // Lavender
        '#AEA0C8', // Violet
        '#A0ACC8', // Blue
        '#9CBAC8', // Sky
        '#9CC0BC', // Teal
        '#A0C8AF', // Mint
        '#ACC8A0', // Green
        '#BCC098', // Sage
    ],
    vivid: [
        '#F8EC88', // Yellow
        '#F4D680', // Gold
        '#F8C490', // Orange
        '#F8B0A0', // Coral
        '#F8A8C0', // Pink
        '#F0A0CA', // Rose
        '#D8A8F0', // Lavender
        '#C4A2F4', // Violet
        '#A0BAF8', // Blue
        '#90D0F8', // Sky
        '#90DCD4', // Teal
        '#98E8BC', // Mint
        '#B0E8A0', // Green
        '#CCE090', // Sage
    ],
};

// ── HSL helpers ─────────────────────────────────────────────

function hexToHSL(hex: string): [number, number, number] {
    const h = hex.replace('#', '');
    const r = Number.parseInt(h.slice(0, 2), 16) / 255;
    const g = Number.parseInt(h.slice(2, 4), 16) / 255;
    const b = Number.parseInt(h.slice(4, 6), 16) / 255;
    const max = Math.max(r, g, b), min = Math.min(r, g, b);
    const l = (max + min) / 2;
    if (max === min) return [0, 0, l * 100];
    const d = max - min;
    const s = l > 0.5 ? d / (2 - max - min) : d / (max + min);
    let hue = 0;
    if (max === r) hue = ((g - b) / d + (g < b ? 6 : 0)) / 6;
    else if (max === g) hue = ((b - r) / d + 2) / 6;
    else hue = ((r - g) / d + 4) / 6;
    return [hue * 360, s * 100, l * 100];
}

function hslToHex(h: number, s: number, l: number): string {
    h = ((h % 360) + 360) % 360;
    s = Math.max(0, Math.min(100, s)) / 100;
    l = Math.max(0, Math.min(100, l)) / 100;
    const a = s * Math.min(l, 1 - l);
    const f = (n: number) => {
        const k = (n + h / 30) % 12;
        const c = l - a * Math.max(Math.min(k - 3, 9 - k, 1), -1);
        return Math.round(c * 255).toString(16).padStart(2, '0');
    };
    return `#${f(0)}${f(8)}${f(4)}`.toUpperCase();
}

/**
 * Apply hue-shift, saturation and lightness adjustments to a hex colour.
 * Adjustments are additive on the 0-100 / 0-360 scales.
 */
export function adjustHSL(hex: string, hueShift: number, satShift: number, lightShift: number): string {
    const [h, s, l] = hexToHSL(hex);
    return hslToHex(h + hueShift, s + satShift, l + lightShift);
}

/**
 * Return '#fff' or '#000' depending on which has better contrast against the
 * given background colour (WCAG relative-luminance formula).
 */
export function contrastTextColor(bgHex: string): string {
    const h = bgHex.replace('#', '');
    const r = Number.parseInt(h.slice(0, 2), 16) / 255;
    const g = Number.parseInt(h.slice(2, 4), 16) / 255;
    const b = Number.parseInt(h.slice(4, 6), 16) / 255;
    const toLinear = (c: number) => c <= 0.03928 ? c / 12.92 : ((c + 0.055) / 1.055) ** 2.4;
    const luminance = 0.2126 * toLinear(r) + 0.7152 * toLinear(g) + 0.0722 * toLinear(b);
    return luminance > 0.4 ? '#000' : '#fff';
}

/**
 * Resolve the final 14 sticky-note colours, applying:
 *  1. Theme base → 2. Per-index override → 3. Global HSL adjustments
 */
export function resolveStickyNoteColors(settings: {
    stickyNoteTheme: StickyNoteThemeId;
    stickyNoteOverrides: Record<number, string>;
    stickyNoteHue: number;
    stickyNoteSaturation: number;
    stickyNoteLightness: number;
    /**
     * Issue #205 — custom font colour for sticky-note text on LIGHT
     * backgrounds. Empty string means "auto" (derived by darkening the
     * note background). Paired with `stickyNoteFontColorDark` so users
     * can keep text readable across both bright and dark note colours.
     */
    stickyNoteFontColorLight?: string;
    /**
     * Issue #205 — custom font colour for sticky-note text on DARK
     * backgrounds. Empty string means "auto" (derived by lightening the
     * note background).
     */
    stickyNoteFontColorDark?: string;
}): Array<{ label: string; color: string }> {
    const base = STICKY_NOTE_THEMES[settings.stickyNoteTheme] ?? STICKY_NOTE_THEMES.classic;
    return base.map((c, i) => {
        const overridden = settings.stickyNoteOverrides[i] ?? c;
        const final = (settings.stickyNoteHue === 0 && settings.stickyNoteSaturation === 0 && settings.stickyNoteLightness === 0)
            ? overridden
            : adjustHSL(overridden, settings.stickyNoteHue, settings.stickyNoteSaturation, settings.stickyNoteLightness);
        return { label: STICKY_NOTE_COLOR_NAMES[i], color: final };
    });
}

/**
 * Issue #205 — resolve the custom sticky-note font colour for a given
 * note background. Returns a `#rrggbb` hex string when the user has set a
 * custom font colour for the relevant brightness bucket, or `undefined`
 * when the colour should be auto-derived from the note background (the
 * historical behaviour).
 *
 * Two buckets are supported so a single global setting stays readable
 * across both bright pastels and dark note colours: the plugin picks the
 * light- or dark-background variant based on the WCAG relative luminance
 * of each note's background.
 */
export function resolveStickyNoteFontColor(
    settings: { stickyNoteFontColorLight?: string; stickyNoteFontColorDark?: string },
    noteBgHex: string,
): string | undefined {
    const isLight = isLightBackground(noteBgHex);
    const raw = isLight
        ? settings.stickyNoteFontColorLight?.trim()
        : settings.stickyNoteFontColorDark?.trim();
    if (raw && /^#[0-9a-fA-F]{6}$/.test(raw)) return raw.toUpperCase();
    return undefined;
}

/**
 * Issue #205 — returns true when the given background hex is "light"
 * (relative luminance above 0.4), meaning dark text reads better on it.
 * Mirrors the threshold used by `contrastTextColor`.
 */
export function isLightBackground(bgHex: string): boolean {
    const h = bgHex.replace('#', '');
    const r = Number.parseInt(h.slice(0, 2), 16) / 255;
    const g = Number.parseInt(h.slice(2, 4), 16) / 255;
    const b = Number.parseInt(h.slice(4, 6), 16) / 255;
    const toLinear = (c: number) => c <= 0.03928 ? c / 12.92 : ((c + 0.055) / 1.055) ** 2.4;
    const luminance = 0.2126 * toLinear(r) + 0.7152 * toLinear(g) + 0.0722 * toLinear(b);
    return luminance > 0.4;
}

/**
 * Resolve the effective color for a tag.
 * Priority: custom tagColors override > scheme auto-assignment > fallback.
 * HSL adjustments are applied to scheme-assigned colours (not custom overrides).
 */
export function resolveTagColor(
    tag: string,
    tagIndex: number,
    scheme: ColorScheme,
    tagColors: Record<string, string>,
    hslAdj?: { hue: number; sat: number; light: number },
): string {
    // Custom override always wins (no HSL applied — user chose exact colour)
    if (tagColors[tag]) return tagColors[tag];
    // Scheme auto-assign
    const palette = getSchemeColors(scheme);
    if (palette) {
        const base = palette[tagIndex % palette.length];
        if (hslAdj && (hslAdj.hue !== 0 || hslAdj.sat !== 0 || hslAdj.light !== 0)) {
            return adjustHSL(base, hslAdj.hue, hslAdj.sat, hslAdj.light);
        }
        return base;
    }
    // Fallback grey
    return '#888888';
}

/** Build the HSL adjustment object from plugin settings (for pass to resolveTagColor) */
export function getPlotlineHSL(settings: { plotlineHue: number; plotlineSaturation: number; plotlineLightness: number }): { hue: number; sat: number; light: number } {
    return { hue: settings.plotlineHue, sat: settings.plotlineSaturation, light: settings.plotlineLightness };
}

/**
 * Plugin settings interface
 */
export interface SceneCardsSettings {
    // Project setup
    storyLineRoot: string;
    activeProjectFile: string;

    // Scene defaults
    defaultStatus: SceneStatus;
    autoGenerateSequence: boolean;
    defaultTargetWordCount: number;
    /** User-defined custom statuses appended after the built-in six */
    customStatuses: CustomStatusDef[];
    /** Partial six-digit hex overrides for the built-in status palette */
    statusColors: Partial<Record<BuiltinSceneStatus, string>>;

    // Display
    defaultView: ViewType;
    defaultBoardMode: 'corkboard' | 'kanban';
    /** Remembered board sub-mode from last session */
    lastBoardMode: 'corkboard' | 'kanban';
    /** Remembered kanban groupBy from last session */
    lastBoardGroupBy: string;
    /** Remembered Storyline (Plotlines) view mode from last session */
    lastStorylineViewMode: 'list' | 'subway';
    /** Remembered Storyline view sort mode from last session */
    lastStorylineSortMode: 'alpha' | 'scenes-desc' | 'scenes-asc' | 'reading-order';
    /** Remembered Storyline view Arc Point filter from last session */
    lastStorylineArcFilter: 'all' | 'scenes' | 'arcPoints';
    /** Remembered Storyline subway tag-pill visibility from last session */
    lastStorylineShowTagPills: boolean;
    /** Remembered Timeline order from last session */
    timelineOrder: 'reading' | 'chronological';
    timelineArcFilter: 'all' | 'scenes' | 'arcPoints';
    /** Remembered Timeline swimlane mode from last session */
    timelineSwimlaneMode: boolean;
    /** Remembered Timeline swimlane group-by from last session */
    timelineSwimlaneGroupBy: string;
    /** Remembered Research view active tag filter */
    researchActiveTag: string | null;
    /** Remembered Research view active type filter */
    researchActiveType: string | null;
    /** Remembered Character overview sort mode */
    characterSortBy: 'name' | 'modified' | 'created' | 'role' | 'manual';
    /** Hide field-completion indicators on character overview cards. */
    hideCharacterCompletionBar: boolean;
    autoOpenNavigator: boolean;
    /** Open selected scene details in the right sidebar instead of the current view's inspector. */
    showSceneDetailsInSidebar: boolean;
    showNotesInKanban: boolean;
    virtualizeKanbanColumns: boolean;
    showScenesInCorkboard: boolean;
    plotgridAutoNote: boolean;
    /** Show linked scene previews in Plotgrid cells */
    plotgridShowLinkedSceneCards: boolean;
    colorCoding: ColorCodingMode;
    showWordCounts: boolean;
    /** Exclude Arc Point scenes from aggregate word counts and stats */
    excludeArcAnchorFromWordcount: boolean;
    /** Exclude Arc Point scenes from Statistics plot warnings */
    excludeArcPointsFromWarnings: boolean;
    showSceneNumberOnCards: boolean;
    compactCardView: boolean;
    /** What text to show beneath a scene card title: nothing, the synopsis field, or the first lines of the draft body. */
    cardPreviewSource: 'none' | 'synopsis' | 'body' | 'conflict';
    characterCardPortraitSize: number;
    characterDetailPortraitSize: number;
    locationTreeThumbSize: number;
    locationDetailPortraitWidth: number;
    locationDetailPortraitHeight: number;

    // Writing goals
    dailyWordGoal: number;
    weeklyWordGoal: number;
    monthlyWordGoal: number;
    projectWordGoal: number;
    dailyCharacterGoal?: number;
    weeklyCharacterGoal?: number;
    monthlyCharacterGoal?: number;
    projectCharacterGoal?: number;

    // Custom location types (user-defined)
    customLocationTypes?: string[];

    // Advanced
    enablePlotHoleDetection: boolean;
    showWarnings: boolean;

    // Scene templates
    sceneTemplates: SceneTemplate[];
    /** User-created beat sheet templates reusable across projects */
    customBeatSheets: BeatSheetTemplate[];

    // Tag / plotline color scheme
    colorScheme: ColorScheme;

    // Tag / plotline color assignments (custom overrides)
    tagColors: Record<string, string>;
    /** Views that inherit plotline colors; absent entries preserve existing view appearance. */
    plotlineColorViews: Partial<Record<PlotlineColorView, boolean>>;

    // Plotline descriptions/notes keyed by plotline tag (issue #238 feedback)
    plotlineDescriptions: Record<string, string>;

    // Plotline colour HSL adjustments (applied to scheme colours)
    plotlineHue: number;
    plotlineSaturation: number;
    plotlineLightness: number;

    // Manual tag-type overrides (tag name lowercased → 'prop' | 'location' | 'character' | 'other')
    tagTypeOverrides: Record<string, string>;

    // Manual character alias mappings (lowercased alias → canonical character name)
    // e.g. { "sven": "Sven Andersson" } — user-defined via "Link to…" in Characters view
    characterAliases: Record<string, string>;

    /** Reusable custom relationship types created in the character editor. */
    characterCustomRelationTypes: Array<{
        type: string;
        label: string;
        category: CharacterRelationCategory;
    }>;

    // Which character field to show as the tagline on cards ('auto' = personality → occupation → age)
    characterTaglineField: string;

    // Character names to hide from the "no profile yet" list (lowercased)
    ignoredCharacters: string[];

    // Hide frontmatter (properties) in direct StoryLine note editors
    hideFrontmatter: boolean;

    // Hide frontmatter (properties) in Manuscript view's embedded scene editors
    hideFrontmatterInManuscript: boolean;

    // Open entity files from the file explorer in their StoryLine view
    openEntitiesInStoryLineView: boolean;

    // Persist editor preferences in Obsidian's plugin data
    automaticQuoteReplacement: boolean;
    manuscriptPlainText: boolean;

    /**
     * Hide the Obsidian tab header ("StoryLine - Projectname") above the
     * StoryLine toolbar to save ~30–45px of vertical space at the top of
     * every StoryLine view. Default `true` because the project name is
     * already shown elsewhere (in the tab title and project selector) and
     * the duplication wastes vertical real estate on smaller screens.
     * Users who liked the old layout can toggle it back on under
     * Settings → Display Options.
     */
    hideToolbarTitle?: boolean;

    /**
     * Show only the icon (not the text label) on each view-switcher tab
     * when the toolbar is too narrow to fit both. Default `true` because
     * the auto-hide is silent and additive — wide toolbars still show
     * label + icon as before.
     */
    autoHideViewLabels?: boolean;

    /** Default state for collapsible editor and Stats sections. */
    sectionDefaultState: SectionDefaultState;
    /** Remembered collapsed state keyed by view and section identifier. */
    sectionCollapsedStates: Record<string, boolean>;

    // DOCX export settings (adapted from ToWord plugin)
    docxSettings: SLDocxSettings;

    // PDF export settings (using pdf-lib)
    pdfSettings: SLPdfSettings;

    // Sticky note colour theme
    stickyNoteTheme: StickyNoteThemeId;
    // Per-index colour overrides (index 0–13 → hex)
    stickyNoteOverrides: Record<number, string>;
    // Global HSL adjustments applied on top of theme + overrides
    stickyNoteHue: number;
    stickyNoteSaturation: number;
    stickyNoteLightness: number;
    /**
     * Issue #205 — custom font colour for sticky-note text on LIGHT
     * backgrounds. Empty string means "auto" (derived by darkening the
     * note background). Paired with `stickyNoteFontColorDark` so a single
     * global setting stays readable across both bright and dark notes.
     */
    stickyNoteFontColorLight?: string;
    /**
     * Issue #205 — custom font colour for sticky-note text on DARK
     * backgrounds. Empty string means "auto" (derived by lightening the
     * note background).
     */
    stickyNoteFontColorDark?: string;

    // Per-project colour override flag
    // When true, colorScheme, plotline HSL, stickyNote theme/HSL/overrides
    // are saved into/loaded from the project’s System/plotlines.json
    useProjectColors: boolean;

    // ── Codex settings ─────────────────────────────────
    /** IDs of enabled codex categories (e.g. ['items', 'creatures']) */
    codexEnabledCategories: string[];
    /** User-created custom codex category definitions */
    codexCustomCategories: Array<{ id: string; label: string; icon: string; showInSidebar?: boolean }>;
    /** Per-project, display-only groups for entries in each Codex category. */
    codexVisualGroups: Record<string, CodexVisualGroup[]>;

    // Per-category default custom field templates (#115). When a new entry is created
    // in this category, the listed field names are pre-populated with empty values.
    // Keyed by category id (e.g. 'items', 'creatures', or a custom id).
    codexCategoryFieldTemplates?: Record<string, string[]>;
    // Per-category user-defined custom sections (#114). Each section has a title,
    // an ordered list of fields, and an optional `position` slot describing where
    // the section is inserted among the built-in sections.
    //
    // Field entries can be either:
    //   * a bare string (legacy v1.10.15 — equivalent to `{ name, type: 'text' }`), or
    //   * a rich `{ name, type, placeholder?, options? }` definition added in
    //     v1.10.17 so users get the same input types they're used to from
    //     universal field templates (text, textarea, dropdown, multi-select,
    //     checkbox).
    //
    // Field values still live in `<entity>.custom` keyed by the composite
    // `${sectionTitle} :: ${fieldName}` so existing data round-trips cleanly.
    codexCategoryCustomSections?: Record<string, Array<{
        title: string;
        fields: Array<string | { name: string; type?: string; placeholder?: string; options?: string[] }>;
        position?: number;
    }>>;
    /** User-defined custom sections shared across all characters (#120 / v1.10.17). */
    characterCustomSections?: Array<{
        title: string;
        fields: Array<string | { name: string; type?: string; placeholder?: string; options?: string[] }>;
        position?: number;
    }>;
    /** User-defined custom sections shared across all locations / worlds (#120 / v1.10.17). */
    locationCustomSections?: Array<{
        title: string;
        fields: Array<string | { name: string; type?: string; placeholder?: string; options?: string[] }>;
        position?: number;
    }>;
    /** Which codex category IDs should appear in the Scene Inspector sidebar */
    codexSidebarCategories: string[];
    /** Series name — groups projects that share a common universe / codex */
    series: string;
    /** Optional vault-relative path to a shared codex folder for series */
    sharedCodex: string;
    /** Extra vault-relative folder paths to scan for StoryLine entities */
    extraFolders: string[];

    /** Hidden built-in field keys per view/category (e.g. { character: ['fears','belief'], items: ['previousOwners'] }) */
    hiddenFields: Record<string, string[]>;

    /** Hidden section/category titles per view (e.g. { character: ['Physical Characteristics'], items: ['History'] }) */
    hiddenCategories: Record<string, string[]>;

    /** Show the built-in formatting toolbar in scene editors when Editing Toolbar plugin is not installed */
    showFormattingToolbar: boolean;

    /** Focus mode: how much to darken the whole UI (0–100, percentage) */
    focusDarkenAmount: number;
    /** Focus mode: blur radius in px for everything outside the text area (0–20) */
    focusBlurAmount: number;
    /** Dim prose outside the current paragraph while focus mode is active */
    focusDimText: boolean;
    /** Opacity percentage for prose outside the current paragraph */
    focusTextOpacity: number;
    /** Statistics renderer */
    statsViewMode: 'redesigned' | 'original';

    /** Timeline drag-scroll: pixels per animation frame when auto-scrolling (1–30) */
    timelineDragScrollSpeed: number;
    /** Timeline drag-scroll: pixel zone from viewport edge that triggers scrolling (20–200) */
    timelineDragScrollZone: number;

    /** Play a sound when the writing sprint timer ends */
    sprintEndSound: boolean;

    /**
     * Issue #73 — when true, scene/character/location references in YAML are
     * written as Obsidian wikilinks (`[[Name]]`). Existing plain-text values
     * remain readable; readers strip wikilink syntax in either case.
     */
    writeFieldsAsWikilinks?: boolean;

    /**
     * Issue #238 feedback — when true, character/location suggestions in the
     * scene Inspector are sorted by how often they appear across scenes (most
     * used first), then alphabetically. Default false (alphabetical).
     */
    sortByFrequency?: boolean;

    /**
     * Issue #71 — when true, custom field values defined via Universal Field
     * Templates are mirrored to top-level YAML keys (in addition to the
     * `universalFields:` block) so they are visible to Obsidian Properties,
     * Bases, and Dataview. Each template controls its own `topLevelKey`.
     */
    universalFieldsMirrorTopLevel?: boolean;

    /**
     * Issue #66 — when true (and the active project belongs to a series),
     * cross-book "Series Arc View" scope is enabled in supported views.
     * Phase 1 is read-only and currently scaffolded only — see
     * `services/SceneProvider.ts` for the in-progress implementation.
     */
    seriesArcView?: boolean;

    /**
     * Issue #66 — when true, warn the user if a scene move would cross a
     * book boundary in Series Arc View. Defaults to true. Used by the
     * Phase 1 follow-up that wires writes through SceneProvider.
     */
    warnOnCrossBookMove?: boolean;

    /** Count unit for scene lengths and Stats goals/history: words or chars. */
    countUnit?: 'words' | 'chars';
    /** Scribe-compatible CSS length for explicit per-paragraph Tab indentation. */
    tabIndent?: string;
    /** Whether Tab and Shift+Tab use StoryLine's custom indentation behavior. */
    manualTabIndentEnabled?: boolean;
    /** When true, use tabIndent for each inline spacer. */
    inlineWidthMatchesTabIndent?: boolean;
    /** Legacy StoryLine key; migrated to tabIndent when settings are loaded. */
    manualFirstLineIndentWidth?: string;
    inlineIndentWidth?: string;

    /**
     * Default BCP-47 language tag applied to newly created projects (e.g. `'en'`,
     * `'sv'`, `'zh'`, `'ja'`, `'th'`). Drives word tokenisation, reading time,
     * stop-word filtering, dialogue % and PDF wrapping. Use `'auto'` to
     * auto-detect from manuscript text. Existing projects keep whatever
     * `language:` value is in their frontmatter.
     */
    defaultProjectLanguage?: string;
    /** Quote pair used when typing an ASCII double quote in Obsidian's editor. */
    quoteStyle: QuoteStyle;

    /**
     * Issue #77 — raw YAML snippet merged into the frontmatter of every
     * newly-created scene. Lets users default fields like
     * `cssclasses: [fountain]` for use with companion plugins. StoryLine's
     * own keys (type, title, act, chapter, sequence, status…) always win
     * on conflict.
     */
    defaultSceneFrontmatter?: string;

    /**
     * Issue #238 feedback — name of the character to auto-assign as PoV on
     * every newly-created scene. Empty string means no default (manual pick).
     * Stored as the character's display name (matches the `pov` field format).
     */
    defaultPovCharacter?: string;

    /**
     * Type of separator to insert between scenes in manuscript exports.
     * Can be a blank line, three asterisks (* * *), or a custom text string.
     */
    exportSceneSeparatorType?: 'blank' | 'asterisks' | 'custom';

    /**
     * Custom text/separator string to insert between scenes in manuscript exports
     * when `exportSceneSeparatorType` is set to 'custom'.
     */
    exportSceneSeparatorCustom?: string;
}

export type SectionDefaultState = 'expanded' | 'collapsed' | 'remember';

/** Move legacy section-state keys to their canonical Scribe-compatible names. */
export function migrateSectionStateKeys(
    settings: Pick<SceneCardsSettings, 'sectionCollapsedStates'>,
): boolean {
    const states = settings.sectionCollapsedStates;
    if (!states) return false;

    let changed = false;
    const migrations: Record<string, string> = {
        'stats::Writing Trail': 'stats:Writing Trail',
        'stats::Warnings & Plot Holes': 'stats:Warnings',
    };
    for (const [legacyKey, canonicalKey] of Object.entries(migrations)) {
        if (!(legacyKey in states)) continue;
        if (!(canonicalKey in states)) states[canonicalKey] = states[legacyKey];
        delete states[legacyKey];
        changed = true;
    }
    return changed;
}

/** Resolve a section's initial state without changing legacy view behavior. */
export function isSectionCollapsed(
    settings: Pick<SceneCardsSettings, 'sectionDefaultState' | 'sectionCollapsedStates'>,
    key: string,
    legacyFallback = false,
): boolean {
    if (settings.sectionDefaultState === 'remember' && key in (settings.sectionCollapsedStates || {})) {
        return settings.sectionCollapsedStates[key];
    }
    if (settings.sectionDefaultState === 'collapsed') return true;
    if (settings.sectionDefaultState === 'expanded') return false;
    return legacyFallback;
}

/** Store an explicit section state when the user chose Remember last state. */
export function rememberSectionState(
    settings: Pick<SceneCardsSettings, 'sectionDefaultState' | 'sectionCollapsedStates'>,
    key: string,
    collapsed: boolean,
): void {
    if (settings.sectionDefaultState !== 'remember') return;
    if (!settings.sectionCollapsedStates) settings.sectionCollapsedStates = {};
    settings.sectionCollapsedStates[key] = collapsed;
}

/**
 * Default settings
 */
export const DEFAULT_SETTINGS: SceneCardsSettings = {
    storyLineRoot: 'StoryLine',
    activeProjectFile: '',

    defaultStatus: 'idea',
    autoGenerateSequence: true,
    defaultTargetWordCount: 800,
    customStatuses: [],
    statusColors: {},

    defaultView: 'board',
    defaultBoardMode: 'corkboard',
    lastBoardMode: 'corkboard',
    lastBoardGroupBy: 'act',
    lastStorylineViewMode: 'subway',
    lastStorylineSortMode: 'reading-order',
    lastStorylineArcFilter: 'all',
    lastStorylineShowTagPills: true,
    timelineOrder: 'reading',
    timelineArcFilter: 'all',
    timelineSwimlaneMode: false,
    timelineSwimlaneGroupBy: 'pov',
    researchActiveTag: null,
    researchActiveType: null,
    characterSortBy: 'name',
    hideCharacterCompletionBar: true,
    autoOpenNavigator: true,
    showSceneDetailsInSidebar: true,
    showNotesInKanban: false,
    virtualizeKanbanColumns: true,
    showScenesInCorkboard: true,
    plotgridAutoNote: true,
    plotgridShowLinkedSceneCards: true,
    colorCoding: 'status',
    showWordCounts: true,
    excludeArcAnchorFromWordcount: true,
    excludeArcPointsFromWarnings: true,
    showSceneNumberOnCards: true,
    compactCardView: false,
    cardPreviewSource: 'none',
    characterCardPortraitSize: 64,
    characterDetailPortraitSize: 96,
    locationTreeThumbSize: 20,
    locationDetailPortraitWidth: 120,
    locationDetailPortraitHeight: 80,

    dailyWordGoal: 1000,
    weeklyWordGoal: 7000,
    monthlyWordGoal: 30000,
    projectWordGoal: 80000,
    customLocationTypes: [],

    enablePlotHoleDetection: true,
    showWarnings: true,

    sceneTemplates: [],
    customBeatSheets: [],

    colorScheme: 'mocha' as ColorScheme,

    tagColors: {},
    plotlineColorViews: { navigator: true },

    plotlineDescriptions: {},

    plotlineHue: 0,
    plotlineSaturation: 0,
    plotlineLightness: 0,

    tagTypeOverrides: {},

    characterAliases: {},

    characterCustomRelationTypes: [],

    characterTaglineField: 'auto',

    ignoredCharacters: [],

    hideFrontmatter: true,
    hideFrontmatterInManuscript: true,
    openEntitiesInStoryLineView: false,
    automaticQuoteReplacement: true,
    manuscriptPlainText: true,
    hideToolbarTitle: true,
    autoHideViewLabels: true,
    sectionDefaultState: 'expanded',
    sectionCollapsedStates: {},

    docxSettings: { ...SL_DEFAULT_DOCX_SETTINGS },

    pdfSettings: { ...SL_DEFAULT_PDF_SETTINGS },

    stickyNoteTheme: 'classic' as StickyNoteThemeId,
    stickyNoteOverrides: {},
    stickyNoteHue: 0,
    stickyNoteSaturation: 0,
    stickyNoteLightness: 0,
    stickyNoteFontColorLight: '',
    stickyNoteFontColorDark: '',

    useProjectColors: false,

    codexEnabledCategories: ['items'],
    codexCustomCategories: [],
    codexVisualGroups: {},
    codexCategoryFieldTemplates: {},
    codexCategoryCustomSections: {},
    characterCustomSections: [],
    locationCustomSections: [],
    /** Which codex category IDs should appear in the Scene Inspector sidebar */
    codexSidebarCategories: [] as string[],
    series: '',
    sharedCodex: '',
    extraFolders: [],

    hiddenFields: {},
    hiddenCategories: {},

    showFormattingToolbar: true,


    focusDarkenAmount: 40,
    focusBlurAmount: 1,
    focusDimText: false,
    focusTextOpacity: 35,
    statsViewMode: 'redesigned',

    timelineDragScrollSpeed: 8,
    timelineDragScrollZone: 60,
    sprintEndSound: true,
    writeFieldsAsWikilinks: true,

    sortByFrequency: false,
    universalFieldsMirrorTopLevel: true,
    seriesArcView: false,
    warnOnCrossBookMove: true,
    tabIndent: '1.5em',
    manualTabIndentEnabled: true,
    inlineWidthMatchesTabIndent: true,
    inlineIndentWidth: '1.5em',
    defaultProjectLanguage: 'en',
    quoteStyle: 'straight',
    defaultSceneFrontmatter: '',

    defaultPovCharacter: '',
    exportSceneSeparatorType: 'blank',
    exportSceneSeparatorCustom: '',
};

/**
 * Settings tab for the StoryLine plugin.
 *
 * Obsidian 1.13+ enters through the declarative definition below, while the
 * complete settings UI remains in the imperative renderer for compatibility.
 */
export class SceneCardsSettingTab extends PluginSettingTab {
    plugin: SceneCardsPlugin;

    constructor(app: App, plugin: SceneCardsPlugin) {
        super(app, plugin);
        this.plugin = plugin;
    }

    private refreshSettingsView(): void {
        this.renderSettingsTab(this.containerEl);
    }

    /** Obsidian 1.13+ entry point; older versions continue to use display(). */
    getSettingDefinitions(): Array<{
        name: string;
        desc: string;
        render: (setting: Setting) => void;
    }> {
        return [
            {
                name: 'StoryLine settings',
                desc: 'Display, writing, project, export, and advanced settings.',
                render: (setting) => {
                    setting.settingEl.addClass('story-line-declarative-settings-host');
                    setting.settingEl.empty();
                    this.renderSettingsTab(setting.settingEl);
                },
            },
        ];
    }

    display(): void {
        this.renderSettingsTab(this.containerEl);
    }

    private renderSettingsTab(containerEl: HTMLElement, includeFrontmatterSettings = true): void {
        containerEl.empty();

        const createSettingsSection = (title: string, open = false): HTMLElement => {
            const details = containerEl.createEl('details', { cls: 'story-line-settings-section' });
            details.open = open;
            details.createEl('summary', { text: title });
            return details.createDiv('story-line-settings-section-body');
        };

        const generalBody = createSettingsSection('General');

        new Setting(generalBody)
            .setName('Root folder')
            .setDesc('Root folder for all StoryLine projects in your vault')
            .addText(text => text
                .setPlaceholder('StoryLine')
                .setValue(this.plugin.settings.storyLineRoot)
                .onChange(async (value) => {
                    this.plugin.settings.storyLineRoot = value || 'StoryLine';
                    await this.plugin.saveSettings();
                        }));

        new Setting(generalBody)
            .setName('Auto-open navigator')
            .setDesc('Automatically open the StoryLine navigator sidebar when a project loads')
            .addToggle(toggle => toggle
                .setValue(this.plugin.settings.autoOpenNavigator ?? true)
                .onChange(async (value) => {
                    this.plugin.settings.autoOpenNavigator = value;
                    await this.plugin.saveSettings();
                        }));

        new Setting(generalBody)
            .setName('Show scene details in right sidebar')
            .setDesc('When enabled, selecting a scene opens its details in the right sidebar. Turn this off to use the inspector inside the current view.')
            .addToggle(toggle => toggle
                .setValue(this.plugin.settings.showSceneDetailsInSidebar ?? true)
                .onChange(async (value) => {
                    this.plugin.settings.showSceneDetailsInSidebar = value;
                    await this.plugin.saveSettings();
                }));

        new Setting(generalBody)
            .setName('Hide character completion bars')
            .setDesc('Hide the field-completion indicator on character overview cards.')
            .addToggle(toggle => toggle
                .setValue(this.plugin.settings.hideCharacterCompletionBar ?? true)
                .onChange(async (value) => {
                    this.plugin.settings.hideCharacterCompletionBar = value;
                    await this.plugin.saveSettings();
                }));

        new Setting(generalBody)
            .setName('Open entities in StoryLine view from file explorer')
            .setDesc('Clicking a character, location or Codex file in the file explorer opens its matching StoryLine view. Ctrl/Cmd-click, middle-click and modified clicks still open the raw file.')
            .addToggle(toggle => toggle
                .setValue(!!this.plugin.settings.openEntitiesInStoryLineView)
                .onChange(async (value) => {
                    this.plugin.settings.openEntitiesInStoryLineView = value;
                    await this.plugin.saveSettings();
                }));

        const frontmatterSettings: Setting[] = [];
        frontmatterSettings.push(new Setting(generalBody)
            .setName('Hide frontmatter in scene files')
            .setDesc('Hide the properties/frontmatter block in direct StoryLine scene editors. Your global Obsidian "properties in document" setting is left untouched.')
            .addToggle(toggle => toggle
                .setValue(this.plugin.settings.hideFrontmatter)
                .onChange(async (value) => {
                    this.plugin.settings.hideFrontmatter = value;
                    await this.plugin.saveSettings();
                    // Re-apply scoped hiding to currently open markdown leaves (issue #104)
                    this.plugin.updateFrontmatterVisibility();
                })));

        frontmatterSettings.push(new Setting(generalBody)
            .setName('Hide frontmatter in manuscript view')
            .setDesc('Hide the properties/frontmatter block in scene editors embedded in manuscript view. This does not change the scene file or Obsidian\'s global properties setting.')
            .addToggle(toggle => toggle
                .setValue(this.plugin.settings.hideFrontmatterInManuscript)
                .onChange(async (value) => {
                    this.plugin.settings.hideFrontmatterInManuscript = value;
                    await this.plugin.saveSettings();
                    this.plugin.updateFrontmatterVisibility();
                })));

        if (!includeFrontmatterSettings) {
            for (const setting of frontmatterSettings) setting.settingEl.remove();
        }

        new Setting(generalBody)
            .setName('Hide "StoryLine" title above view tabs')
            .setDesc('Saves ~30–45px of vertical space at the top of every StoryLine view. The view-switcher tabs and project name still appear; only the duplicated "StoryLine" header is removed.')
            .addToggle(toggle => toggle
                .setValue(!!this.plugin.settings.hideToolbarTitle)
                .onChange(async (value) => {
                    this.plugin.settings.hideToolbarTitle = value;
                    await this.plugin.saveSettings();
                    this.plugin.updateToolbarVisibility();
                }));

        new Setting(generalBody)
            .setName('Collapse view-tab labels when toolbar is narrow')
            .setDesc('When the StoryLine toolbar is too narrow to fit every view-tab label, show only the icon (corkboard, timeline, etc.). Disable to always show both icon and text — the labels will wrap or be clipped if the toolbar is small.')
            .addToggle(toggle => toggle
                .setValue(this.plugin.settings.autoHideViewLabels !== false)
                .onChange(async (value) => {
                    this.plugin.settings.autoHideViewLabels = value;
                    await this.plugin.saveSettings();
                    this.plugin.updateToolbarVisibility();
                }));

        new Setting(generalBody)
            .setName('Default section state')
            .setDesc('Choose whether character, location, Codex, and stats sections start expanded, collapsed, or remember their last state.')
            .addDropdown(dropdown => {
                dropdown.addOption('expanded', 'Expanded');
                dropdown.addOption('collapsed', 'Collapsed');
                dropdown.addOption('remember', 'Remember last state');
                dropdown.setValue(this.plugin.settings.sectionDefaultState ?? 'expanded');
                dropdown.onChange(async (value) => {
                    this.plugin.settings.sectionDefaultState = value as SectionDefaultState;
                    await this.plugin.saveSettings();
                });
            });

        const sceneBody = createSettingsSection('Writing', true);

        new Setting(sceneBody)
            .setName('Default status')
            .setDesc('Status for newly created scenes')
            .addDropdown(dropdown => {
                const statuses = getStatusOrder();
                const cfg = getStatusConfig();
                statuses.forEach(s => {
                    dropdown.addOption(s, cfg[s]?.label ?? (s.charAt(0).toUpperCase() + s.slice(1)));
                });
                dropdown.setValue(this.plugin.settings.defaultStatus);
                dropdown.onChange((value) => runAsyncCallback(async () => {
                    this.plugin.settings.defaultStatus = value as SceneStatus;
                    await this.plugin.saveSettings();
                }));
            });

        new Setting(sceneBody)
            .setName('Auto-generate sequence')
            .setDesc('Automatically assign sequence numbers to new scenes')
            .addToggle(toggle => toggle
                .setValue(this.plugin.settings.autoGenerateSequence)
                .onChange((value) => runAsyncCallback(async () => {
                    this.plugin.settings.autoGenerateSequence = value;
                    await this.plugin.saveSettings();
                })));

        new Setting(sceneBody)
            .setName('Target word count')
            .setDesc('Default target word count per scene')
            .addText(text => text
                .setPlaceholder('800')
                .setValue(String(this.plugin.settings.defaultTargetWordCount))
                .onChange(async (value) => {
                    this.plugin.settings.defaultTargetWordCount = Number(value) || 800;
                    await this.plugin.saveSettings();
                }));

        // ── Built-in Status Colors ──
        new Setting(sceneBody).setName('Built-in status colors').setHeading();
        const statusColorInputs = new Map<BuiltinSceneStatus, HTMLInputElement>();
        for (const status of BUILTIN_STATUS_ORDER as BuiltinSceneStatus[]) {
            const config = getStatusConfig()[status];
            const row = new Setting(sceneBody).setName(config.label);
            const picker = row.controlEl.createEl('input', { type: 'color' });
            picker.value = this.plugin.settings.statusColors?.[status] || BUILTIN_STATUS_DEFAULT_COLORS[status];
            statusColorInputs.set(status, picker);
            picker.addEventListener('change',  () => runAsyncCallback(async () => {
                if (!this.plugin.settings.statusColors) this.plugin.settings.statusColors = {};
                if (picker.value.toUpperCase() === BUILTIN_STATUS_DEFAULT_COLORS[status]) {
                    delete this.plugin.settings.statusColors[status];
                } else {
                    this.plugin.settings.statusColors[status] = picker.value;
                }
                registerBuiltinStatusColors(this.plugin.settings.statusColors);
                await this.plugin.saveSettings();
                this.plugin.refreshOpenViews();
            }));
        }
        new Setting(sceneBody)
            .setName('Reset built-in status colors')
            .addButton(button => button.setButtonText('Reset').onClick(async () => {
                this.plugin.settings.statusColors = {};
                registerBuiltinStatusColors({});
                for (const [status, picker] of statusColorInputs) {
                    picker.value = BUILTIN_STATUS_DEFAULT_COLORS[status];
                }
                await this.plugin.saveSettings();
                this.plugin.refreshOpenViews();
            }));

        // ── Custom Statuses ──
        new Setting(sceneBody).setName('Custom statuses').setHeading();
        sceneBody.createEl('p', {
            cls: 'setting-item-description',
            text: 'Add custom scene statuses after the built-in six (idea — final). Useful for editorial workflows like "sent to team", "waiting", "published", etc.'
        });

        const customStatusList = sceneBody.createDiv('sl-custom-status-list');
        const renderCustomStatusList = () => {
            customStatusList.empty();
            const defs = this.plugin.settings.customStatuses || [];
            if (defs.length === 0) {
                customStatusList.createEl('p', { cls: 'setting-item-description', text: 'No custom statuses defined.' });
            }
            for (let i = 0; i < defs.length; i++) {
                const def = defs[i];
                const row = customStatusList.createDiv('sl-custom-status-row');
                applyStaticStyleClasses(row, [{ property: "display", className: "sl-generated-style-display-flex" }, { property: "align-items", className: "sl-generated-style-align-items-center" }, { property: "gap", className: "sl-generated-style-gap-8px" }, { property: "margin-bottom", className: "sl-generated-style-margin-bottom-4px" }]);

                const colorSwatch = row.createEl('input', { type: 'color' });
                colorSwatch.value = def.color;
                applyStaticStyleClasses(colorSwatch, [{ property: "width", className: "sl-generated-style-width-32px" }, { property: "height", className: "sl-generated-style-height-28px" }, { property: "border", className: "sl-generated-style-border-none" }, { property: "cursor", className: "sl-generated-style-cursor-pointer" }]);
                colorSwatch.addEventListener('change',  () => runAsyncCallback(async () => {
                    def.color = colorSwatch.value;
                    registerCustomStatuses(this.plugin.settings.customStatuses);
                    await this.plugin.saveSettings();
                }));

                const labelInput = row.createEl('input', { type: 'text', value: def.label });
                labelInput.placeholder = 'Label';
                applyStaticStyleClasses(labelInput, [{ property: "flex", className: "sl-generated-style-flex-1" }]);
                labelInput.addEventListener('change',  () => runAsyncCallback(async () => {
                    def.label = labelInput.value.trim() || def.id;
                    registerCustomStatuses(this.plugin.settings.customStatuses);
                    await this.plugin.saveSettings();
                }));

                const writtenLabel = row.createEl('label');
                applyStaticStyleClasses(writtenLabel, [{ property: "display", className: "sl-generated-style-display-flex" }, { property: "align-items", className: "sl-generated-style-align-items-center" }, { property: "gap", className: "sl-generated-style-gap-4px" }, { property: "font-size", className: "sl-generated-style-font-size-12px" }, { property: "white-space", className: "sl-generated-style-white-space-nowrap" }]);
                const writtenCheckbox = writtenLabel.createEl('input', { type: 'checkbox' });
                writtenCheckbox.checked = def.countsAsWritten === true;
                writtenLabel.createSpan({ text: 'Counts as written' });
                writtenCheckbox.addEventListener('change',  () => runAsyncCallback(async () => {
                    def.countsAsWritten = writtenCheckbox.checked;
                    registerCustomStatuses(this.plugin.settings.customStatuses);
                    await this.plugin.saveSettings();
                    this.plugin.refreshOpenViews();
                }));

                const removeBtn = row.createEl('button', { text: '×', cls: 'clickable-icon' });
                removeBtn.addEventListener('click',  () => runAsyncCallback(async () => {
                    defs.splice(i, 1);
                    registerCustomStatuses(this.plugin.settings.customStatuses);
                    await this.plugin.saveSettings();
                    renderCustomStatusList();
                }));
            }
        };
        renderCustomStatusList();

        new Setting(sceneBody)
            .setName('Add custom status')
            .setDesc('Enter a name for the new status (e.g. "sent to team")')
            .addText(text => {
                text.setPlaceholder('Status name…');
                (text.inputEl as unknown as Record<string, unknown>)._ref = text;
            })
            .addButton(btn => {
                btn.setButtonText('Add').setCta().onClick(async () => {
                    const input = btn.buttonEl.parentElement?.parentElement?.querySelector('input[type="text"]') as HTMLInputElement;
                    const name = input?.value?.trim();
                    if (!name) return;
                    const id = name.toLowerCase().replace(/\s+/g, '_').replace(/[^a-z0-9_]/g, '');
                    if (!id) return;
                    const existing = getStatusOrder();
                    if (existing.includes(id)) {
                        new (obsidian as unknown as { Notice: new (msg: string) => void }).Notice(`Status "${id}" already exists.`);
                        return;
                    }
                    if (!this.plugin.settings.customStatuses) this.plugin.settings.customStatuses = [];
                    this.plugin.settings.customStatuses.push({
                        id,
                        label: name,
                        color: '#607D8B',
                        icon: 'circle',
                        countsAsWritten: false,
                    });
                    registerCustomStatuses(this.plugin.settings.customStatuses);
                    await this.plugin.saveSettings();
                    input.value = '';
                    renderCustomStatusList();
                });
            });

        const displayBody = createSettingsSection('Display & navigation');

        new Setting(displayBody)
            .setName('Default view')
            .setDesc('Which view to open by default')
            .addDropdown(dropdown => {
                dropdown.addOption('board', 'Board');
                dropdown.addOption('manuscript', 'Manuscript');
                dropdown.addOption('plotgrid', 'Plotgrid');
                dropdown.addOption('timeline', 'Timeline');
                dropdown.addOption('storyline', 'Plotlines');
                dropdown.addOption('codex', 'Codex');
                dropdown.addOption('character', 'Characters');
                dropdown.addOption('location', 'Locations');
                dropdown.addOption('stats', 'Statistics');
                dropdown.setValue(this.plugin.settings.defaultView);
                dropdown.onChange(async (value) => {
                    this.plugin.settings.defaultView = value as ViewType;
                    await this.plugin.saveSettings();
                });
            });

        new Setting(displayBody)
            .setName('Default board mode')
            .setDesc('Which sub-view opens first inside board')
            .addDropdown(dropdown => {
                dropdown.addOption('corkboard', 'Corkboard');
                dropdown.addOption('kanban', 'Kanban');
                dropdown.setValue(this.plugin.settings.defaultBoardMode || 'corkboard');
                dropdown.onChange(async (value) => {
                    this.plugin.settings.defaultBoardMode = value as 'corkboard' | 'kanban';
                    await this.plugin.saveSettings();
                    this.plugin.refreshOpenViews();
                });
            });

        new Setting(displayBody)
            .setName('Color coding')
            .setDesc('How to color-code scene cards')
            .addDropdown(dropdown => {
                dropdown.addOption('status', 'By status');
                dropdown.addOption('pov', 'By pov character');
                dropdown.addOption('emotion', 'By emotion');
                dropdown.addOption('act', 'By act');
                dropdown.addOption('tag', 'By tag / plotline');
                dropdown.setValue(this.plugin.settings.colorCoding);
                dropdown.onChange(async (value) => {
                    this.plugin.settings.colorCoding = value as ColorCodingMode;
                    await this.plugin.saveSettings();
                });
            });

        new Setting(displayBody)
            .setName('Show notes in kanban')
            .setDesc('When enabled, corkboard notes are also visible in kanban columns')
            .addToggle(toggle => toggle
                .setValue(this.plugin.settings.showNotesInKanban ?? false)
                .onChange(async (value) => {
                    this.plugin.settings.showNotesInKanban = value;
                    await this.plugin.saveSettings();
                    this.plugin.refreshOpenViews();
                }));

        new Setting(displayBody)
            .setName('Virtualize kanban columns')
            .setDesc('Render only visible cards in large columns. Turn this off to render every card if dragging causes unexpected scrolling.')
            .addToggle(toggle => toggle
                .setValue(this.plugin.settings.virtualizeKanbanColumns !== false)
                .onChange(async (value) => {
                    this.plugin.settings.virtualizeKanbanColumns = value;
                    await this.plugin.saveSettings();
                    this.plugin.refreshOpenViews();
                }));

        new Setting(displayBody)
            .setName('Show scenes in corkboard')
            .setDesc('When enabled, scene cards are visible on the corkboard alongside notes')
            .addToggle(toggle => toggle
                .setValue(this.plugin.settings.showScenesInCorkboard ?? true)
                .onChange(async (value) => {
                    this.plugin.settings.showScenesInCorkboard = value;
                    await this.plugin.saveSettings();
                    this.plugin.refreshOpenViews();
                }));

        new Setting(displayBody)
            .setName('Show word counts')
            .setDesc('Display word counts on scene cards')
            .addToggle(toggle => toggle
                .setValue(this.plugin.settings.showWordCounts)
                .onChange(async (value) => {
                    this.plugin.settings.showWordCounts = value;
                    await this.plugin.saveSettings();
                }));

        new Setting(displayBody)
            .setName('Exclude arc points from word count')
            .setDesc('When enabled, scenes marked as arc points are excluded from aggregate word counts in stats and the manuscript footer')
            .addToggle(toggle => toggle
                .setValue(this.plugin.settings.excludeArcAnchorFromWordcount ?? true)
                .onChange(async (value) => {
                    this.plugin.settings.excludeArcAnchorFromWordcount = value;
                    await this.plugin.saveSettings();
                    this.plugin.refreshOpenViews();
                }));

        new Setting(displayBody)
            .setName('Exclude arc points from plot warnings')
            .setDesc('When enabled, arc point scenes are omitted from statistics plot warnings. This does not affect word counts or exports.')
            .addToggle(toggle => toggle
                .setValue(this.plugin.settings.excludeArcPointsFromWarnings ?? true)
                .onChange(async (value) => {
                    this.plugin.settings.excludeArcPointsFromWarnings = value;
                    await this.plugin.saveSettings();
                    this.plugin.refreshOpenViews();
                }));

        new Setting(displayBody)
            .setName('Show scene number on cards')
            .setDesc('Display the sequence number badge in the card header')
            .addToggle(toggle => toggle
                .setValue(this.plugin.settings.showSceneNumberOnCards ?? true)
                .onChange(async (value) => {
                    this.plugin.settings.showSceneNumberOnCards = value;
                    await this.plugin.saveSettings();
                    this.plugin.refreshOpenViews();
                }));

        new Setting(displayBody)
            .setName('Compact card view')
            .setDesc('Show less detail on scene cards')
            .addToggle(toggle => toggle
                .setValue(this.plugin.settings.compactCardView)
                .onChange(async (value) => {
                    this.plugin.settings.compactCardView = value;
                    await this.plugin.saveSettings();
                }));

        new Setting(displayBody)
            .setName('Scene card preview text')
            .setDesc('Show a short preview beneath each scene card title')
            .addDropdown(dd => dd
                .addOption('none', 'None')
                .addOption('synopsis', 'Synopsis')
                .addOption('body', 'First lines of draft')
                .addOption('conflict', 'Conflict')
                .setValue(this.plugin.settings.cardPreviewSource || 'none')
                .onChange(async (value) => {
                    this.plugin.settings.cardPreviewSource = value as 'none' | 'synopsis' | 'body' | 'conflict';
                    await this.plugin.saveSettings();
                    this.plugin.refreshOpenViews();
                }));

        new Setting(displayBody)
            .setName('Formatting toolbar')
            .setDesc('Show a formatting toolbar in scene editors when the editing toolbar plugin is not installed')
            .addToggle(toggle => toggle
                .setValue(this.plugin.settings.showFormattingToolbar)
                .onChange(async (value) => {
                    this.plugin.settings.showFormattingToolbar = value;
                    await this.plugin.saveSettings();
                }));

        const imageDetails = displayBody.createEl('details', { cls: 'story-line-color-section' });
        imageDetails.createEl('summary', { text: 'Image & frame sizes' });
        const imageBody = imageDetails.createDiv();
        applyStaticStyleClasses(imageBody, [{ property: "padding", className: "sl-generated-style-padding-8px-0" }]);

        const numberSetting = (
            parent: HTMLElement,
            name: string,
            desc: string,
            value: number,
            min: number,
            max: number,
            fallback: number,
            onSet: (next: number) => void,
        ) => {
            new Setting(parent)
                .setName(name)
                .setDesc(desc)
                .addText(text => text
                    .setPlaceholder(String(fallback))
                    .setValue(String(value))
                    .onChange(async (raw) => {
                        const parsed = Number(raw);
                        const next = Number.isFinite(parsed)
                            ? Math.max(min, Math.min(max, Math.round(parsed)))
                            : fallback;
                        onSet(next);
                        await this.plugin.saveSettings();
                    }));
        };

        numberSetting(
            imageBody,
            'Character card portrait size',
            'Size in px for the circular portrait on character cards (default 64).',
            this.plugin.settings.characterCardPortraitSize,
            32,
            200,
            64,
            (next) => this.plugin.settings.characterCardPortraitSize = next,
        );

        numberSetting(
            imageBody,
            'Character detail portrait size',
            'Size in px for the large character portrait in detail view (default 96).',
            this.plugin.settings.characterDetailPortraitSize,
            48,
            320,
            96,
            (next) => this.plugin.settings.characterDetailPortraitSize = next,
        );

        numberSetting(
            imageBody,
            'Location tree thumbnail size',
            'Size in px for location/world thumbnails in the tree (default 20).',
            this.plugin.settings.locationTreeThumbSize,
            12,
            80,
            20,
            (next) => this.plugin.settings.locationTreeThumbSize = next,
        );

        numberSetting(
            imageBody,
            'Location detail image width',
            'Width in px for location detail image frame (default 120).',
            this.plugin.settings.locationDetailPortraitWidth,
            64,
            480,
            120,
            (next) => this.plugin.settings.locationDetailPortraitWidth = next,
        );

        numberSetting(
            imageBody,
            'Location detail image height',
            'Height in px for location detail image frame (default 80).',
            this.plugin.settings.locationDetailPortraitHeight,
            48,
            360,
            80,
            (next) => this.plugin.settings.locationDetailPortraitHeight = next,
        );

        new Setting(imageBody)
            .setName('Reset image sizes')
            .setDesc('Restore all image/frame sizes to default values.')
            .addButton(btn => btn
                .setButtonText('Reset to defaults')
                .onClick(async () => {
                    this.plugin.settings.characterCardPortraitSize = DEFAULT_SETTINGS.characterCardPortraitSize;
                    this.plugin.settings.characterDetailPortraitSize = DEFAULT_SETTINGS.characterDetailPortraitSize;
                    this.plugin.settings.locationTreeThumbSize = DEFAULT_SETTINGS.locationTreeThumbSize;
                    this.plugin.settings.locationDetailPortraitWidth = DEFAULT_SETTINGS.locationDetailPortraitWidth;
                    this.plugin.settings.locationDetailPortraitHeight = DEFAULT_SETTINGS.locationDetailPortraitHeight;
                    await this.plugin.saveSettings();
                    this.refreshSettingsView();
                }));

        const locationsBody = createSettingsSection('Locations');

        const locTypesDesc = locationsBody.createEl('p', {
            cls: 'setting-item-description',
            text: 'Add your own location types (e.g. Planet, star system, galaxy, dimension) — they appear in the type dropdown alongside the built-in options.',
        });
        applyStaticStyleClasses(locTypesDesc, [{ property: "margin-bottom", className: "sl-generated-style-margin-bottom-8px" }]);

        const renderCustomTypes = () => {
            // Remove any previously rendered list (when re-rendering after add/remove)
            locationsBody.querySelectorAll('.sl-custom-loc-type-row').forEach(el => el.remove());

            const types = this.plugin.settings.customLocationTypes ?? [];
            for (const t of types) {
                new Setting(locationsBody)
                    .setClass('sl-custom-loc-type-row')
                    .setName(t)
                    .addButton(btn => btn
                        .setIcon('trash')
                        .setTooltip('Remove')
                        .onClick(async () => {
                            const list = (this.plugin.settings.customLocationTypes ?? [])
                                .filter(x => x !== t);
                            this.plugin.settings.customLocationTypes = list;
                            await this.plugin.saveSettings();
                            renderCustomTypes();
                        }));
            }

            // Add input row at the bottom
            let pending = '';
            new Setting(locationsBody)
                .setClass('sl-custom-loc-type-row')
                .setName('Add new type')
                .addText(text => text
                    .setPlaceholder('E.g. Planet')
                    .onChange(v => (pending = v)))
                .addButton(btn => btn
                    .setButtonText('Add')
                    .setCta()
                    .onClick(async () => {
                        const trimmed = pending.trim();
                        if (!trimmed) return;
                        const list = this.plugin.settings.customLocationTypes ?? [];
                        if (list.some(x => x.toLowerCase() === trimmed.toLowerCase())) {
                            return;
                        }
                        list.push(trimmed);
                        this.plugin.settings.customLocationTypes = list;
                        await this.plugin.saveSettings();
                        renderCustomTypes();
                    }));
        };
        renderCustomTypes();

        const writingBody = sceneBody;

        new Setting(writingBody)
            .setName('Daily word goal')
            .setDesc('Target number of words per day (shown in stats view)')
            .addText(text => text
                .setPlaceholder('1000')
                .setValue(String(this.plugin.settings.dailyWordGoal))
                .onChange(async (value) => {
                    this.plugin.settings.dailyWordGoal = Number(value) || 1000;
                    await this.plugin.saveSettings();
                }));

        new Setting(writingBody)
            .setName('Daily character goal')
            .setDesc('Optional target number of characters per day; leave blank to disable')
            .addText(text => {
                text.inputEl.type = 'number';
                text.inputEl.min = '1';
                text.inputEl.step = '1';
                text.setValue(this.plugin.settings.dailyCharacterGoal ? String(this.plugin.settings.dailyCharacterGoal) : '')
                    .onChange(async value => {
                        const goal = value.trim() ? Number(value) : undefined;
                        this.plugin.settings.dailyCharacterGoal = goal && Number.isSafeInteger(goal) && goal > 0 ? goal : undefined;
                        await this.plugin.saveSettings();
                    });
            });

        new Setting(writingBody)
            .setName('Weekly word goal')
            .setDesc('Target number of words per week (monday — today, shown in stats view)')
            .addText(text => text
                .setPlaceholder('7000')
                .setValue(String(this.plugin.settings.weeklyWordGoal))
                .onChange(async (value) => {
                    this.plugin.settings.weeklyWordGoal = Number(value) || 7000;
                    await this.plugin.saveSettings();
                }));

        new Setting(writingBody)
            .setName('Weekly character goal')
            .setDesc('Optional target number of characters per week; leave blank to disable')
            .addText(text => {
                text.inputEl.type = 'number';
                text.inputEl.min = '1';
                text.inputEl.step = '1';
                text.setValue(this.plugin.settings.weeklyCharacterGoal ? String(this.plugin.settings.weeklyCharacterGoal) : '')
                    .onChange(async value => {
                        const goal = value.trim() ? Number(value) : undefined;
                        this.plugin.settings.weeklyCharacterGoal = goal && Number.isSafeInteger(goal) && goal > 0 ? goal : undefined;
                        await this.plugin.saveSettings();
                    });
            });

        new Setting(writingBody)
            .setName('Monthly word goal')
            .setDesc('Target number of words for the current calendar month (shown in stats view)')
            .addText(text => text
                .setPlaceholder('30000')
                .setValue(String(this.plugin.settings.monthlyWordGoal))
                .onChange(async (value) => {
                    this.plugin.settings.monthlyWordGoal = Number(value) || 30000;
                    await this.plugin.saveSettings();
                }));

        new Setting(writingBody)
            .setName('Monthly character goal')
            .setDesc('Optional target number of characters per calendar month; leave blank to disable')
            .addText(text => {
                text.inputEl.type = 'number';
                text.inputEl.min = '1';
                text.inputEl.step = '1';
                text.setValue(this.plugin.settings.monthlyCharacterGoal ? String(this.plugin.settings.monthlyCharacterGoal) : '')
                    .onChange(async value => {
                        const goal = value.trim() ? Number(value) : undefined;
                        this.plugin.settings.monthlyCharacterGoal = goal && Number.isSafeInteger(goal) && goal > 0 ? goal : undefined;
                        await this.plugin.saveSettings();
                    });
            });

        new Setting(writingBody)
            .setName('Project word goal')
            .setDesc('Target total words for the active project (shown in stats view)')
            .addText(text => text
                .setPlaceholder('80000')
                .setValue(String(this.plugin.settings.projectWordGoal))
                .onChange(async (value) => {
                    this.plugin.settings.projectWordGoal = Number(value) || 80000;
                    await this.plugin.saveSettings();
                }));

        new Setting(writingBody)
            .setName('Project character goal')
            .setDesc('Optional target total characters for the active project; leave blank to disable')
            .addText(text => {
                text.inputEl.type = 'number';
                text.inputEl.min = '1';
                text.inputEl.step = '1';
                text.setValue(this.plugin.settings.projectCharacterGoal ? String(this.plugin.settings.projectCharacterGoal) : '')
                    .onChange(async value => {
                        const goal = value.trim() ? Number(value) : undefined;
                        this.plugin.settings.projectCharacterGoal = goal && Number.isSafeInteger(goal) && goal > 0 ? goal : undefined;
                        await this.plugin.saveSettings();
                    });
            });

        const deadline = this.plugin.writingTracker.getProjectDeadline();
        new Setting(writingBody)
            .setName('Project deadline')
            .setDesc('Optional deadline for the active project')
            .addText(text => {
                text.inputEl.type = 'date';
                text.setValue(deadline.deadline);
                text.onChange(async value => {
                    this.plugin.writingTracker.setProjectDeadline(value, this.plugin.writingTracker.getProjectDeadline().includeWeekends);
                    await this.plugin.saveSettings();
                    this.plugin.refreshOpenViews();
                });
            });

        new Setting(writingBody)
            .setName('Include weekends before deadline')
            .setDesc('Count saturdays and sundays as available writing days')
            .addToggle(toggle => toggle
                .setValue(deadline.includeWeekends)
                .onChange(async value => {
                    this.plugin.writingTracker.setProjectDeadline(this.plugin.writingTracker.getProjectDeadline().deadline, value);
                    await this.plugin.saveSettings();
                    this.plugin.refreshOpenViews();
                }));

        new Setting(writingBody)
            .setName('Sprint end sound')
            .setDesc('Play a chime when the writing sprint timer reaches zero')
            .addToggle(toggle => toggle
                .setValue(this.plugin.settings.sprintEndSound)
                .onChange(async (value) => {
                    this.plugin.settings.sprintEndSound = value;
                    await this.plugin.saveSettings();
                }));

        new Setting(writingBody)
            .setName('Write scene references as wikilinks')
            .setDesc('Issue #73 — when on, scene fields like pov, location, characters, setup_scenes and payoff_scenes are stored as Obsidian [[wikilinks]] so they auto-update on rename. Existing plain-text values keep working.')
            .addToggle(toggle => toggle
                .setValue(this.plugin.settings.writeFieldsAsWikilinks !== false)
                .onChange(async (value) => {
                    this.plugin.settings.writeFieldsAsWikilinks = value;
                    await this.plugin.saveSettings();
                }));

        new Setting(writingBody)
            .setName('Sort suggestions by frequency')
            .setDesc('When on, character and location suggestions in the scene inspector are sorted by how often they appear across scenes (most used first), then alphabetically. Off = alphabetical only. (Issue #238 feedback.)')
            .addToggle(toggle => toggle
                .setValue(this.plugin.settings.sortByFrequency === true)
                .onChange(async (value) => {
                    this.plugin.settings.sortByFrequency = value;
                    await this.plugin.saveSettings();
                }));

        new Setting(writingBody)
            .setName('Mirror custom fields to top-level YAML')
            .setDesc('Issue #71 — when on, universal field values are also written as top-level YAML keys (using each template\'s "top-level key") so they show up in Obsidian properties, bases, and dataview. Reserved StoryLine keys are skipped automatically.')
            .addToggle(toggle => toggle
                .setValue(this.plugin.settings.universalFieldsMirrorTopLevel !== false)
                .onChange(async (value) => {
                    const wasOn = this.plugin.settings.universalFieldsMirrorTopLevel !== false;
                    this.plugin.settings.universalFieldsMirrorTopLevel = value;
                    await this.plugin.saveSettings();
                    // When the user flips the toggle ON, retro-mirror every
                    // existing entity so values already saved in
                    // `universalFields:` flow into the top-level YAML keys
                    // without requiring a manual re-edit per record.
                    if (value && !wasOn) {
                        try { await this.plugin.migrateUniversalFieldMirror(); }
                        catch (e) { console.error('[StoryLine] mirror toggle migration:', e); }
                    }
                }));

        // ── Count unit (words vs characters) ──
        new Setting(writingBody)
            .setName('Count unit for scene lengths')
            .setDesc('Choose words or characters for scene lengths and stats goal/history displays. Character goals are separate and are never converted from word goals.')
            .addDropdown(dropdown => {
                dropdown.addOption('words', 'Words');
                dropdown.addOption('chars', 'Characters');
                dropdown.setValue(this.plugin.settings.countUnit === 'chars' ? 'chars' : 'words');
                dropdown.onChange(async (value) => {
                    this.plugin.settings.countUnit = value as 'words' | 'chars';
                    await this.plugin.saveSettings();
                    this.plugin.refreshOpenViews();
                });
            });

        new Setting(writingBody).setName('Indents').setHeading();

        const indentWidthPresets: Array<[string, string]> = [
            ['1em', 'Small (1em)'],
            ['1.5em', 'Medium (1.5em)'],
            ['2em', 'Large (2em)'],
            ['3em', 'Extra-large (3em)'],
            ['0.5in', 'Half inch'],
        ];
        const hasPresetWidth = (width: string): boolean => indentWidthPresets.some(([value]) => value === width);
        const widthToPixels = (width: string | undefined, fallback: number): string => {
            const match = width?.match(/^(-?\d+(?:\.\d+)?)(px|em|rem|pt|in|cm|mm)$/i);
            if (!match) return String(fallback);
            const amount = Number(match[1]);
            const factors: Record<string, number> = {
                px: 1, em: 16, rem: 16, pt: 96 / 72, in: 96, cm: 96 / 2.54, mm: 96 / 25.4,
            };
            return String(Math.round(amount * factors[match[2].toLowerCase()]));
        };

        const initialTabIndent = this.plugin.settings.tabIndent || '1.5em';
        const initialInlineIndent = this.plugin.settings.inlineWidthMatchesTabIndent !== false
            ? initialTabIndent
            : this.plugin.settings.inlineIndentWidth || '1.5em';
        let tabCustomSetting: Setting | undefined;
        let inlineCustomSetting: Setting | undefined;
        let inlineWidthDropdown: DropdownComponent | undefined;
        let inlineCustomInput: HTMLInputElement | undefined;
        const setSettingHidden = (setting: Setting | undefined, hidden: boolean): void => {
            setting?.settingEl.classList.toggle('sl-indent-setting-hidden', hidden);
        };

        new Setting(writingBody)
            .setName('Use custom tab indentation')
            .setDesc('Controls Tab and Shift+Tab only. When off, Obsidian handles those keys; existing StoryLine indent markers still render, and toolbar indent commands remain available.')
            .addToggle(toggle => toggle
                .setValue(this.plugin.settings.manualTabIndentEnabled !== false)
                .onChange(async value => {
                    this.plugin.settings.manualTabIndentEnabled = value;
                    await this.plugin.saveSettings();
                }));

        new Setting(writingBody)
            .setName('Tab indent per paragraph')
            .addDropdown(dropdown => {
                for (const [value, label] of indentWidthPresets) dropdown.addOption(value, label);
                dropdown.addOption('__custom__', 'Custom (px)');
                dropdown.setValue(hasPresetWidth(initialTabIndent) ? initialTabIndent : '__custom__');
                dropdown.onChange(async value => {
                    setSettingHidden(tabCustomSetting, value !== '__custom__');
                    if (value === '__custom__') return;
                    this.plugin.settings.tabIndent = value;
                    if (this.plugin.settings.inlineWidthMatchesTabIndent !== false) {
                        this.plugin.settings.inlineIndentWidth = value;
                        inlineWidthDropdown?.setValue(value);
                        setSettingHidden(inlineCustomSetting, true);
                    }
                    this.plugin.applyManualIndentVariables();
                    await this.plugin.saveSettings();
                });
            });

        tabCustomSetting = new Setting(writingBody)
            .setName('Tab indent (px)')
            .addText(text => {
                text.inputEl.type = 'number';
                text.inputEl.min = '0';
                text.inputEl.max = '400';
                text.inputEl.step = '1';
                text.setValue(widthToPixels(initialTabIndent, 24)).onChange(async value => {
                    const pixels = Math.max(0, Math.min(400, Number(value)));
                    if (!Number.isFinite(pixels)) return;
                    const width = `${pixels}px`;
                    this.plugin.settings.tabIndent = width;
                    if (this.plugin.settings.inlineWidthMatchesTabIndent !== false) {
                        this.plugin.settings.inlineIndentWidth = width;
                        inlineWidthDropdown?.setValue('__custom__');
                        setSettingHidden(inlineCustomSetting, false);
                        if (inlineCustomInput) inlineCustomInput.value = String(pixels);
                    }
                    this.plugin.applyManualIndentVariables();
                    await this.plugin.saveSettings();
                });
            });
        setSettingHidden(tabCustomSetting, hasPresetWidth(initialTabIndent));

        new Setting(writingBody)
            .setName('Match inline spacer width to paragraph indent')
            .addToggle(toggle => toggle
                .setValue(this.plugin.settings.inlineWidthMatchesTabIndent !== false)
                .onChange(async value => {
                    this.plugin.settings.inlineWidthMatchesTabIndent = value;
                    if (value) {
                        this.plugin.settings.inlineIndentWidth = this.plugin.settings.tabIndent || '1.5em';
                        inlineWidthDropdown?.setValue(hasPresetWidth(this.plugin.settings.inlineIndentWidth) ? this.plugin.settings.inlineIndentWidth : '__custom__');
                        if (inlineCustomInput) inlineCustomInput.value = widthToPixels(this.plugin.settings.inlineIndentWidth, 24);
                        setSettingHidden(inlineCustomSetting, hasPresetWidth(this.plugin.settings.inlineIndentWidth));
                    }
                    inlineWidthDropdown?.setDisabled(value);
                    if (inlineCustomInput) inlineCustomInput.disabled = value;
                    this.plugin.applyManualIndentVariables();
                    await this.plugin.saveSettings();
                }));

        new Setting(writingBody)
            .setName('Inline spacer width')
            .addDropdown(dropdown => {
                inlineWidthDropdown = dropdown;
                for (const [value, label] of indentWidthPresets) dropdown.addOption(value, label);
                dropdown.addOption('__custom__', 'Custom (px)');
                dropdown.setValue(hasPresetWidth(initialInlineIndent) ? initialInlineIndent : '__custom__');
                dropdown.setDisabled(this.plugin.settings.inlineWidthMatchesTabIndent !== false);
                dropdown.onChange(async value => {
                    setSettingHidden(inlineCustomSetting, value !== '__custom__');
                    if (value === '__custom__') return;
                    this.plugin.settings.inlineIndentWidth = value;
                    this.plugin.applyManualIndentVariables();
                    await this.plugin.saveSettings();
                });
            });

        inlineCustomSetting = new Setting(writingBody)
            .setName('Inline spacer width (px)')
            .addText(text => {
                inlineCustomInput = text.inputEl;
                text.inputEl.type = 'number';
                text.inputEl.min = '0';
                text.inputEl.max = '400';
                text.inputEl.step = '1';
                text.setValue(widthToPixels(initialInlineIndent, 24))
                    .setDisabled(this.plugin.settings.inlineWidthMatchesTabIndent !== false)
                    .onChange(async value => {
                        if (this.plugin.settings.inlineWidthMatchesTabIndent !== false) return;
                        const pixels = Math.max(0, Math.min(400, Number(value)));
                        if (!Number.isFinite(pixels)) return;
                        this.plugin.settings.inlineIndentWidth = `${pixels}px`;
                        this.plugin.applyManualIndentVariables();
                        await this.plugin.saveSettings();
                    });
            });
        setSettingHidden(inlineCustomSetting, hasPresetWidth(initialInlineIndent));

        // ── Multi-language support — default project language ──
        new Setting(writingBody)
            .setName('Default project language')
            .setDesc('BCP-47 tag used for word counting, reading time, dialogue %, stop-word filtering and PDF line wrapping. Choose Auto-detect to infer the script from manuscript text. Existing projects that still use the old default are updated too; otherwise set per-project by editing `language:` in the project frontmatter.')
            .addDropdown(dropdown => {
                dropdown.addOption('auto', 'Auto-detect from text');
                for (const { code, label } of SUPPORTED_STORYLINE_LOCALES) {
                    dropdown.addOption(code, `${label} (${code})`);
                }
                dropdown.setValue(this.plugin.settings.defaultProjectLanguage ?? 'en');
                dropdown.onChange(async (value) => {
                    const previousDefault = this.plugin.settings.defaultProjectLanguage ?? 'en';
                    this.plugin.settings.defaultProjectLanguage = value;
                    const activeProject = this.plugin.sceneManager?.activeProject;
                    let reindexScenes = false;

                    if (activeProject) {
                        const projectLocale = activeProject.locale ? normalizeStoryLineLocale(activeProject.locale) : '';
                        const previousLocale = normalizeStoryLineLocale(previousDefault);
                        if (!projectLocale || projectLocale === previousLocale) {
                            activeProject.locale = value;
                            await this.plugin.sceneManager.saveProjectFrontmatter(activeProject);
                            reindexScenes = true;
                        }
                    } else {
                        try {
                            const { setWordcountLocale } = await import('./services/MetadataParser');
                            setWordcountLocale(normalizeStoryLineLocale(value));
                        } catch { /* non-fatal */ }
                    }

                    await this.plugin.saveSettings();
                    if (reindexScenes) {
                        await this.plugin.sceneManager.initialize();
                        this.plugin.refreshOpenViews();
                    }
                });
            });

        const quoteSettings = new SettingGroup(writingBody)
            .addClass('sl-quote-settings');
        quoteSettings
            .addSetting(setting => {
                setting
                    .setName('Quotation marks')
                    .setDesc('Quote pair inserted when you type a plain double quote in the editor. Existing text and pasted text are unchanged.')
                    .addDropdown(dropdown => {
                        for (const option of QUOTE_STYLE_OPTIONS) {
                            dropdown.addOption(option.value, option.label);
                        }
                        dropdown.setValue(this.plugin.settings.quoteStyle ?? 'straight');
                        dropdown.onChange((value) => runAsyncCallback(async () => {
                            this.plugin.settings.quoteStyle = value as QuoteStyle;
                            await this.plugin.saveSettings();
                            this.plugin.refreshOpenViews();
                        }));
                    });
            })
            .addSetting(setting => {
                setting
                    .setName('Automatic quotation marks')
                    .setDesc('Replace typed plain double quotes with the selected quotation mark style. Disable this if another plugin should handle quotation marks.')
                    .addToggle(toggle => toggle
                        .setValue(this.plugin.isAutomaticQuoteReplacementEnabled())
                        .onChange((value) => {
                            this.plugin.setAutomaticQuoteReplacementEnabled(value);
                        }));
            });

        // ── Issue #77 — Default scene frontmatter ──
        // Placeholder holds a YAML code sample (not English prose), so store it
        // in a constant to keep it out of the sentence-case UI rule's AST checks.
        const defaultSceneFmPlaceholder = ['cssclasses:', '  - fountain', ''].join('\n');
        new Setting(writingBody)
            .setName('Default scene frontmatter')
            .setDesc('Issue #77 — raw YAML merged into the frontmatter of every newly-created scene. Useful for companion plugins (e.g. `cssclasses: [fountain]`). StoryLine\'s own keys (type, title, act, chapter, sequence, status…) always win on conflict.')
            .addTextArea(ta => {
                ta.setValue(this.plugin.settings.defaultSceneFrontmatter || '')
                    .onChange((value) => runAsyncCallback(async () => {
                        this.plugin.settings.defaultSceneFrontmatter = value;
                        await this.plugin.saveSettings();
                    }));
                ta.inputEl.placeholder = defaultSceneFmPlaceholder;
                ta.inputEl.rows = 4;
                applyStaticStyleClasses(ta.inputEl, [{ property: "width", className: "sl-generated-style-width-100" }, { property: "font-family", className: "sl-generated-style-font-family-var-font-monospace" }]);
            });

        // ── Issue #238 feedback — Default PoV character ──
        const povSetting = new Setting(writingBody)
            .setName('Default PoV character')
            .setDesc('Auto-assign this character as the PoV of every newly-created scene. Useful for single-POV stories so you don\'t have to pick it each time. Leave blank to choose manually. (Issue #238 feedback.)')
        const povSelect = povSetting.controlEl.createEl('select');
        applyStaticStyleClasses(povSelect, [{ property: "width", className: "sl-generated-style-width-200px" }]);
        const noneOpt = povSelect.createEl('option', { value: '' });
        noneOpt.text = '— None (pick manually) —';
        const characters = this.plugin.characterManager?.getAllCharacters() ?? [];
        const sortedChars = [...characters].sort((a, b) => (a.name || '').toLowerCase().localeCompare((b.name || '').toLowerCase()));
        for (const c of sortedChars) {
            const opt = povSelect.createEl('option', { value: c.name });
            opt.text = c.name;
        }
        povSelect.value = this.plugin.settings.defaultPovCharacter || '';
        povSelect.addEventListener('change',  () => runAsyncCallback(async () => {
            this.plugin.settings.defaultPovCharacter = povSelect.value;
            await this.plugin.saveSettings();
        }));

        new Setting(displayBody)
            .setName('Statistics view')
            .setDesc('Use the redesigned statistics layout or keep the original renderer')
            .addDropdown(dropdown => dropdown
                .addOption('redesigned', 'Redesigned')
                .addOption('original', 'Original')
                .setValue(this.plugin.settings.statsViewMode)
                .onChange(async value => {
                    this.plugin.settings.statsViewMode = value === 'original' ? 'original' : 'redesigned';
                    await this.plugin.saveSettings();
                    this.plugin.refreshOpenViews();
                }));

        const focusDetails = displayBody.createEl('details', { cls: 'story-line-color-section' });
        focusDetails.createEl('summary', { text: 'Focus mode settings' });
        const focusBody = focusDetails.createDiv();
        applyStaticStyleClasses(focusBody, [{ property: "padding", className: "sl-generated-style-padding-12px-16px" }]);

        const focusDesc = focusBody.createDiv({ cls: 'setting-item-description' });
        applyStaticStyleClasses(focusDesc, [{ property: "margin-bottom", className: "sl-generated-style-margin-bottom-16px" }]);
        focusDesc.setText('Control how the UI changes when focus mode is enabled in manuscript view.');

        new Setting(focusBody)
            .setName('Dim surrounding text')
            .setDesc('Keep the current paragraph at full opacity in focus mode')
            .addToggle(toggle => toggle
                .setValue(this.plugin.settings.focusDimText)
                .onChange(async value => {
                    this.plugin.settings.focusDimText = value;
                    await this.plugin.saveSettings();
                    this.plugin.refreshOpenViews();
                }));

        const createFocusSlider = (
            parent: HTMLElement,
            label: string,
            desc: string,
            value: number,
            min: number,
            max: number,
            step: number,
            unit: string,
            onChange: (v: number) => void,
        ) => {
            const row = parent.createDiv();
            applyStaticStyleClasses(row, [{ property: "display", className: "sl-generated-style-display-flex" }, { property: "align-items", className: "sl-generated-style-align-items-center" }, { property: "gap", className: "sl-generated-style-gap-8px" }, { property: "margin-bottom", className: "sl-generated-style-margin-bottom-6px" }]);

            const lbl = row.createSpan();
            applyStaticStyleClasses(lbl, [{ property: "font-size", className: "sl-generated-style-font-size-12px" }, { property: "min-width", className: "sl-generated-style-min-width-90px" }]);
            lbl.textContent = label;
            lbl.title = desc;

            const slider = row.createEl('input', {
                type: 'range',
                attr: { min: String(min), max: String(max), step: String(step) },
            });
            slider.value = String(value);
            applyStaticStyleClasses(slider, [{ property: "flex", className: "sl-generated-style-flex-1" }]);

            const valEl = row.createSpan();
            applyStaticStyleClasses(valEl, [{ property: "font-size", className: "sl-generated-style-font-size-11px" }, { property: "min-width", className: "sl-generated-style-min-width-36px" }, { property: "text-align", className: "sl-generated-style-text-align-right" }]);
            valEl.textContent = `${value}${unit}`;

            let debounceTimer: number | null = null;
            slider.addEventListener('input', () => {
                const v = Number.parseFloat(slider.value);
                valEl.textContent = `${v}${unit}`;
                onChange(v);
                if (debounceTimer) window.clearTimeout(debounceTimer);
                debounceTimer = window.setTimeout(() => {
                    this.plugin.saveSettings();
                    this.plugin.refreshOpenViews();
                }, 300);
            });
        };

        // ── Environment group ──

        createFocusSlider(
            focusBody, 'Darken',
            'Darken the entire Obsidian UI (higher = darker overlay)',
            this.plugin.settings.focusDarkenAmount,
            0, 100, 5, '%',
            (v) => { this.plugin.settings.focusDarkenAmount = v; },
        );

        createFocusSlider(
            focusBody, 'Blur',
            'Blur everything outside the active text area (px)',
            this.plugin.settings.focusBlurAmount,
            0, 20, 1, 'px',
            (v) => { this.plugin.settings.focusBlurAmount = v; },
        );

        createFocusSlider(
            focusBody, 'Text opacity',
            'Opacity of paragraphs outside the current selection',
            this.plugin.settings.focusTextOpacity,
            10, 90, 5, '%',
            (v) => { this.plugin.settings.focusTextOpacity = v; },
        );

        // Reset
        const focusResetRow = focusBody.createDiv();
        applyStaticStyleClasses(focusResetRow, [{ property: "margin-top", className: "sl-generated-style-margin-top-8px" }]);
        const focusResetBtn = focusResetRow.createEl('button', { text: 'Reset to defaults' });
        applyStaticStyleClasses(focusResetBtn, [{ property: "font-size", className: "sl-generated-style-font-size-11px" }, { property: "padding", className: "sl-generated-style-padding-2px-10px" }]);
        focusResetBtn.addEventListener('click',  () => runAsyncCallback(async () => {
            this.plugin.settings.focusDarkenAmount = 40;
            this.plugin.settings.focusBlurAmount = 1;
            this.plugin.settings.focusDimText = false;
            this.plugin.settings.focusTextOpacity = 35;
            await this.plugin.saveSettings();
            this.plugin.refreshOpenViews();
            this.refreshSettingsView();
        }));

        // ── Timeline Drag-Scroll Settings (collapsible) ──
        const tlDetails = writingBody.createEl('details', { cls: 'story-line-timeline-scroll-section' });
        tlDetails.createEl('summary', { text: 'Timeline drag-scroll' });
        const tlBody = tlDetails.createDiv();
        applyStaticStyleClasses(tlBody, [{ property: "padding", className: "sl-generated-style-padding-8px-0" }]);

        new Setting(tlBody)
            .setName('Scroll speed')
            .setDesc('Pixels scrolled per animation frame while dragging near the edge (1–30).')
            .addSlider(slider => slider
                .setLimits(1, 30, 1)
                .setValue(this.plugin.settings.timelineDragScrollSpeed)
                .onChange(async (value) => {
                    this.plugin.settings.timelineDragScrollSpeed = value;
                    await this.plugin.saveSettings();
                })
            );

        new Setting(tlBody)
            .setName('Scroll zone')
            .setDesc('Pixel distance from the viewport edge where drag-scrolling activates (20–200).')
            .addSlider(slider => slider
                .setLimits(20, 200, 10)
                .setValue(this.plugin.settings.timelineDragScrollZone)
                .onChange(async (value) => {
                    this.plugin.settings.timelineDragScrollZone = value;
                    await this.plugin.saveSettings();
                })
            );

        const colorsBody = createSettingsSection('Colors');

        // --- Tag / Plotline Colors (collapsible) ---
        const colorDetails = colorsBody.createEl('details', { cls: 'story-line-color-section' });
        colorDetails.createEl('summary', { text: 'Plotline color scheme' });

        const colorBody = colorDetails.createDiv();
        applyStaticStyleClasses(colorBody, [{ property: "padding", className: "sl-generated-style-padding-8px-0" }]);

        // Per-project colour override toggle
        const projName = this.plugin.sceneManager?.activeProject?.title;
        if (projName) {
            new Setting(colorBody)
                .setName('Use project-specific colors')
                .setDesc(`Save color settings into "${projName}" instead of using the global defaults.`)
                .addToggle(toggle => toggle
                    .setValue(this.plugin.settings.useProjectColors)
                    .onChange(async (value) => {
                        this.plugin.settings.useProjectColors = value;
                        if (!value) {
                            // Turning OFF: restore global colour defaults,
                            // then remove projectColors from plotlines.json
                            const g = (this.plugin as unknown as { _globalColorDefaults: Partial<SceneCardsSettings> })._globalColorDefaults;
                            if (g && Object.keys(g).length > 0) {
                                if (g.colorScheme !== undefined) this.plugin.settings.colorScheme = g.colorScheme;
                                if (g.plotlineHue !== undefined) this.plugin.settings.plotlineHue = g.plotlineHue;
                                if (g.plotlineSaturation !== undefined) this.plugin.settings.plotlineSaturation = g.plotlineSaturation;
                                if (g.plotlineLightness !== undefined) this.plugin.settings.plotlineLightness = g.plotlineLightness;
                                if (g.stickyNoteTheme !== undefined) this.plugin.settings.stickyNoteTheme = g.stickyNoteTheme;
                                if (g.stickyNoteHue !== undefined) this.plugin.settings.stickyNoteHue = g.stickyNoteHue;
                                if (g.stickyNoteSaturation !== undefined) this.plugin.settings.stickyNoteSaturation = g.stickyNoteSaturation;
                                if (g.stickyNoteLightness !== undefined) this.plugin.settings.stickyNoteLightness = g.stickyNoteLightness;
                                this.plugin.settings.stickyNoteOverrides = { ...(g.stickyNoteOverrides || {}) };
                                if (g.stickyNoteFontColorLight !== undefined) this.plugin.settings.stickyNoteFontColorLight = g.stickyNoteFontColorLight;
                                if (g.stickyNoteFontColorDark !== undefined) this.plugin.settings.stickyNoteFontColorDark = g.stickyNoteFontColorDark;
                            }
                        }
                        await this.plugin.saveSettings();
                        this.plugin.refreshOpenViews();
                        this.refreshSettingsView(); // re-render to update swatch previews
                    }));
        }

        // Compact scheme picker: grouped radio-style cards
        const schemeContainer = colorBody.createDiv();

        const SCHEME_GROUPS: { label: string; schemes: ColorScheme[] }[] = [
            { label: 'Catppuccin', schemes: ['latte', 'frappe', 'macchiato', 'mocha'] },
            { label: 'Moods', schemes: ['spring', 'morning', 'summer', 'dusk', 'midnight', 'autumn', 'ocean', 'forest', 'sunset', 'arctic', 'vintage', 'neon'] },
            { label: '', schemes: ['custom'] },
        ];

        const renderSchemePicker = () => {
            schemeContainer.empty();
            const current = this.plugin.settings.colorScheme;

            for (const group of SCHEME_GROUPS) {
                if (group.label) {
                    const groupLabel = schemeContainer.createDiv();
                    applyStaticStyleClasses(groupLabel, [{ property: "font-size", className: "sl-generated-style-font-size-11px" }, { property: "font-weight", className: "sl-generated-style-font-weight-600" }, { property: "color", className: "sl-generated-style-color-var-text-muted" }, { property: "text-transform", className: "sl-generated-style-text-transform-uppercase" }, { property: "letter-spacing", className: "sl-generated-style-letter-spacing-0-05em" }, { property: "margin-top", className: "sl-generated-style-margin-top-10px" }, { property: "margin-bottom", className: "sl-generated-style-margin-bottom-6px" }]);
                    groupLabel.textContent = group.label;
                }

                const schemeRow = schemeContainer.createDiv();
                applyStaticStyleClasses(schemeRow, [{ property: "display", className: "sl-generated-style-display-flex" }, { property: "gap", className: "sl-generated-style-gap-8px" }, { property: "flex-wrap", className: "sl-generated-style-flex-wrap-wrap" }, { property: "margin-bottom", className: "sl-generated-style-margin-bottom-8px" }]);

                for (const scheme of group.schemes) {
                    const label = COLOR_SCHEME_LABELS[scheme];
                    const hintText = COLOR_SCHEME_HINTS[scheme];
                    const palette = getSchemeColors(scheme);

                    const card = schemeRow.createDiv();
                    applyStaticStyleClasses(card, [{ property: "cursor", className: "sl-generated-style-cursor-pointer" }, { property: "padding", className: "sl-generated-style-padding-6px-10px" }, { property: "border-radius", className: "sl-generated-style-border-radius-8px" }]);
                    applyStaticStyleClasses(card, [], { border: scheme === current
                        ? '2px solid var(--interactive-accent)'
                        : '2px solid var(--background-modifier-border)' });
                    applyStaticStyleClasses(card, [], { background: scheme === current
                        ? 'var(--background-modifier-hover)'
                        : 'transparent' });
                    applyStaticStyleClasses(card, [{ property: "min-width", className: "sl-generated-style-min-width-100px" }, { property: "text-align", className: "sl-generated-style-text-align-center" }, { property: "transition", className: "sl-generated-style-transition-border-color-0-15s" }]);

                    // Label
                    const nameEl = card.createDiv();
                    applyStaticStyleClasses(nameEl, [{ property: "font-size", className: "sl-generated-style-font-size-11px" }, { property: "font-weight", className: "sl-generated-style-font-weight-600" }, { property: "margin-bottom", className: "sl-generated-style-margin-bottom-4px" }]);
                    nameEl.textContent = label;

                    // Mood hint
                    const hint = card.createDiv();
                    applyStaticStyleClasses(hint, [{ property: "font-size", className: "sl-generated-style-font-size-9px" }, { property: "color", className: "sl-generated-style-color-var-text-faint" }, { property: "margin-bottom", className: "sl-generated-style-margin-bottom-4px" }]);
                    hint.textContent = hintText;

                    // Swatches
                    if (palette) {
                        const swatchRow = card.createDiv();
                        applyStaticStyleClasses(swatchRow, [{ property: "display", className: "sl-generated-style-display-flex" }, { property: "gap", className: "sl-generated-style-gap-2px" }, { property: "justify-content", className: "sl-generated-style-justify-content-center" }, { property: "flex-wrap", className: "sl-generated-style-flex-wrap-wrap" }]);
                        for (let i = 0; i < Math.min(7, palette.length); i++) {
                            const dot = swatchRow.createDiv();
                            applyStaticStyleClasses(dot, [{ property: "width", className: "sl-generated-style-width-10px" }, { property: "height", className: "sl-generated-style-height-10px" }, { property: "border-radius", className: "sl-generated-style-border-radius-50" }], { background: palette[i] });
                        }
                    } else {
                        const iconEl = card.createDiv();
                        applyStaticStyleClasses(iconEl, [{ property: "display", className: "sl-generated-style-display-flex" }, { property: "justify-content", className: "sl-generated-style-justify-content-center" }]);
                        obsidian.setIcon(iconEl, 'palette');
                        applyStaticStyleClasses(iconEl, [{ property: "color", className: "sl-generated-style-color-var-text-muted" }]);
                    }

                    card.addEventListener('click',  () => runAsyncCallback(async () => {
                        this.plugin.settings.colorScheme = scheme;
                        await this.plugin.saveSettings();
                        renderSchemePicker();
                        this.plugin.refreshOpenViews();
                    }));
                }
            }
        };

        renderSchemePicker();

        // Help text
        const helpText = colorBody.createEl('p', {
            cls: 'setting-item-description',
        });
        applyStaticStyleClasses(helpText, [{ property: "margin-top", className: "sl-generated-style-margin-top-8px" }]);
        helpText.textContent = 'Colors are auto-assigned to plotline tags. To override a specific tag color, use the color picker in the plotlines view.';

        const colorViews = colorBody.createEl('details', { cls: 'story-line-color-section' });
        colorViews.createEl('summary', { text: 'Transfer plotline colors to' });
        const colorViewOptions: { key: PlotlineColorView; label: string }[] = [
            { key: 'plotgrid', label: 'Plot Grid' },
            { key: 'timeline', label: 'Timeline' },
            { key: 'inspector', label: 'Inspector' },
            { key: 'filters', label: 'Filters' },
            { key: 'navigator', label: 'Story Navigator' },
        ];
        for (const option of colorViewOptions) {
            new Setting(colorViews)
                .setName(option.label)
                .addToggle(toggle => toggle
                    .setValue(this.plugin.settings.plotlineColorViews?.[option.key] ?? false)
                    .onChange(async value => {
                        this.plugin.settings.plotlineColorViews ??= {};
                        this.plugin.settings.plotlineColorViews[option.key] = value;
                        await this.plugin.saveSettings();
                        this.plugin.refreshOpenViews();
                    }));
        }

        // ── Plotline HSL sliders ──
        const plotSliderLabel = colorBody.createDiv();
        applyStaticStyleClasses(plotSliderLabel, [{ property: "font-size", className: "sl-generated-style-font-size-11px" }, { property: "font-weight", className: "sl-generated-style-font-weight-600" }, { property: "color", className: "sl-generated-style-color-var-text-muted" }, { property: "text-transform", className: "sl-generated-style-text-transform-uppercase" }, { property: "letter-spacing", className: "sl-generated-style-letter-spacing-0-05em" }, { property: "margin-top", className: "sl-generated-style-margin-top-12px" }, { property: "margin-bottom", className: "sl-generated-style-margin-bottom-6px" }]);
        plotSliderLabel.textContent = 'Global adjustments';

        // Preview swatch row
        const plotPreviewRow = colorBody.createDiv();
        applyStaticStyleClasses(plotPreviewRow, [{ property: "display", className: "sl-generated-style-display-flex" }, { property: "gap", className: "sl-generated-style-gap-4px" }, { property: "flex-wrap", className: "sl-generated-style-flex-wrap-wrap" }, { property: "margin-bottom", className: "sl-generated-style-margin-bottom-8px" }]);

        const updatePlotPreview = () => {
            plotPreviewRow.empty();
            const palette = getSchemeColors(this.plugin.settings.colorScheme);
            if (!palette) return;
            const adj = getPlotlineHSL(this.plugin.settings);
            const hasAdj = adj.hue !== 0 || adj.sat !== 0 || adj.light !== 0;
            for (let ci = 0; ci < Math.min(palette.length, 14); ci++) {
                const col = hasAdj ? adjustHSL(palette[ci], adj.hue, adj.sat, adj.light) : palette[ci];
                const dot = plotPreviewRow.createDiv();
                applyStaticStyleClasses(dot, [{ property: "width", className: "sl-generated-style-width-20px" }, { property: "height", className: "sl-generated-style-height-20px" }, { property: "border-radius", className: "sl-generated-style-border-radius-4px" }, { property: "border", className: "sl-generated-style-border-1px-solid-var-background-modifier-border" }], { background: col });
            }
        };
        updatePlotPreview();

        const createPlotSlider = (
            label: string,
            value: number,
            min: number,
            max: number,
            onChange: (v: number) => void,
        ) => {
            const row = colorBody.createDiv();
            applyStaticStyleClasses(row, [{ property: "display", className: "sl-generated-style-display-flex" }, { property: "align-items", className: "sl-generated-style-align-items-center" }, { property: "gap", className: "sl-generated-style-gap-8px" }, { property: "margin-bottom", className: "sl-generated-style-margin-bottom-6px" }]);

            const lbl = row.createSpan();
            applyStaticStyleClasses(lbl, [{ property: "font-size", className: "sl-generated-style-font-size-12px" }, { property: "min-width", className: "sl-generated-style-min-width-75px" }]);
            lbl.textContent = label;

            const slider = row.createEl('input', {
                type: 'range',
                attr: { min: String(min), max: String(max), step: '1' },
            });
            slider.value = String(value);
            applyStaticStyleClasses(slider, [{ property: "flex", className: "sl-generated-style-flex-1" }]);

            const valEl = row.createSpan();
            applyStaticStyleClasses(valEl, [{ property: "font-size", className: "sl-generated-style-font-size-11px" }, { property: "min-width", className: "sl-generated-style-min-width-30px" }, { property: "text-align", className: "sl-generated-style-text-align-right" }]);
            valEl.textContent = String(value);

            let debounceTimer: number | null = null;
            slider.addEventListener('input', () => {
                const v = Number.parseInt(slider.value, 10);
                valEl.textContent = String(v);
                onChange(v);
                updatePlotPreview();
                if (debounceTimer) window.clearTimeout(debounceTimer);
                debounceTimer = window.setTimeout(() => {
                    this.plugin.saveSettings();
                    this.plugin.refreshOpenViews();
                }, 300);
            });
        };

        const ps = this.plugin.settings;
        createPlotSlider('Hue shift', ps.plotlineHue, -30, 30, (v) => { ps.plotlineHue = v; });
        createPlotSlider('Saturation', ps.plotlineSaturation, -50, 50, (v) => { ps.plotlineSaturation = v; });
        createPlotSlider('Lightness', ps.plotlineLightness, -30, 30, (v) => { ps.plotlineLightness = v; });

        const plotResetRow = colorBody.createDiv();
        applyStaticStyleClasses(plotResetRow, [{ property: "margin-bottom", className: "sl-generated-style-margin-bottom-12px" }]);
        const plotResetBtn = plotResetRow.createEl('button', { text: 'Reset adjustments' });
        applyStaticStyleClasses(plotResetBtn, [{ property: "font-size", className: "sl-generated-style-font-size-11px" }, { property: "padding", className: "sl-generated-style-padding-2px-10px" }]);
        plotResetBtn.addEventListener('click',  () => runAsyncCallback(async () => {
            ps.plotlineHue = 0;
            ps.plotlineSaturation = 0;
            ps.plotlineLightness = 0;
            await this.plugin.saveSettings();
            this.plugin.refreshOpenViews();
            this.refreshSettingsView();
        }));

        // Per-tag overrides summary (compact — only show if there ARE overrides)
        const overrides = Object.entries(this.plugin.settings.tagColors || {});
        if (overrides.length > 0) {
            const overrideSection = colorBody.createDiv();
            applyStaticStyleClasses(overrideSection, [{ property: "margin-top", className: "sl-generated-style-margin-top-10px" }]);
            const overrideHeader = overrideSection.createDiv();
            applyStaticStyleClasses(overrideHeader, [{ property: "display", className: "sl-generated-style-display-flex" }, { property: "align-items", className: "sl-generated-style-align-items-center" }, { property: "gap", className: "sl-generated-style-gap-8px" }, { property: "margin-bottom", className: "sl-generated-style-margin-bottom-6px" }]);
            overrideHeader.createSpan({ text: 'Custom overrides', cls: 'setting-item-name' });

            const clearBtn = overrideHeader.createEl('button', { text: 'Clear all' });
            applyStaticStyleClasses(clearBtn, [{ property: "font-size", className: "sl-generated-style-font-size-11px" }, { property: "padding", className: "sl-generated-style-padding-2px-8px" }]);
            clearBtn.addEventListener('click',  () => runAsyncCallback(async () => {
                this.plugin.settings.tagColors = {};
                await this.plugin.saveSettings();
                overrideSection.remove();
                this.plugin.refreshOpenViews();
            }));

            const chipRow = overrideSection.createDiv();
            applyStaticStyleClasses(chipRow, [{ property: "display", className: "sl-generated-style-display-flex" }, { property: "gap", className: "sl-generated-style-gap-4px" }, { property: "flex-wrap", className: "sl-generated-style-flex-wrap-wrap" }]);
            for (const [tag, color] of overrides) {
                const chip = chipRow.createSpan();
                applyStaticStyleClasses(chip, [{ property: "padding", className: "sl-generated-style-padding-2px-8px" }, { property: "border-radius", className: "sl-generated-style-border-radius-10px" }, { property: "font-size", className: "sl-generated-style-font-size-11px" }, { property: "cursor", className: "sl-generated-style-cursor-pointer" }], { background: color, color: contrastTextColor(color) });
                chip.textContent = tag;
                chip.setAttribute('title', `${tag}: ${color} — click to remove`);
                chip.addEventListener('click',  () => runAsyncCallback(async () => {
                    delete this.plugin.settings.tagColors[tag];
                    await this.plugin.saveSettings();
                    chip.remove();
                    this.plugin.refreshOpenViews();
                }));
            }
        }

        // --- Sticky Note Colors (collapsible) ---
        const noteColorDetails = colorsBody.createEl('details', { cls: 'story-line-color-section' });
        noteColorDetails.createEl('summary', { text: 'Sticky note colors' });
        const noteColorBody = noteColorDetails.createDiv();
        applyStaticStyleClasses(noteColorBody, [{ property: "padding", className: "sl-generated-style-padding-8px-0" }]);
        this.renderStickyNoteSettings(noteColorBody);

        const projectBody = createSettingsSection('Projects & series');

        const activeProject = this.plugin.sceneManager.activeProject;

        new Setting(projectBody)
            .setName('Rename book')
            .setDesc(activeProject ? `Current: "${activeProject.title}"` : 'No active project')
            .addButton(btn => btn
                .setButtonText('Rename…')
                .setDisabled(!activeProject)
                .onClick(() => {
                    (this.plugin.app as unknown as { commands: { executeCommandById: (id: string) => void } }).commands.executeCommandById('storyline:rename-project');
                }));

        new Setting(projectBody)
            .setName('Create series from this book')
            .setDesc(activeProject?.seriesId || activeProject?.seriesUuid ? 'This book already belongs to a series.' : 'Wrap the current book in a new series.')
            .addButton(btn => btn
                .setButtonText('Create series???')
                .setDisabled(!activeProject || !!activeProject.seriesId || !!activeProject.seriesUuid)
                .onClick(() => {
                    (this.plugin.app as unknown as { commands: { executeCommandById: (id: string) => void } }).commands.executeCommandById('storyline:create-series');
                }));

        new Setting(projectBody)
            .setName('Manage series')
            .setDesc('View, rename, and reorder books in your series.')
            .addButton(btn => btn
                .setButtonText('Manage series???')
                .onClick(() => {
                    (this.plugin as unknown as { openSeriesManagementModal: () => void }).openSeriesManagementModal();
                }));

        const templatesBody = createSettingsSection('Templates & fields');
        new Setting(templatesBody).setName('Scene templates').setHeading();
        templatesBody.createEl('p', {
            text: 'Custom templates pre-fill fields and body text when creating new scenes. Built-in templates are always available.',
            cls: 'setting-item-description',
        });

        const templateListEl = templatesBody.createDiv('story-line-template-list');
        this.renderTemplateList(templateListEl);

        new Setting(templatesBody)
            .addButton(btn => btn
                .setButtonText('Add template')
                .setCta()
                .onClick(() => {
                    const blank: SceneTemplate = { name: '', description: '', defaultFields: {}, bodyTemplate: '' };
                    new TemplateEditorModal(this.app, blank,  (tpl) => runAsyncCallback(async () => {
                        this.plugin.settings.sceneTemplates.push(tpl);
                        await this.plugin.saveSettings();
                        this.renderTemplateList(templateListEl);
                    })).open();
                }));

        new Setting(templatesBody).setName('Custom scene fields').setHeading();
        templatesBody.createEl('p', {
            text: 'Define your own metadata fields that appear on every scene???s inspector. Useful for story grid functions, truby aspects, beat-sheet labels, genre conventions, and any other scene tagging your method requires. Dropdown and multi-select fields can also be used to filter and group scenes on the board.',
            cls: 'setting-item-description',
        });

        const sceneFieldListEl = templatesBody.createDiv('story-line-scene-fields-list');
        this.renderSceneCustomFieldList(sceneFieldListEl);

        new Setting(templatesBody)
            .addButton(btn => btn
                .setButtonText('Add scene field')
                .setCta()
                .onClick(() => {
                    if (!this.plugin.fieldTemplates) return;
                    const modal = new AddFieldModal(
                        this.app,
                        'Scene',
                        null,
                         (template) => runAsyncCallback(async () => {
                            template.category = 'scene';
                            await this.plugin.fieldTemplates.add(template);
                            this.renderSceneCustomFieldList(sceneFieldListEl);
                        }),
                        undefined,
                        ['Scene'],
                    );
                    modal.open();
                }));

        const exportBody = createSettingsSection('Export & import');

        new Setting(exportBody)
            .setName('Scene separator')
            .setDesc('Separator used between scenes in manuscript exports (Markdown, word, PDF, and HTML).')
            .addDropdown(dropdown => dropdown
                .addOptions({
                    'blank': 'Blank Line',
                    'asterisks': '* * *',
                    'custom': 'Custom Separator',
                })
                .setValue(this.plugin.settings.exportSceneSeparatorType ?? 'blank')
                .onChange(async (value) => {
                    this.plugin.settings.exportSceneSeparatorType = value as 'blank' | 'asterisks' | 'custom';
                    await this.plugin.saveSettings();
                    this.refreshSettingsView();
                }));

        if (this.plugin.settings.exportSceneSeparatorType === 'custom') {
            new Setting(exportBody)
                .setName('Custom separator')
                .setDesc('Enter any UTF-8 character or text to use as a scene separator.')
                .addText(text => text
                    .setPlaceholder('E.g. ~ ~ ~')
                    .setValue(this.plugin.settings.exportSceneSeparatorCustom ?? '')
                    .onChange(async (value) => {
                        this.plugin.settings.exportSceneSeparatorCustom = value;
                        await this.plugin.saveSettings();
                    }));
        }

        // --- DOCX Export Settings (collapsible) ---
        this.renderDocxSettings(exportBody);

        // --- PDF Export Settings (collapsible) ---
        this.renderPdfSettings(exportBody);

        // --- Import (desktop-only) ---
        this.renderImportSettings(exportBody);

        const advancedBody = createSettingsSection('Advanced');

        new Setting(advancedBody)
            .setName('Enable plot hole detection')
            .setDesc('Show warnings for potential plot holes')
            .addToggle(toggle => toggle
                .setValue(this.plugin.settings.enablePlotHoleDetection)
                .onChange(async (value) => {
                    this.plugin.settings.enablePlotHoleDetection = value;
                    await this.plugin.saveSettings();
                }));

        new Setting(advancedBody)
            .setName('Show warnings')
            .setDesc('Display warning notifications')
            .addToggle(toggle => toggle
                .setValue(this.plugin.settings.showWarnings)
                .onChange(async (value) => {
                    this.plugin.settings.showWarnings = value;
                    await this.plugin.saveSettings();
                }));

        // --- Extra source folders (collapsible, experimental) ---
        const extraDetails = advancedBody.createEl('details', { cls: 'story-line-color-section' });
        extraDetails.createEl('summary', { text: 'Additional source folders (experimental)' });
        const extraBody = extraDetails.createDiv();
        applyStaticStyleClasses(extraBody, [{ property: "padding", className: "sl-generated-style-padding-8px-0" }]);

        const extraWarn = extraBody.createDiv({ cls: 'setting-item-description' });
        applyStaticStyleClasses(extraWarn, [{ property: "color", className: "sl-generated-style-color-var-text-warning-orange" }, { property: "margin-bottom", className: "sl-generated-style-margin-bottom-12px" }]);
        extraWarn.setText('⚠ Experimental — back up your files before linking external folders. Files in linked folders may be modified when you edit entities in StoryLine.');

        const extraDesc = extraBody.createDiv({ cls: 'setting-item-description' });
        applyStaticStyleClasses(extraDesc, [{ property: "margin-bottom", className: "sl-generated-style-margin-bottom-12px" }]);
        extraDesc.setText('Point StoryLine to any folder in your vault. All .md files inside will be scanned and automatically sorted by their frontmatter type: field.');

        // Render the current list of folders
        const listContainer = extraBody.createDiv();
        const renderFolderList = () => {
            listContainer.empty();
            const folders = this.plugin.settings.extraFolders || [];
            for (let i = 0; i < folders.length; i++) {
                const row = listContainer.createDiv();
                applyStaticStyleClasses(row, [{ property: "display", className: "sl-generated-style-display-flex" }, { property: "align-items", className: "sl-generated-style-align-items-center" }, { property: "gap", className: "sl-generated-style-gap-6px" }, { property: "margin-bottom", className: "sl-generated-style-margin-bottom-4px" }]);

                const label = row.createSpan({ text: folders[i] });
                applyStaticStyleClasses(label, [{ property: "flex", className: "sl-generated-style-flex-1" }, { property: "font-family", className: "sl-generated-style-font-family-var-font-monospace" }, { property: "font-size", className: "sl-generated-style-font-size-12px" }]);

                const removeBtn = row.createEl('button', { text: '×', cls: 'clickable-icon' });
                applyStaticStyleClasses(removeBtn, [{ property: "color", className: "sl-generated-style-color-var-text-error" }, { property: "font-size", className: "sl-generated-style-font-size-16px" }]);
                removeBtn.addEventListener('click',  () => runAsyncCallback(async () => {
                    this.plugin.settings.extraFolders.splice(i, 1);
                    await this.plugin.saveSettings();
                    // Refresh views so entries from the removed folder clear.
                    try {
                        await this.plugin.refreshOpenViews();
                    } catch {
                        // best-effort
                    }
                    renderFolderList();
                }));
            }
        };
        renderFolderList();

        // Add-folder row with folder suggest
        const addRow = extraBody.createDiv();
        applyStaticStyleClasses(addRow, [{ property: "display", className: "sl-generated-style-display-flex" }, { property: "align-items", className: "sl-generated-style-align-items-center" }, { property: "gap", className: "sl-generated-style-gap-6px" }, { property: "margin-top", className: "sl-generated-style-margin-top-8px" }]);

        const folderInput = addRow.createEl('input', { type: 'text', placeholder: 'Type or browse for a folder...' });
        applyStaticStyleClasses(folderInput, [{ property: "flex", className: "sl-generated-style-flex-1" }]);
        folderInput.addClass('sl-folder-suggest-input');

        // Attach folder autocomplete
        new FolderSuggest(this.app, folderInput);

        const addBtn = addRow.createEl('button', { text: 'Add', cls: 'mod-cta' });
        applyStaticStyleClasses(addBtn, [{ property: "flex-shrink", className: "sl-generated-style-flex-shrink-0" }]);
        addBtn.addEventListener('click',  () => runAsyncCallback(async () => {
            const raw = folderInput.value.trim();
            if (!raw) return;
            // Convert absolute OS paths (e.g. "C:/Users/.../Folder" on
            // Windows or "/Users/.../Folder" on macOS) to vault-relative
            // paths that the vault adapter understands, then normalise.
            const val = this.plugin.toVaultRelativePath(raw);
            if (!val) return;
            if (!this.plugin.settings.extraFolders) this.plugin.settings.extraFolders = [];
            if (!this.plugin.settings.extraFolders.includes(val)) {
                this.plugin.settings.extraFolders.push(val);
                await this.plugin.saveSettings();
                // Force an immediate re-scan + view refresh so newly linked
                // folders appear without requiring a project switch or reload.
                try {
                    await this.plugin.refreshOpenViews();
                } catch {
                    // refreshOpenViews is best-effort; ignore failures.
                }
            }
            folderInput.value = '';
            renderFolderList();
        }));

        const sectionOrder = [
            'Projects & series',
            'Writing',
            'Display & navigation',
            'Colors',
            'Templates & fields',
            'Locations',
            'Export & import',
            'General',
            'Advanced',
        ];
        const sections = Array.from(containerEl.querySelectorAll<HTMLElement>('.story-line-settings-section'));
        for (const title of sectionOrder) {
            const section = sections.find(item => item.querySelector('summary')?.textContent === title);
            if (section) containerEl.appendChild(section);
        }
    }

    /** Render the tag-color assignment list with color pickers */
    private renderTagColorList(container: HTMLElement): void {
        container.empty();
        const tagColors = this.plugin.settings.tagColors || {};
        const scheme = this.plugin.settings.colorScheme;
        const isCustom = scheme === 'custom';

        // Gather all known tags from the scene index
        let allTags: string[] = [];
        try {
            allTags = this.plugin.sceneManager?.queryService.getAllTags() || [];
        } catch { /* scene manager may not be ready yet */ }

        // Merge in any tags that already have a persisted color but no longer appear in scenes
        const extraTags = Object.keys(tagColors).filter(t => !allTags.includes(t));
        const combinedTags = [...allTags, ...extraTags].sort();

        if (combinedTags.length === 0) {
            container.createEl('p', {
                text: 'No tags found. Create scenes with tags to assign colors here.',
                cls: 'setting-item-description',
            });
            return;
        }

        if (!isCustom) {
            container.createEl('p', {
                text: 'Colors are auto-assigned from the selected scheme. Use the color picker to override individual tags.',
                cls: 'setting-item-description',
            });
        }

        for (let ti = 0; ti < combinedTags.length; ti++) {
            const tag = combinedTags[ti];
            const customColor = tagColors[tag] || '';
            const schemeColor = resolveTagColor(tag, ti, scheme, {}, getPlotlineHSL(this.plugin.settings));
            const effectiveColor = customColor || schemeColor;
            const isOverridden = !!customColor;

            const s = new Setting(container);
            
            // Color swatch before the name
            const nameEl = s.nameEl;
            const swatch = nameEl.createSpan();
            applyStaticStyleClasses(swatch, [{ property: "display", className: "sl-generated-style-display-inline-block" }, { property: "width", className: "sl-generated-style-width-14px" }, { property: "height", className: "sl-generated-style-height-14px" }, { property: "border-radius", className: "sl-generated-style-border-radius-4px" }, { property: "margin-right", className: "sl-generated-style-margin-right-8px" }, { property: "vertical-align", className: "sl-generated-style-vertical-align-middle" }, { property: "border", className: "sl-generated-style-border-1px-solid-var-background-modifier-border" }], { background: effectiveColor });
            nameEl.createSpan({ text: tag });

            if (isOverridden) {
                s.setDesc(`Custom: ${customColor}`);
            } else if (!isCustom) {
                s.setDesc(`Scheme: ${schemeColor}`);
            } else {
                s.setDesc('No color assigned');
            }

            // Color picker for override
            s.addColorPicker(picker => {
                picker.setValue(customColor || effectiveColor);
                picker.onChange(async (value) => {
                    this.plugin.settings.tagColors[tag] = value;
                    s.setDesc(`Custom: ${value}`);
                    applyStaticStyleClasses(swatch, [], { background: value });
                    await this.plugin.saveSettings();
                    this.plugin.refreshOpenViews();
                });
            });

            // Reset button
            s.addExtraButton(btn => btn
                .setIcon('x')
                .setTooltip('Remove custom override')
                .onClick(async () => {
                    delete this.plugin.settings.tagColors[tag];
                    await this.plugin.saveSettings();
                    this.renderTagColorList(container);
                    this.plugin.refreshOpenViews();
                }));
        }
    }

    /**
     * When the sticky-note theme changes, remap any notes whose explicit
     * corkboardNoteColor matches an old preset to the corresponding new preset.
     * Notes with truly custom colours (not matching a preset) are left untouched.
     */
    private async migrateCorkboardNoteColors(
        oldPresets: Array<{ label: string; color: string }>,
        newPresets: Array<{ label: string; color: string }>,
    ): Promise<void> {
        const sm = this.plugin.sceneManager;
        if (!sm) return;
        // Build a map: normalised old hex → new hex (by index)
        const migration = new Map<string, string>();
        const len = Math.min(oldPresets.length, newPresets.length);
        for (let i = 0; i < len; i++) {
            const oldHex = oldPresets[i].color.toUpperCase();
            const newHex = newPresets[i].color.toUpperCase();
            if (oldHex !== newHex) migration.set(oldHex, newHex);
        }
        if (migration.size === 0) return;

        for (const scene of sm.getAllScenes()) {
            if (!scene.corkboardNoteColor) continue;
            const norm = scene.corkboardNoteColor.toUpperCase();
            const replacement = migration.get(norm);
            if (replacement) {
                await sm.updateScene(scene.filePath, { corkboardNoteColor: replacement });
                scene.corkboardNoteColor = replacement;
            }
        }
    }

    /** Render the sticky-note colour settings panel */
    private renderStickyNoteSettings(container: HTMLElement): void {
        // Snapshot of preset colors at the time this panel renders.
        // Used to detect which note colors should be migrated when
        // HSL sliders, per-swatch overrides, or reset/clear are used.
        let presetsSnapshot = resolveStickyNoteColors(this.plugin.settings);

        /** Migrate any notes whose stored color matches an old preset
         *  to the corresponding new preset, then update the snapshot. */
        const migrateAndUpdate = async () => {
            const newPresets = resolveStickyNoteColors(this.plugin.settings);
            await this.migrateCorkboardNoteColors(presetsSnapshot, newPresets);
            presetsSnapshot = newPresets;
        };

        const rerender = () => {
            container.empty();
            this.renderStickyNoteSettings(container);
            this.plugin.refreshOpenViews();
        };

        const settings = this.plugin.settings;

        // ── Theme picker — card grid ──
        const themeLabel = container.createDiv();
        applyStaticStyleClasses(themeLabel, [{ property: "font-size", className: "sl-generated-style-font-size-11px" }, { property: "font-weight", className: "sl-generated-style-font-weight-600" }, { property: "color", className: "sl-generated-style-color-var-text-muted" }, { property: "text-transform", className: "sl-generated-style-text-transform-uppercase" }, { property: "letter-spacing", className: "sl-generated-style-letter-spacing-0-05em" }, { property: "margin-bottom", className: "sl-generated-style-margin-bottom-6px" }]);
        themeLabel.textContent = 'Theme';

        const themeRow = container.createDiv();
        applyStaticStyleClasses(themeRow, [{ property: "display", className: "sl-generated-style-display-flex" }, { property: "gap", className: "sl-generated-style-gap-8px" }, { property: "flex-wrap", className: "sl-generated-style-flex-wrap-wrap" }, { property: "margin-bottom", className: "sl-generated-style-margin-bottom-12px" }]);

        const themeIds: StickyNoteThemeId[] = ['classic', 'pastel', 'warm', 'cool', 'earth', 'vivid'];
        for (const tid of themeIds) {
            const card = themeRow.createDiv();
            applyStaticStyleClasses(card, [{ property: "cursor", className: "sl-generated-style-cursor-pointer" }, { property: "padding", className: "sl-generated-style-padding-6px-10px" }, { property: "border-radius", className: "sl-generated-style-border-radius-8px" }]);
            applyStaticStyleClasses(card, [], { border: tid === settings.stickyNoteTheme
                ? '2px solid var(--interactive-accent)'
                : '2px solid var(--background-modifier-border)' });
            applyStaticStyleClasses(card, [], { background: tid === settings.stickyNoteTheme
                ? 'var(--background-modifier-hover)'
                : 'transparent' });
            applyStaticStyleClasses(card, [{ property: "min-width", className: "sl-generated-style-min-width-90px" }, { property: "text-align", className: "sl-generated-style-text-align-center" }, { property: "transition", className: "sl-generated-style-transition-border-color-0-15s" }]);

            const nameEl = card.createDiv();
            applyStaticStyleClasses(nameEl, [{ property: "font-size", className: "sl-generated-style-font-size-11px" }, { property: "font-weight", className: "sl-generated-style-font-weight-600" }, { property: "margin-bottom", className: "sl-generated-style-margin-bottom-2px" }]);
            nameEl.textContent = STICKY_NOTE_THEME_LABELS[tid];

            const hint = card.createDiv();
            applyStaticStyleClasses(hint, [{ property: "font-size", className: "sl-generated-style-font-size-9px" }, { property: "color", className: "sl-generated-style-color-var-text-faint" }, { property: "margin-bottom", className: "sl-generated-style-margin-bottom-4px" }]);
            hint.textContent = STICKY_NOTE_THEME_HINTS[tid];

            // Mini swatches
            const swatchRow = card.createDiv();
            applyStaticStyleClasses(swatchRow, [{ property: "display", className: "sl-generated-style-display-flex" }, { property: "gap", className: "sl-generated-style-gap-2px" }, { property: "justify-content", className: "sl-generated-style-justify-content-center" }, { property: "flex-wrap", className: "sl-generated-style-flex-wrap-wrap" }]);
            const themeColors = STICKY_NOTE_THEMES[tid];
            for (let i = 0; i < 7; i++) {
                const dot = swatchRow.createDiv();
                applyStaticStyleClasses(dot, [{ property: "width", className: "sl-generated-style-width-10px" }, { property: "height", className: "sl-generated-style-height-10px" }, { property: "border-radius", className: "sl-generated-style-border-radius-50" }], { background: themeColors[i] });
            }

            card.addEventListener('click',  () => runAsyncCallback(async () => {
                // Capture old resolved colors before changing theme
                const oldPresets = resolveStickyNoteColors(settings);
                settings.stickyNoteTheme = tid;
                settings.stickyNoteOverrides = {};
                // Migrate notes whose color matches an old preset to the new equivalent
                const newPresets = resolveStickyNoteColors(settings);
                await this.migrateCorkboardNoteColors(oldPresets, newPresets);
                await this.plugin.saveSettings();
                rerender();
            }));
        }

        // ── Global HSL sliders ──
        const sliderLabel = container.createDiv();
        applyStaticStyleClasses(sliderLabel, [{ property: "font-size", className: "sl-generated-style-font-size-11px" }, { property: "font-weight", className: "sl-generated-style-font-weight-600" }, { property: "color", className: "sl-generated-style-color-var-text-muted" }, { property: "text-transform", className: "sl-generated-style-text-transform-uppercase" }, { property: "letter-spacing", className: "sl-generated-style-letter-spacing-0-05em" }, { property: "margin-top", className: "sl-generated-style-margin-top-8px" }, { property: "margin-bottom", className: "sl-generated-style-margin-bottom-6px" }]);
        sliderLabel.textContent = 'Global adjustments';

        const createSlider = (
            label: string,
            value: number,
            min: number,
            max: number,
            onChange: (v: number) => void,
        ) => {
            const row = container.createDiv();
            applyStaticStyleClasses(row, [{ property: "display", className: "sl-generated-style-display-flex" }, { property: "align-items", className: "sl-generated-style-align-items-center" }, { property: "gap", className: "sl-generated-style-gap-8px" }, { property: "margin-bottom", className: "sl-generated-style-margin-bottom-6px" }]);

            const lbl = row.createSpan();
            applyStaticStyleClasses(lbl, [{ property: "font-size", className: "sl-generated-style-font-size-12px" }, { property: "min-width", className: "sl-generated-style-min-width-75px" }]);
            lbl.textContent = label;

            const slider = row.createEl('input', {
                type: 'range',
                attr: { min: String(min), max: String(max), step: '1' },
            });
            slider.value = String(value);
            applyStaticStyleClasses(slider, [{ property: "flex", className: "sl-generated-style-flex-1" }]);

            const valEl = row.createSpan();
            applyStaticStyleClasses(valEl, [{ property: "font-size", className: "sl-generated-style-font-size-11px" }, { property: "min-width", className: "sl-generated-style-min-width-30px" }, { property: "text-align", className: "sl-generated-style-text-align-right" }]);
            valEl.textContent = String(value);

            let debounceTimer: number | null = null;
            slider.addEventListener('input', () => {
                const v = Number.parseInt(slider.value, 10);
                valEl.textContent = String(v);
                onChange(v);
                // Instant swatch preview
                updateSwatches();
                // Debounce the heavier save + view refresh
                if (debounceTimer) window.clearTimeout(debounceTimer);
                debounceTimer = window.setTimeout( () => runAsyncCallback(async () => {
                    await migrateAndUpdate();
                    await this.plugin.saveSettings();
                    this.plugin.refreshOpenViews();
                }), 300);
            });
        };

        createSlider('Hue shift', settings.stickyNoteHue, -30, 30, (v) => { settings.stickyNoteHue = v; });
        createSlider('Saturation', settings.stickyNoteSaturation, -50, 50, (v) => { settings.stickyNoteSaturation = v; });
        createSlider('Lightness', settings.stickyNoteLightness, -30, 30, (v) => { settings.stickyNoteLightness = v; });

        // ── Issue #205 — custom font colours for sticky-note text ──
        // Two buckets (light/dark backgrounds) so a single global setting
        // stays readable across both bright pastels and dark note colours.
        const fontSectionLabel = container.createDiv();
        applyStaticStyleClasses(fontSectionLabel, [{ property: "font-size", className: "sl-generated-style-font-size-11px" }, { property: "font-weight", className: "sl-generated-style-font-weight-600" }, { property: "color", className: "sl-generated-style-color-var-text-muted" }, { property: "text-transform", className: "sl-generated-style-text-transform-uppercase" }, { property: "letter-spacing", className: "sl-generated-style-letter-spacing-0-05em" }, { property: "margin-top", className: "sl-generated-style-margin-top-8px" }, { property: "margin-bottom", className: "sl-generated-style-margin-bottom-6px" }]);
        fontSectionLabel.textContent = 'Font color';

        const fontHelp = container.createEl('p', { cls: 'setting-item-description' });
        applyStaticStyleClasses(fontHelp, [{ property: "margin-top", className: "sl-generated-style-margin-top-0" }, { property: "margin-bottom", className: "sl-generated-style-margin-bottom-8px" }]);
        fontHelp.textContent = 'Set a dark color for light note backgrounds and a light color for dark note backgrounds. Leave on "auto" to derive the text color from each note\'s background.';

        const createFontRow = (
            label: string,
            value: string | undefined,
            onChange: (v: string) => void,
            onClear: () => void,
        ) => {
            const row = container.createDiv();
            applyStaticStyleClasses(row, [{ property: "display", className: "sl-generated-style-display-flex" }, { property: "align-items", className: "sl-generated-style-align-items-center" }, { property: "gap", className: "sl-generated-style-gap-8px" }, { property: "margin-bottom", className: "sl-generated-style-margin-bottom-6px" }]);
            const lbl = row.createSpan();
            applyStaticStyleClasses(lbl, [{ property: "font-size", className: "sl-generated-style-font-size-12px" }, { property: "min-width", className: "sl-generated-style-min-width-120px" }]);
            lbl.textContent = label;
            const picker = row.createEl('input', { type: 'color' });
            picker.value = value && /^#[0-9a-fA-F]{6}$/.test(value) ? value : '#000000';
            applyStaticStyleClasses(picker, [{ property: "width", className: "sl-generated-style-width-32px" }, { property: "height", className: "sl-generated-style-height-20px" }, { property: "padding", className: "sl-generated-style-padding-0" }, { property: "border", className: "sl-generated-style-border-none" }, { property: "cursor", className: "sl-generated-style-cursor-pointer" }]);
            const hint = row.createSpan();
            applyStaticStyleClasses(hint, [{ property: "font-size", className: "sl-generated-style-font-size-11px" }, { property: "color", className: "sl-generated-style-color-var-text-muted" }]);
            hint.textContent = value ? 'Custom' : 'Auto';
            picker.addEventListener('input',  () => runAsyncCallback(async () => {
                onChange(picker.value.toUpperCase());
                hint.textContent = 'Custom';
                await this.plugin.saveSettings();
                this.plugin.refreshOpenViews();
            }));
            const clearBtn = row.createEl('button', { text: 'Auto' });
            applyStaticStyleClasses(clearBtn, [{ property: "font-size", className: "sl-generated-style-font-size-11px" }, { property: "padding", className: "sl-generated-style-padding-2px-10px" }]);
            clearBtn.addEventListener('click',  () => runAsyncCallback(async () => {
                onClear();
                hint.textContent = 'Auto';
                await this.plugin.saveSettings();
                this.plugin.refreshOpenViews();
            }));
        };

        createFontRow(
            'On light notes',
            settings.stickyNoteFontColorLight,
            (v) => { settings.stickyNoteFontColorLight = v; },
            () => { settings.stickyNoteFontColorLight = ''; },
        );
        createFontRow(
            'On dark notes',
            settings.stickyNoteFontColorDark,
            (v) => { settings.stickyNoteFontColorDark = v; },
            () => { settings.stickyNoteFontColorDark = ''; },
        );

        // Reset sliders button
        const resetRow = container.createDiv();
        applyStaticStyleClasses(resetRow, [{ property: "margin-bottom", className: "sl-generated-style-margin-bottom-12px" }]);
        const resetBtn = resetRow.createEl('button', { text: 'Reset adjustments' });
        applyStaticStyleClasses(resetBtn, [{ property: "font-size", className: "sl-generated-style-font-size-11px" }, { property: "padding", className: "sl-generated-style-padding-2px-10px" }]);
        resetBtn.addEventListener('click',  () => runAsyncCallback(async () => {
            const oldPresets = presetsSnapshot;
            settings.stickyNoteHue = 0;
            settings.stickyNoteSaturation = 0;
            settings.stickyNoteLightness = 0;
            const newPresets = resolveStickyNoteColors(settings);
            await this.migrateCorkboardNoteColors(oldPresets, newPresets);
            await this.plugin.saveSettings();
            rerender();
        }));

        // ── Colour swatches with per-colour overrides ──
        const swatchLabel = container.createDiv();
        applyStaticStyleClasses(swatchLabel, [{ property: "font-size", className: "sl-generated-style-font-size-11px" }, { property: "font-weight", className: "sl-generated-style-font-weight-600" }, { property: "color", className: "sl-generated-style-color-var-text-muted" }, { property: "text-transform", className: "sl-generated-style-text-transform-uppercase" }, { property: "letter-spacing", className: "sl-generated-style-letter-spacing-0-05em" }, { property: "margin-bottom", className: "sl-generated-style-margin-bottom-6px" }]);
        swatchLabel.textContent = 'Preview & individual overrides';

        const swatchGrid = container.createDiv();
        applyStaticStyleClasses(swatchGrid, [{ property: "display", className: "sl-generated-style-display-flex" }, { property: "gap", className: "sl-generated-style-gap-6px" }, { property: "flex-wrap", className: "sl-generated-style-flex-wrap-wrap" }, { property: "margin-bottom", className: "sl-generated-style-margin-bottom-8px" }]);

        const updateSwatches = () => {
            swatchGrid.empty();
            const resolved = resolveStickyNoteColors(settings);
            for (let i = 0; i < resolved.length; i++) {
                const { label, color } = resolved[i];
                const isOverridden = settings.stickyNoteOverrides[i] !== undefined;

                const cell = swatchGrid.createDiv();
                applyStaticStyleClasses(cell, [{ property: "display", className: "sl-generated-style-display-flex" }, { property: "flex-direction", className: "sl-generated-style-flex-direction-column" }, { property: "align-items", className: "sl-generated-style-align-items-center" }, { property: "gap", className: "sl-generated-style-gap-2px" }, { property: "width", className: "sl-generated-style-width-52px" }]);

                const dot = cell.createDiv();
                applyStaticStyleClasses(dot, [{ property: "width", className: "sl-generated-style-width-32px" }, { property: "height", className: "sl-generated-style-height-32px" }, { property: "border-radius", className: "sl-generated-style-border-radius-6px" }], { background: color });
                applyStaticStyleClasses(dot, [], { border: isOverridden
                    ? '2px solid var(--interactive-accent)'
                    : '1px solid var(--background-modifier-border)' });
                applyStaticStyleClasses(dot, [{ property: "cursor", className: "sl-generated-style-cursor-pointer" }]);
                dot.title = `${label}: ${color}${isOverridden ? ' (custom)' : ''}\nClick to change`;

                // Hidden colour picker
                const picker = cell.createEl('input', {
                    type: 'color',
                    attr: { value: color },
                });
                applyStaticStyleClasses(picker, [{ property: "position", className: "sl-generated-style-position-absolute" }, { property: "opacity", className: "sl-generated-style-opacity-0" }, { property: "pointer-events", className: "sl-generated-style-pointer-events-none" }, { property: "width", className: "sl-generated-style-width-0" }, { property: "height", className: "sl-generated-style-height-0" }]);

                dot.addEventListener('click', () => picker.click());
                picker.addEventListener('input',  () => runAsyncCallback(async () => {
                    const oldPresets = presetsSnapshot;
                    settings.stickyNoteOverrides[i] = picker.value.toUpperCase();
                    applyStaticStyleClasses(dot, [{ property: "border", className: "sl-generated-style-border-2px-solid-var-interactive-accent" }], { background: picker.value });
                    const newPresets = resolveStickyNoteColors(settings);
                    await this.migrateCorkboardNoteColors(oldPresets, newPresets);
                    presetsSnapshot = newPresets;
                    await this.plugin.saveSettings();
                    this.plugin.refreshOpenViews();
                }));

                // Right-click to reset
                dot.addEventListener('contextmenu',  (e) => runAsyncCallback(async () => {
                    e.preventDefault();
                    if (isOverridden) {
                        const oldPresets = presetsSnapshot;
                        delete settings.stickyNoteOverrides[i];
                        const newPresets = resolveStickyNoteColors(settings);
                        await this.migrateCorkboardNoteColors(oldPresets, newPresets);
                        presetsSnapshot = newPresets;
                        await this.plugin.saveSettings();
                        this.plugin.refreshOpenViews();
                        updateSwatches();
                    }
                }));

                const nameEl = cell.createDiv();
                applyStaticStyleClasses(nameEl, [{ property: "font-size", className: "sl-generated-style-font-size-9px" }, { property: "color", className: "sl-generated-style-color-var-text-muted" }, { property: "text-align", className: "sl-generated-style-text-align-center" }, { property: "line-height", className: "sl-generated-style-line-height-1-1" }]);
                nameEl.textContent = label;
            }
        };
        updateSwatches();

        const helpText = container.createEl('p', { cls: 'setting-item-description' });
        applyStaticStyleClasses(helpText, [{ property: "margin-top", className: "sl-generated-style-margin-top-4px" }]);
        helpText.textContent = 'Click a swatch to override that colour. Right-click to reset it. Sliders tint all 14 colours at once.';

        // Clear all overrides
        if (Object.keys(settings.stickyNoteOverrides).length > 0) {
            const clearRow = container.createDiv();
            applyStaticStyleClasses(clearRow, [{ property: "margin-top", className: "sl-generated-style-margin-top-4px" }]);
            const clearBtn = clearRow.createEl('button', { text: 'Clear all colour overrides' });
            applyStaticStyleClasses(clearBtn, [{ property: "font-size", className: "sl-generated-style-font-size-11px" }, { property: "padding", className: "sl-generated-style-padding-2px-10px" }]);
            clearBtn.addEventListener('click',  () => runAsyncCallback(async () => {
                const oldPresets = presetsSnapshot;
                settings.stickyNoteOverrides = {};
                const newPresets = resolveStickyNoteColors(settings);
                await this.migrateCorkboardNoteColors(oldPresets, newPresets);
                await this.plugin.saveSettings();
                rerender();
            }));
        }
    }

    /** Render the list of user-defined scene templates */
    private renderTemplateList(container: HTMLElement): void {
        container.empty();
        const templates = this.plugin.settings.sceneTemplates;
        if (templates.length === 0) {
            container.createEl('p', { text: 'No custom templates yet. Built-in templates (blank, action scene, dialogue scene, flashback, opening chapter) are always available.', cls: 'setting-item-description' });
            return;
        }
        for (let i = 0; i < templates.length; i++) {
            const tpl = templates[i];
            new Setting(container)
                .setName(tpl.name || '(unnamed)')
                .setDesc(tpl.description || '')
                .addExtraButton(btn => btn
                    .setIcon('pencil')
                    .setTooltip('Edit template')
                    .onClick(() => {
                        new TemplateEditorModal(this.app, { ...tpl },  (updated) => runAsyncCallback(async () => {
                            this.plugin.settings.sceneTemplates[i] = updated;
                            await this.plugin.saveSettings();
                            this.renderTemplateList(container);
                        })).open();
                    }))
                .addExtraButton(btn => btn
                    .setIcon('trash')
                    .setTooltip('Delete template')
                    .onClick(async () => {
                        this.plugin.settings.sceneTemplates.splice(i, 1);
                        await this.plugin.saveSettings();
                        this.renderTemplateList(container);
                    }));
        }
    }

    /** Render the list of user-defined custom scene fields */
    private renderSceneCustomFieldList(container: HTMLElement): void {
        container.empty();
        if (!this.plugin.fieldTemplates) {
            container.createEl('p', {
                text: 'Open a project first to manage scene custom fields (templates are stored per project).',
                cls: 'setting-item-description',
            });
            return;
        }

        const sceneTpls: UniversalFieldTemplate[] = this.plugin.fieldTemplates.getAll()
            .filter(t => (t.category || 'character') === 'scene')
            .sort((a, b) => (a.order ?? 0) - (b.order ?? 0));

        if (sceneTpls.length === 0) {
            container.createEl('p', {
                text: 'No custom scene fields yet. Click "add scene field" to create one.',
                cls: 'setting-item-description',
            });
            return;
        }

        for (const tpl of sceneTpls) {
            const typeLabel = tpl.type === 'multi-select' ? 'Multi-select'
                : tpl.type.charAt(0).toUpperCase() + tpl.type.slice(1);
            const optionsHint = (tpl.type === 'dropdown' || tpl.type === 'multi-select') && tpl.options.length > 0
                ? ` — ${tpl.options.length} option${tpl.options.length === 1 ? '' : 's'}`
                : '';
            new Setting(container)
                .setName(tpl.label || '(unnamed)')
                .setDesc(`${typeLabel}${optionsHint}`)
                .addExtraButton(btn => btn
                    .setIcon('pencil')
                    .setTooltip('Edit field')
                    .onClick(() => {
                        const modal = new AddFieldModal(
                            this.app,
                            tpl.section,
                            tpl,
                             (updated) => runAsyncCallback(async () => {
                                await this.plugin.fieldTemplates.update(tpl.id, updated);
                                this.renderSceneCustomFieldList(container);
                            }),
                             () => runAsyncCallback(async () => {
                                await this.plugin.fieldTemplates.remove(tpl.id);
                                this.renderSceneCustomFieldList(container);
                            }),
                            ['Scene'],
                        );
                        modal.open();
                    }))
                .addExtraButton(btn => btn
                    .setIcon('trash')
                    .setTooltip('Delete field')
                    .onClick(async () => {
                        await this.plugin.fieldTemplates.remove(tpl.id);
                        this.renderSceneCustomFieldList(container);
                    }));
        }
    }

    /** Render collapsible DOCX export settings section */
    private renderDocxSettings(containerEl: HTMLElement): void {
        const details = containerEl.createEl('details', { cls: 'story-line-docx-settings' });
        details.createEl('summary', { text: 'Docx export settings' });

        const body = details.createDiv();

        body.createEl('p', {
            text: 'Configure word (.docx) export behavior. These settings apply when exporting via the export dialog.',
            cls: 'setting-item-description',
        });

        const ds = this.plugin.settings.docxSettings;

        // Font family
        new Setting(body)
            .setName('Default font family')
            .setDesc('Font used in the exported document (e.g. Calibri, times new roman, arial).')
            .addText(text => text
                .setPlaceholder('Calibri')
                .setValue(ds.defaultFontFamily)
                .onChange(async (value) => {
                    this.plugin.settings.docxSettings.defaultFontFamily = value || 'Calibri';
                    await this.plugin.saveSettings();
                }));

        // Font size
        new Setting(body)
            .setName('Default font size')
            .setDesc('Base font size in half-points (e.g. 24 = 12pt, 28 = 14pt).')
            .addText(text => text
                .setPlaceholder('24')
                .setValue(String(ds.defaultFontSize))
                .onChange(async (value) => {
                    const num = parseInt(value, 10);
                    if (!isNaN(num) && num > 0) {
                        this.plugin.settings.docxSettings.defaultFontSize = num;
                        await this.plugin.saveSettings();
                    }
                }));

        // Include metadata (frontmatter)
        new Setting(body)
            .setName('Include metadata')
            .setDesc('When enabled, YAML frontmatter is included in the exported document. Disabled by default.')
            .addToggle(toggle => toggle
                .setValue(ds.includeMetadata)
                .onChange(async (value) => {
                    this.plugin.settings.docxSettings.includeMetadata = value;
                    await this.plugin.saveSettings();
                }));

        // Preserve formatting
        new Setting(body)
            .setName('Preserve formatting')
            .setDesc('Maintain original Markdown formatting in the output (bold, italic, code, etc.).')
            .addToggle(toggle => toggle
                .setValue(ds.preserveFormatting)
                .onChange(async (value) => {
                    this.plugin.settings.docxSettings.preserveFormatting = value;
                    await this.plugin.saveSettings();
                }));

        // Enable preprocessing
        new Setting(body)
            .setName('Enable preprocessing')
            .setDesc('Preprocess Markdown before conversion (normalise line-breaks, clean up).')
            .addToggle(toggle => toggle
                .setValue(ds.enablePreprocessing)
                .onChange(async (value) => {
                    this.plugin.settings.docxSettings.enablePreprocessing = value;
                    await this.plugin.saveSettings();
                }));

        // Use Obsidian appearance
        new Setting(body)
            .setName('Use Obsidian appearance')
            .setDesc('Detect and apply the current Obsidian theme font settings to the document.')
            .addToggle(toggle => toggle
                .setValue(ds.useObsidianAppearance)
                .onChange(async (value) => {
                    this.plugin.settings.docxSettings.useObsidianAppearance = value;
                    await this.plugin.saveSettings();
                }));

        // Include filename as header
        new Setting(body)
            .setName('Include filename as header')
            .setDesc('Add the note filename as a heading at the top of the exported document.')
            .addToggle(toggle => toggle
                .setValue(ds.includeFilenameAsHeader)
                .onChange(async (value) => {
                    this.plugin.settings.docxSettings.includeFilenameAsHeader = value;
                    await this.plugin.saveSettings();
                }));

        // Page size
        new Setting(body)
            .setName('Page size')
            .setDesc('Paper size for the exported document.')
            .addDropdown(dropdown => dropdown
                .addOptions({
                    'A4': 'A4',
                    'A5': 'A5',
                    'A3': 'A3',
                    'Letter': 'Letter',
                    'Legal': 'Legal',
                    'Tabloid': 'Tabloid',
                })
                .setValue(ds.pageSize)
                .onChange(async (value) => {
                    this.plugin.settings.docxSettings.pageSize = value as SLDocxSettings['pageSize'];
                    await this.plugin.saveSettings();
                }));

        // Chunking threshold
        new Setting(body)
            .setName('Chunking threshold')
            .setDesc('Number of elements before chunked processing kicks in (for large documents). Default: 500.')
            .addText(text => text
                .setPlaceholder('500')
                .setValue(String(ds.chunkingThreshold))
                .onChange(async (value) => {
                    const num = parseInt(value, 10);
                    if (!isNaN(num) && num > 0) {
                        this.plugin.settings.docxSettings.chunkingThreshold = num;
                        await this.plugin.saveSettings();
                    }
                }));
    }

    /** Render collapsible PDF export settings section */
    private renderPdfSettings(containerEl: HTMLElement): void {
        const details = containerEl.createEl('details', { cls: 'story-line-pdf-settings' });
        details.createEl('summary', { text: 'PDF export settings' });

        const body = details.createDiv();

        body.createEl('p', {
            text: 'Configure PDF export behavior. Uses PDF-lib for cross-platform generation (works on mobile).',
            cls: 'setting-item-description',
        });

        const ps = this.plugin.settings.pdfSettings;

        // Font family
        new Setting(body)
            .setName('Font family')
            .setDesc('Standard PDF font to use in the exported document.')
            .addDropdown(dropdown => dropdown
                .addOptions({
                    'Helvetica': 'Helvetica (sans-serif)',
                    'TimesRoman': 'Times Roman (serif)',
                    'Courier': 'Courier (monospace)',
                })
                .setValue(ps.fontFamily)
                .onChange(async (value) => {
                    this.plugin.settings.pdfSettings.fontFamily = value as SLPdfSettings['fontFamily'];
                    await this.plugin.saveSettings();
                }));

        // Font size
        new Setting(body)
            .setName('Font size')
            .setDesc('Base body font size in points (e.g. 11, 12).')
            .addText(text => text
                .setPlaceholder('11')
                .setValue(String(ps.fontSize))
                .onChange(async (value) => {
                    const num = parseFloat(value);
                    if (!isNaN(num) && num > 0) {
                        this.plugin.settings.pdfSettings.fontSize = num;
                        await this.plugin.saveSettings();
                    }
                }));

        // Page size
        new Setting(body)
            .setName('Page size')
            .setDesc('Paper size for the exported PDF.')
            .addDropdown(dropdown => dropdown
                .addOptions({
                    'A4': 'A4',
                    'A5': 'A5',
                    'A3': 'A3',
                    'Letter': 'Letter',
                    'Legal': 'Legal',
                })
                .setValue(ps.pageSize)
                .onChange(async (value) => {
                    this.plugin.settings.pdfSettings.pageSize = value as SLPdfSettings['pageSize'];
                    await this.plugin.saveSettings();
                }));

        // Line spacing
        new Setting(body)
            .setName('Line spacing')
            .setDesc('Line height multiplier (1.0 = single, 1.5, 2.0 = double).')
            .addText(text => text
                .setPlaceholder('1.4')
                .setValue(String(ps.lineSpacing))
                .onChange(async (value) => {
                    const num = parseFloat(value);
                    if (!isNaN(num) && num > 0) {
                        this.plugin.settings.pdfSettings.lineSpacing = num;
                        await this.plugin.saveSettings();
                    }
                }));

        // Margins
        new Setting(body)
            .setName('Margins (pt)')
            .setDesc('Top / bottom / left / right margins in points. 72Pt = 1 inch.')
            .addText(text => text
                .setPlaceholder('72')
                .setValue(String(ps.marginTop))
                .onChange(async (value) => {
                    const num = parseFloat(value);
                    if (!isNaN(num) && num >= 0) {
                        this.plugin.settings.pdfSettings.marginTop = num;
                        this.plugin.settings.pdfSettings.marginBottom = num;
                        this.plugin.settings.pdfSettings.marginLeft = num;
                        this.plugin.settings.pdfSettings.marginRight = num;
                        await this.plugin.saveSettings();
                    }
                }));

        // Include metadata (frontmatter)
        new Setting(body)
            .setName('Include metadata')
            .setDesc('When enabled, YAML frontmatter is included in the exported PDF. Disabled by default.')
            .addToggle(toggle => toggle
                .setValue(ps.includeMetadata)
                .onChange(async (value) => {
                    this.plugin.settings.pdfSettings.includeMetadata = value;
                    await this.plugin.saveSettings();
                }));

        // Include page numbers
        new Setting(body)
            .setName('Include page numbers')
            .setDesc('Show centered page numbers at the bottom of each page.')
            .addToggle(toggle => toggle
                .setValue(ps.includePageNumbers)
                .onChange(async (value) => {
                    this.plugin.settings.pdfSettings.includePageNumbers = value;
                    await this.plugin.saveSettings();
                }));
    }

    /** Render the Import section (desktop-only Scrivener import) */
    private renderImportSettings(containerEl: HTMLElement): void {
        const nodeFsAvailable = !!(window as unknown as { require?: (m: string) => unknown }).require?.('fs');
        if (!nodeFsAvailable) return;   // hide entirely on mobile

        const details = containerEl.createEl('details', { cls: 'story-line-import-settings' });
        details.createEl('summary', { text: 'Import' });

        const body = details.createDiv();

        body.createEl('p', {
            text: 'Import a Scrivener project (.scriv folder) as a new StoryLine project. Converts scenes, characters, locations, and research notes. Desktop only.',
            cls: 'setting-item-description',
        });

        new Setting(body)
            .setName('Import Scrivener project')
            .setDesc('Select a .scriv folder to import.')
            .addButton(btn => btn
                .setButtonText('Import .scriv')
                .setCta()
                .onClick(async () => {
                    try {
                        await this.pickAndImportScrivener();
                    } catch (err: unknown) {
                        new Notice('Import failed: ' + (err instanceof Error ? err.message : String(err)));
                    }
                }));
    }

    /** Open a folder picker and run the Scrivener import. */
    private async pickAndImportScrivener(): Promise<void> {
        const { ScrivenerImporter, pickScrivenerDestination } = await import('./services/ScrivenerImporter');
        if (!ScrivenerImporter.isAvailable()) {
            new Notice('Scrivener import is only available on desktop.');
            return;
        }

        // Use Electron dialog to pick a .scriv folder
        let remote: { dialog: { showOpenDialog: (opts: unknown) => Promise<{ canceled: boolean; filePaths?: string[] }> } } | undefined;
        const win = window as unknown as { require?: (m: string) => unknown };
        try {
            remote = win.require?.('@electron/remote') as typeof remote;
        } catch {
            try {
                remote = (win.require?.('electron') as { remote: typeof remote })?.remote;
            } catch {
                new Notice('Could not access the file dialog. Desktop only.');
                return;
            }
        }

        if (!remote) {
            new Notice('Could not access the file dialog. Desktop only.');
            return;
        }

        const result = await remote.dialog.showOpenDialog({
            title: 'Select Scrivener Project folder (.scriv)',
            message: 'Select the .scriv project folder. A second dialog will ask for an import destination inside the active vault.',
            properties: ['openDirectory'],
            filters: [
                { name: 'Scrivener Project', extensions: ['scriv'] },
            ],
        });

        if (result.canceled || !result.filePaths?.length) return;

        const scrivPath = result.filePaths[0];
        if (!scrivPath.toLowerCase().endsWith('.scriv')) {
            new Notice('Please select a .scriv folder.');
            return;
        }

        const destination = await pickScrivenerDestination(this.app);
        if (!destination) return;

        new Notice('Importing Scrivener project…');

        const importer = new ScrivenerImporter(this.app, this.plugin);
        const importResult = await importer.import(scrivPath, destination);

        // Summary notice
        const lines = [
            `✓ Project "${importResult.projectTitle}" imported`,
            `  Scenes: ${importResult.scenesImported}`,
            `  Characters: ${importResult.charactersImported}`,
            `  Locations: ${importResult.locationsImported}`,
            `  Research: ${importResult.researchImported}`,
            `  Notes: ${importResult.notesImported}`,
        ];
        if (importResult.codexImported > 0) {
            lines.push(`  Codex: ${importResult.codexImported} (${importResult.codexCategoriesCreated.join(', ')})`);
        }
        if (importResult.filesImported > 0) {
            lines.push(`  Files (images/PDFs): ${importResult.filesImported}`);
        }
        if (importResult.warnings.length) {
            const missingContent = importResult.warnings.filter(w => w.includes('No content file'));
            if (missingContent.length > 0) {
                lines.push(`  ⚠ ${missingContent.length} item(s) had no content file`);
            }
            const otherWarnings = importResult.warnings.length - missingContent.length;
            if (otherWarnings > 0) {
                lines.push(`  ⚠ ${otherWarnings} other warning(s)`);
            }
            // Log full warnings to console for debugging
            console.warn('[StoryLine] Import warnings:', importResult.warnings);
        }
        new Notice(lines.join('\n'), 10000);
    }
}

/**
 * Modal for editing a scene template
 */
class TemplateEditorModal extends Modal {
    private template: SceneTemplate;
    private onSave: (tpl: SceneTemplate) => void;

    constructor(app: App, template: SceneTemplate, onSave: (tpl: SceneTemplate) => void) {
        super(app);
        this.template = { ...template, defaultFields: { ...template.defaultFields } };
        this.onSave = onSave;
    }

    onOpen(): void {
        const { contentEl } = this;
        new Setting(contentEl).setName(this.template.name ? 'Edit Template' : 'New Template').setHeading();

        new Setting(contentEl)
            .setName('Template name')
            .addText(text => text
                .setPlaceholder('E.g. Climax scene')
                .setValue(this.template.name)
                .onChange(v => this.template.name = v));

        new Setting(contentEl)
            .setName('Description')
            .addText(text => text
                .setPlaceholder('Short description…')
                .setValue(this.template.description || '')
                .onChange(v => this.template.description = v || undefined));

        new Setting(contentEl)
            .setName('Default status')
            .addDropdown(dd => {
                dd.addOption('', '(None)');
                const statuses = getStatusOrder();
                const cfg = getStatusConfig();
                statuses.forEach(s => {
                    dd.addOption(s, cfg[s]?.label ?? (s.charAt(0).toUpperCase() + s.slice(1)));
                });
                dd.setValue(this.template.defaultFields.status || '');
                dd.onChange(v => {
                    if (v) this.template.defaultFields.status = v as SceneStatus;
                    else delete this.template.defaultFields.status;
                });
            });

        new Setting(contentEl)
            .setName('Default emotion')
            .addText(text => text
                .setPlaceholder('E.g. Tense, hopeful')
                .setValue(this.template.defaultFields.emotion || '')
                .onChange(v => {
                    if (v) this.template.defaultFields.emotion = v;
                    else delete this.template.defaultFields.emotion;
                }));

        new Setting(contentEl)
            .setName('Default tags')
            .setDesc('Comma-separated')
            .addText(text => text
                .setPlaceholder('Flashback, dream')
                .setValue((this.template.defaultFields.tags || []).join(', '))
                .onChange(v => {
                    const tags = v.split(',').map(t => t.trim()).filter(Boolean);
                    if (tags.length) this.template.defaultFields.tags = tags;
                    else delete this.template.defaultFields.tags;
                }));

        new Setting(contentEl)
            .setName('Target word count')
            .addText(text => text
                .setPlaceholder('E.g. 1200')
                .setValue(this.template.defaultFields.target_wordcount ? String(this.template.defaultFields.target_wordcount) : '')
                .onChange(v => {
                    const n = Number(v);
                    if (n > 0) this.template.defaultFields.target_wordcount = n;
                    else delete this.template.defaultFields.target_wordcount;
                }));

        contentEl.createEl('h4', { text: 'Body template' });
        contentEl.createEl('p', { text: 'This text is inserted into the scene file body when using this template.', cls: 'setting-item-description' });

        const bodyArea = new TextAreaComponent(contentEl);
        bodyArea.setValue(this.template.bodyTemplate);
        bodyArea.onChange(v => this.template.bodyTemplate = v);
        bodyArea.inputEl.rows = 10;
        applyStaticStyleClasses(bodyArea.inputEl, [{ property: "width", className: "sl-generated-style-width-100" }, { property: "font-family", className: "sl-generated-style-font-family-var-font-monospace" }]);

        const btnRow = contentEl.createDiv({ cls: 'story-line-button-row' });
        const cancelBtn = btnRow.createEl('button', { text: 'Cancel' });
        cancelBtn.addEventListener('click', () => this.close());

        const saveBtn = btnRow.createEl('button', { text: 'Save', cls: 'mod-cta' });
        saveBtn.addEventListener('click', () => {
            if (!this.template.name.trim()) {
                this.template.name = 'Untitled Template';
            }
            this.onSave(this.template);
            this.close();
        });
    }

    onClose(): void {
        this.contentEl.empty();
    }
}

/**
 * Folder-path autocomplete for text inputs.
 * Lists all vault folders and filters as you type.
 */
class FolderSuggest extends AbstractInputSuggest<TFolder> {
    getSuggestions(query: string): TFolder[] {
        const lower = query.toLowerCase();
        const folders: TFolder[] = [];
        const root = this.app.vault.getRoot();
        const walk = (folder: TFolder) => {
            if (folder.path && folder.path !== '/') {
                if (folder.path.toLowerCase().contains(lower)) {
                    folders.push(folder);
                }
            }
            for (const child of folder.children) {
                if (child instanceof TFolder) walk(child);
            }
        };
        walk(root);
        return folders.sort((a, b) => a.path.localeCompare(b.path));
    }

    renderSuggestion(folder: TFolder, el: HTMLElement): void {
        el.setText(folder.path);
    }

    selectSuggestion(folder: TFolder): void {
        this.setValue(folder.path);
        this.close();
    }
}
/* eslint-enable @typescript-eslint/no-floating-promises, @typescript-eslint/no-unnecessary-type-assertion -- end of file-wide suppression block opened at line 1 */
