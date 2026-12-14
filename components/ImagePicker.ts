/* eslint-disable @typescript-eslint/no-unused-vars -- Obsidian's API surface and several untyped third-party libraries force dynamic dispatch; floating promises are intentional in DOM/event handlers; matching enable at end of file */
/**
 * ImagePicker — shared image selection component.
 *
 * Provides:
 *   - Import from computer (uses hidden <input type="file">, copies into vault)
 *   - Choose from vault (fuzzy suggest modal)
 *   - Remove image
 */
import { App, Modal, TFile, Notice, FuzzySuggestModal } from 'obsidian';
import * as obsidian from 'obsidian';
import { getVaultFiles } from '../utils/vault';
import { runAsyncCallback } from '../utils/asyncCallback';
import { applyStaticStyleClasses } from '../utils/staticStyles';

function normalizeImagePath(imagePath: string): string {
    let normalized = imagePath.trim();
    if (!normalized) return '';

    normalized = normalized.replace(/\\/g, '/');

    if (normalized.startsWith('!')) {
        normalized = normalized.slice(1).trim();
    }

    const wikiMatch = normalized.match(/^\[\[([\s\S]+?)\]\]$/);
    if (wikiMatch) {
        normalized = wikiMatch[1].trim();
    }

    const pipeIndex = normalized.indexOf('|');
    if (pipeIndex >= 0) {
        normalized = normalized.slice(0, pipeIndex).trim();
    }

    const headingIndex = normalized.indexOf('#');
    if (headingIndex >= 0) {
        normalized = normalized.slice(0, headingIndex).trim();
    }

    normalized = normalized.replace(/^\/+/, '');
    return normalized;
}

/**
 * Helper function to resolve an image path to a valid resource URL
 * Tries multiple approaches to handle different image storage methods
 */
export function resolveImagePath(app: App, imagePath: string, sceneFolder?: string): string {
    if (!imagePath) return '';
    const normalizedPath = normalizeImagePath(imagePath);
    if (!normalizedPath) return '';
    
    // Handle direct URLs
    if (normalizedPath.startsWith('http://') || normalizedPath.startsWith('https://')) {
        return normalizedPath;
    }
    
    const candidatePaths = [normalizedPath];
    if (sceneFolder) {
        const projectRoot = sceneFolder.replace(/\\/g, '/').replace(/\/Scenes\/?$/, '');
        const imagesMatch = normalizedPath.match(/(?:^|\/)Images\/(.+)$/i);
        if (imagesMatch) {
            candidatePaths.push(`${projectRoot}/Images/${imagesMatch[1]}`);
        } else if (!normalizedPath.includes('/')) {
            candidatePaths.push(`${projectRoot}/Images/${normalizedPath}`);
        }
    }

    // Try to get the file object — vault.getResourcePath(TFile) is the most reliable
    for (const candidatePath of candidatePaths) {
        try {
            const imageFile = app.vault.getAbstractFileByPath(candidatePath);
            if (imageFile instanceof TFile) {
                return app.vault.getResourcePath(imageFile);
            }
        } catch { /* try the next candidate */ }

        // Try Obsidian linkpath resolution (handles relative and extensionless paths)
        try {
            const linked = app.metadataCache.getFirstLinkpathDest(candidatePath, '');
            if (linked instanceof TFile) {
                return app.vault.getResourcePath(linked);
            }
        } catch { /* try the next candidate */ }
    }

    // Preserve the existing adapter fallback for unresolved references.
    return app.vault.adapter.getResourcePath(normalizedPath);
}

/**
 * Get the project-level Images folder path.
 * Derives it from the scene folder (strips /Scenes, appends /Images).
 */
function getImagesFolderPath(sceneFolder: string): string {
    const projectRoot = sceneFolder.replace(/\\/g, '/').replace(/\/Scenes\/?$/, '');
    return `${projectRoot}/Images`;
}

/**
 * Import a file from the user's computer into the vault Images folder.
 * Returns the vault-relative path of the imported file, or undefined on cancel/error.
 */
function importImageFromComputer(app: App, sceneFolder: string): Promise<string | undefined> {
    return new Promise((resolve) => {
        // Detached file input attached to <body> for the click → file
        // Detached file input attached to <body> for the click → file chooser flow.
        const input = activeDocument.body.createEl('input', { type: 'file' });
        input.accept = 'image/png,image/jpeg,image/gif,image/svg+xml,image/webp,image/bmp,image/avif';
        applyStaticStyleClasses(input, [{ property: "display", className: "sl-generated-style-display-none" }]);

        let settled = false;
        const complete = (result: string | undefined): void => {
            if (settled) return;
            settled = true;
            input.removeEventListener('change', onChange);
            input.removeEventListener('cancel', onCancel);
            window.removeEventListener('focus', onFocus);
            if (activeDocument.body.contains(input)) {
                activeDocument.body.removeChild(input);
            }
            resolve(result);
        };

        const onChange = () => runAsyncCallback(async () => {
            const file = input.files?.[0];

            if (!file) {
                complete(undefined);
                return;
            }

            try {
                const imagesFolder = getImagesFolderPath(sceneFolder);


                // Ensure Images folder exists
                if (!(await app.vault.adapter.exists(imagesFolder))) {
                    await app.vault.createFolder(imagesFolder);
                }

                // Read file as ArrayBuffer
                const buffer = await file.arrayBuffer();

                // Deduplicate filename if it already exists
                let fileName = file.name;
                let targetPath = `${imagesFolder}/${fileName}`;
                let counter = 1;
                while (await app.vault.adapter.exists(targetPath)) {
                    const ext = fileName.lastIndexOf('.') >= 0
                        ? fileName.slice(fileName.lastIndexOf('.'))
                        : '';
                    const base = fileName.lastIndexOf('.') >= 0
                        ? fileName.slice(0, fileName.lastIndexOf('.'))
                        : fileName;
                    targetPath = `${imagesFolder}/${base}-${counter}${ext}`;
                    counter++;
                }

                // Write to vault
                await app.vault.createBinary(targetPath, buffer);

                new Notice(`Image imported: ${targetPath.split('/').pop()}`);
                
                complete(targetPath);
            } catch (err) {
                new Notice(`❌ Failed to import image: ${String(err)}`);
                complete(undefined);
            }
        });

        const onCancel = () => {
            complete(undefined);
        };

        // Fallback for dialogs dismissed without firing 'change'/'cancel'.
        const onFocus = () => {
            window.setTimeout(() => {
                if (settled) return;
                if (input.files && input.files.length > 0) return;
                complete(undefined);
            }, 300);
        };

        input.addEventListener('change', onChange);
        input.addEventListener('cancel', onCancel);
        window.addEventListener('focus', onFocus);

        input.click();
    });
}

/**
 * Main entry point — opens a choice modal for picking / importing an image.
 *
 * @param app          Obsidian App
 * @param sceneFolder  The active project's scene folder path (used to derive Images folder)
 * @param currentImage Current image path (or undefined)
 * @returns vault-relative path of selected image, empty string to remove, or undefined if cancelled
 */
export function pickImage(
    app: App,
    sceneFolder: string,
    currentImage?: string,
): Promise<string | undefined> {
    return new Promise((resolve) => {
        const modal = new ImageChoiceModal(app, sceneFolder, currentImage, resolve);
        modal.open();
    });
}

// ── Choice Modal ────────────────────────────────────

class ImageChoiceModal extends Modal {
    private sceneFolder: string;
    private currentImage?: string;
    private onResult: (result: string | undefined) => void;
    private resolved = false;

    constructor(app: App, sceneFolder: string, currentImage: string | undefined, onResult: (result: string | undefined) => void) {
        super(app);
        this.sceneFolder = sceneFolder;
        this.currentImage = currentImage;
        this.onResult = onResult;
    }

    onOpen(): void {
        const { contentEl } = this;
        contentEl.empty();
        contentEl.addClass('storyline-image-choice-modal');

        contentEl.createEl('h3', { text: 'Set image' });

        // Current image preview
        if (this.currentImage) {
            const preview = contentEl.createDiv('image-choice-preview');
            try {
                // Use the helper function to resolve the image path
                const imgSrc = resolveImagePath(this.app, this.currentImage, this.sceneFolder);
                
                const img = preview.createEl('img', { attr: { src: imgSrc } });
                applyStaticStyleClasses(img, [{ property: "max-width", className: "sl-generated-style-max-width-160px" }, { property: "max-height", className: "sl-generated-style-max-height-120px" }, { property: "border-radius", className: "sl-generated-style-border-radius-8px" }, { property: "object-fit", className: "sl-generated-style-object-fit-cover" }, { property: "border", className: "sl-generated-style-border-1px-solid-var-background-modifier-border" }]);
                
                // Add error handler to show placeholder if image fails to load
                img.onerror = () => {
                    img.remove();
                    const placeholder = preview.createDiv('image-choice-preview-placeholder');
                    placeholder.setText('Image not found');
                };
            } catch (error) {
                // Image failed to load — leave preview empty
                const placeholder = preview.createDiv('image-choice-preview-placeholder');
                placeholder.setText('Image not found');
            }

            const pathLabel = preview.createDiv();
            applyStaticStyleClasses(pathLabel, [{ property: "font-size", className: "sl-generated-style-font-size-11px" }, { property: "color", className: "sl-generated-style-color-var-text-muted" }, { property: "margin-top", className: "sl-generated-style-margin-top-4px" }]);
            pathLabel.textContent = this.currentImage;
        }

        const btnRow = contentEl.createDiv('image-choice-buttons');

        // Import from computer
        const importBtn = btnRow.createEl('button', { cls: 'mod-cta', text: 'Import from computer' });
        const importIcon = importBtn.createSpan({ cls: 'image-choice-btn-icon' });
        obsidian.setIcon(importIcon, 'upload');
        importBtn.prepend(importIcon);
        importBtn.addEventListener('click',  () => runAsyncCallback(async () => {
            this.resolved = true;
            this.close();
            const result = await importImageFromComputer(this.app, this.sceneFolder);
            this.onResult(result);
        }));

        // Choose from vault
        const vaultBtn = btnRow.createEl('button', { text: 'Choose from vault' });
        const vaultIcon = vaultBtn.createSpan({ cls: 'image-choice-btn-icon' });
        obsidian.setIcon(vaultIcon, 'folder-open');
        vaultBtn.prepend(vaultIcon);
        vaultBtn.addEventListener('click', () => {
            this.resolved = true;
            this.close();

            const allFiles = getVaultFiles(this.app)
                .filter(f => /\.(png|jpe?g|gif|svg|webp|bmp|avif)$/i.test(f.path))
                .sort((a, b) => a.path.localeCompare(b.path));

            const picker = new VaultImagePickerModal(this.app, allFiles, (result) => {
                this.onResult(result);
            });
            picker.open();
        });

        // Remove image (only if one is set)
        if (this.currentImage) {
            const removeBtn = btnRow.createEl('button', { cls: 'mod-warning', text: 'Remove image' });
            const removeIcon = removeBtn.createSpan({ cls: 'image-choice-btn-icon' });
            obsidian.setIcon(removeIcon, 'x');
            removeBtn.prepend(removeIcon);
            removeBtn.addEventListener('click', () => {
                this.resolved = true;
                this.onResult('');
                this.close();
            });
        }
    }

    onClose(): void {
        this.contentEl.empty();
        if (!this.resolved) {
            this.onResult(undefined);
        }
    }
}

// ── Vault Image Picker (fuzzy suggest) ──────────────

class VaultImagePickerModal extends FuzzySuggestModal<TFile> {
    private imageFiles: TFile[];
    private onSelect: (path: string | undefined) => void;
    private settled = false;

    constructor(app: App, files: TFile[], onSelect: (path: string | undefined) => void) {
        super(app);
        this.imageFiles = files;
        this.onSelect = onSelect;
        this.setPlaceholder('Search for an image file…');
    }

    getItems(): TFile[] {
        return this.imageFiles;
    }

    getItemText(item: TFile): string {
        return item.path;
    }

    private emitOnce(path: string | undefined): void {
        if (this.settled) return;
        this.settled = true;
        this.onSelect(path);
    }

    onChooseItem(item: TFile, _evt: MouseEvent | KeyboardEvent): void {
        this.emitOnce(item.path);
    }

    onClose(): void {
        super.onClose();
        // Defer cancel emission to avoid event-order race where close can fire
        // before choose callback in some modal stacks.
        window.setTimeout(() => this.emitOnce(undefined), 0);
    }
}
/* eslint-enable @typescript-eslint/no-unused-vars -- end of file-wide suppression block opened at line 1 */
