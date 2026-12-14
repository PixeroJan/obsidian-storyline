import type { App } from 'obsidian';
import type { Scene } from '../models/Scene';
import type { StoryLineProject } from '../models/StoryLineProject';
import { getVolumeActNumber, type VolumeDefinition } from './volumes';

const STORAGE_PREFIX = 'storyline:volume-scope';

function storageKey(project: StoryLineProject): string {
    return `${STORAGE_PREFIX}:${project.bookId || project.filePath}`;
}

export function getVolumeScopeId(app: App, project: StoryLineProject | null): string {
    if (!project) return '';
    const value: unknown = app.loadLocalStorage(storageKey(project));
    return typeof value === 'string' && project.volumes.some(volume => volume.id === value) ? value : '';
}

export function getScopedVolume(app: App, project: StoryLineProject | null): VolumeDefinition | undefined {
    const id = getVolumeScopeId(app, project);
    return id ? project?.volumes.find(volume => volume.id === id) : undefined;
}

export function setVolumeScopeId(app: App, project: StoryLineProject | null, id: string): boolean {
    if (!project || (id && !project.volumes.some(volume => volume.id === id))) return false;
    app.saveLocalStorage(storageKey(project), id);
    return true;
}

export function filterScenesByVolume<T extends Scene>(
    app: App,
    project: StoryLineProject | null,
    scenes: T[],
    includeUnassigned = true,
): T[] {
    const volume = getScopedVolume(app, project);
    if (!volume) return scenes;
    const acts = new Set(volume.acts);
    return scenes.filter(scene => {
        const act = getVolumeActNumber(scene.act);
        if (act === undefined) return includeUnassigned;
        return acts.has(act);
    });
}

export function getVolumeScopeKey(app: App, project: StoryLineProject | null): string {
    return `${project?.filePath ?? ''}:${getVolumeScopeId(app, project)}`;
}