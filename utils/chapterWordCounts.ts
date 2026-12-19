import type { Scene } from '../models/Scene';

export type SceneCountUnit = 'words' | 'chars';

export interface ChapterBarCount {
    count: number;
    scenes: number;
}

export function aggregateChapterBarCounts(
    scenes: readonly Scene[],
    countUnit: SceneCountUnit,
): Array<[string, ChapterBarCount]> {
    const counts = new Map<string, ChapterBarCount>();
    for (const scene of scenes) {
        const act = scene.act !== undefined ? String(scene.act) : '?';
        const chapter = scene.chapter !== undefined ? String(scene.chapter) : '?';
        const key = `Act ${act}, Ch ${chapter}`;
        const entry = counts.get(key) ?? { count: 0, scenes: 0 };
        entry.count += countUnit === 'chars' ? scene.charcount || 0 : scene.wordcount || 0;
        entry.scenes += 1;
        counts.set(key, entry);
    }

    return Array.from(counts.entries())
        .sort(([left], [right]) => left.localeCompare(right, undefined, { numeric: true }));
}

export function aggregateChapterGoalWords(
    scenes: readonly Scene[],
    excludeArcAnchor: boolean,
): Map<number, number> {
    const counts = new Map<number, number>();
    for (const scene of scenes) {
        if (excludeArcAnchor && scene.arcAnchor) continue;
        if (scene.chapter === undefined) continue;
        const chapter = Number(scene.chapter);
        if (!Number.isSafeInteger(chapter) || chapter < 1) continue;
        counts.set(chapter, (counts.get(chapter) ?? 0) + (scene.wordcount ?? 0));
    }
    return counts;
}