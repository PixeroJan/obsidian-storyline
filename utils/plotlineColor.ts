import type SceneCardsPlugin from '../main';
import { getPlotlineHSL, resolveTagColor } from '../settings';
import type { PlotlineColorView } from '../settings';

export interface PlotlineColorResolver {
    has: (tag: string) => boolean;
    color: (tag: string) => string;
}

export function makePlotlineColorResolver(
    plugin: SceneCardsPlugin | null | undefined,
    view: PlotlineColorView,
): PlotlineColorResolver | null {
    if (!plugin?.settings.plotlineColorViews?.[view]) return null;
    const tags = plugin.sceneManager.queryService.getAllTags().sort((a, b) => a.localeCompare(b));
    const index = new Map(tags.map((tag, idx) => [tag, idx]));
    const tagColors = plugin.settings.tagColors || {};
    const hsl = getPlotlineHSL(plugin.settings);
    const cache = new Map<string, string>();
    return {
        has: tag => index.has(tag),
        color: tag => {
            let color = cache.get(tag);
            if (color === undefined) {
                color = resolveTagColor(tag, index.get(tag) ?? 0, plugin.settings.colorScheme, tagColors, hsl);
                cache.set(tag, color);
            }
            return color;
        },
    };
}

export function applyPlotlineStripe(
    element: HTMLElement,
    tags: string[] | undefined,
    resolver: PlotlineColorResolver | null,
): void {
    if (!resolver || !tags?.length) return;
    const colors = tags.filter(tag => resolver.has(tag)).map(tag => resolver.color(tag));
    if (colors.length === 0) return;
    const stops = colors.map((color, index) => {
        const start = index * 100 / colors.length;
        const end = (index + 1) * 100 / colors.length;
        return `${color} ${start}% ${end}%`;
    }).join(', ');
    element.addClass('sl-plotline-color-target');
    element.style.setProperty('--sl-plotline-stripe', `linear-gradient(to bottom, ${stops})`);
}