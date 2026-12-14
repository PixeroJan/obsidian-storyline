import { Setting } from 'obsidian';
import type { App } from 'obsidian';
import type { Scene } from '../models/Scene';
import type { SceneManager } from '../services/SceneManager';
import { createRealizedByLink, resolveRealizingScene } from '../utils/arcRealization';
import { runAsyncCallback } from '../utils/asyncCallback';

export function renderRealizedByControl(
    container: HTMLElement,
    app: App,
    sceneManager: SceneManager,
    scene: Scene,
    arcCheckbox: HTMLInputElement,
    onChanged: () => void,
): void {
    const row = container.createDiv('inspector-section inspector-realized-by');

    const render = () => {
        row.empty();
        if (!arcCheckbox.checked) {
            row.hide();
            return;
        }
        row.show();

        const candidates = sceneManager.getAllScenes()
            .filter(candidate => !candidate.arcAnchor && !candidate.corkboardNote && candidate.filePath !== scene.filePath)
            .sort((a, b) => (Number(a.act) || 0) - (Number(b.act) || 0)
                || (a.sequence ?? 0) - (b.sequence ?? 0));
        const current = resolveRealizingScene(app, scene, candidates);
        const setting = new Setting(row).setName('Realized by')
            .setDesc('Link this arc point to the scene that shows it happening.');
        const select = setting.controlEl.createEl('select', { cls: 'dropdown' });
        select.createEl('option', { text: 'Not yet', value: '' });

        for (const candidate of candidates) {
            const label = `${candidate.act !== undefined ? `${candidate.act}-` : ''}${candidate.sequence ?? ''} ${candidate.title || candidate.filePath}`.trim();
            select.createEl('option', { text: label, value: candidate.filePath });
        }

        if (scene.realizedBy && !current) {
            select.createEl('option', { text: `${scene.realizedBy} (not found)`, value: '__missing__' });
            select.value = '__missing__';
        } else {
            select.value = current?.filePath || '';
        }

        select.addEventListener('change', () => runAsyncCallback(async () => {
            if (select.value === '__missing__') return;
            const target = candidates.find(candidate => candidate.filePath === select.value);
            const realizedBy = target ? createRealizedByLink(app, scene.filePath, target) : undefined;
            await sceneManager.updateScene(scene.filePath, { realizedBy });
            scene.realizedBy = realizedBy;
            onChanged();
        }));
    };

    render();
    arcCheckbox.addEventListener('change', render);
}