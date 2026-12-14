import { TFile } from 'obsidian';
import type { App } from 'obsidian';
import type { Scene } from '../models/Scene';

export function resolveRealizingScene(app: App, arc: Scene, candidates: Scene[]): Scene | undefined {
    const raw = arc.realizedBy?.trim();
    if (!raw) return undefined;

    const linkpath = raw.replace(/^\[\[/, '').replace(/\]\]$/, '').split('|', 1)[0].split('#', 1)[0].trim();
    if (!linkpath) return undefined;

    const destination = app.metadataCache.getFirstLinkpathDest(linkpath, arc.filePath);
    if (destination) return candidates.find(scene => scene.filePath === destination.path);

    const targetName = linkpath.split('/').pop()?.replace(/\.md$/i, '').toLowerCase();
    if (!targetName) return undefined;
    const matches = candidates.filter(scene => scene.filePath !== arc.filePath
        && (scene.title.trim().toLowerCase() === targetName
            || scene.filePath.split('/').pop()?.replace(/\.md$/i, '').toLowerCase() === targetName));
    return matches.length === 1 ? matches[0] : undefined;
}

export function createRealizedByLink(app: App, sourcePath: string, target: Scene): string {
    const targetFile = app.vault.getAbstractFileByPath(target.filePath);
    if (targetFile instanceof TFile) {
        return `[[${app.metadataCache.fileToLinktext(targetFile, sourcePath, true)}]]`;
    }
    return `[[${target.filePath.replace(/\.md$/i, '')}]]`;
}