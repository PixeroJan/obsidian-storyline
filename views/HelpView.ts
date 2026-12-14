 
import { ItemView, WorkspaceLeaf, MarkdownRenderer, Component, Notice, TFile } from 'obsidian';
import type SceneCardsPlugin from '../main';
import { HELP_VIEW_TYPE } from '../constants';
import HELP_MARKDOWN from '../HELP.md';
import { applyStaticStyleClasses } from '../utils/staticStyles';

/**
 * HelpView — displays the HELP.md documentation in a dedicated
 * right-split pane with clickable TOC and scrollable content.
 */
export class HelpView extends ItemView {
    private plugin: SceneCardsPlugin;
    private renderComponent: Component;

    constructor(leaf: WorkspaceLeaf, plugin: SceneCardsPlugin) {
        super(leaf);
        this.plugin = plugin;
        this.renderComponent = new Component();
    }

    getViewType(): string {
        return HELP_VIEW_TYPE;
    }

    getDisplayText(): string {
        return 'StoryLine help';
    }

    getIcon(): string {
        return 'help-circle';
    }

    async onOpen(): Promise<void> {
        const container = this.containerEl.children[1] as HTMLElement;
        container.empty();
        await this.mountInto(container);
    }

    async onClose(): Promise<void> {
        this.renderComponent.unload();
    }

    /**
     * Render the Help panel into an arbitrary host element.
     * Used both by `onOpen` (full-view mount) and by the Scene Inspector
     * sidebar's Help tab (embedded mount).
     */
    async mountInto(host: HTMLElement): Promise<void> {
        this.renderComponent.load();
        host.addClass('storyline-help-container');
        await this.renderHelp(host);
    }

    /**
     * Render the bundled HELP.md content as native Obsidian markdown
     * inside the pane. The markdown source is embedded into main.js at
     * build time (esbuild text loader), so no separate file needs to ship.
     */
    private async renderHelp(container: HTMLElement): Promise<void> {
        const markdown = HELP_MARKDOWN;

        if (!markdown) {
            container.createEl('p', {
                text: 'Help content is unavailable.',
                cls: 'storyline-help-error',
            });
            return;
        }

        const toolbar = container.createDiv('storyline-help-toolbar');
        const pdfStatus = toolbar.createSpan({
            cls: 'storyline-help-pdf-status',
            attr: { 'aria-live': 'polite' },
        });
        const pdfButton = toolbar.createEl('button', {
            text: 'PDF',
            cls: 'storyline-help-pdf-button',
            attr: { 'aria-label': 'Export help as PDF' },
        });
        const searchRow = container.createDiv('storyline-help-search');
        const searchInput = searchRow.createEl('input', {
            cls: 'storyline-help-search-input',
            attr: {
                type: 'search',
                placeholder: 'Search help',
                'aria-label': 'Search help',
            },
        });
        const searchStatus = searchRow.createSpan({
            cls: 'storyline-help-search-status',
            attr: { 'aria-live': 'polite' },
        });
        // Wrapper for rendered content
        const content = container.createDiv('storyline-help-content markdown-rendered');

        // Use Obsidian's MarkdownRenderer to get native styling
        await MarkdownRenderer.render(
            this.app,
            markdown,
            content,
            '',
            this.renderComponent,
        );

        const searchMatches: HTMLElement[] = [];
        let activeSearchIndex = -1;

        const clearSearchHighlights = () => {
            content.querySelectorAll<HTMLElement>('mark.storyline-help-search-match').forEach((mark) => {
                mark.replaceWith(content.ownerDocument.createTextNode(mark.textContent || ''));
            });
            content.normalize();
            searchMatches.length = 0;
            activeSearchIndex = -1;
        };

        const focusSearchMatch = (index: number) => {
            activeSearchIndex = (index + searchMatches.length) % searchMatches.length;
            searchMatches.forEach((mark, matchIndex) => {
                mark.toggleClass('is-current', matchIndex === activeSearchIndex);
            });
            searchMatches[activeSearchIndex].scrollIntoView({ behavior: 'smooth', block: 'center' });
            searchStatus.setText(`${activeSearchIndex + 1} of ${searchMatches.length}`);
        };

        const updateSearch = () => {
            clearSearchHighlights();
            const query = searchInput.value.trim().toLocaleLowerCase();
            if (!query) {
                searchStatus.setText('');
                return;
            }

            const textNodes: Text[] = [];
            const showText = content.ownerDocument.defaultView?.NodeFilter.SHOW_TEXT ?? 4;
            const walker = content.ownerDocument.createTreeWalker(content, showText);
            while (walker.nextNode()) textNodes.push(walker.currentNode as Text);

            for (const textNode of textNodes) {
                const text = textNode.nodeValue || '';
                const normalizedText = text.toLocaleLowerCase();
                const fragment = content.ownerDocument.createDocumentFragment();
                let cursor = 0;
                let matchIndex = normalizedText.indexOf(query);

                if (matchIndex === -1) continue;

                while (matchIndex !== -1) {
                    if (matchIndex > cursor) {
                        fragment.append(content.ownerDocument.createTextNode(text.slice(cursor, matchIndex)));
                    }
                    const mark = content.createEl('mark', { cls: 'storyline-help-search-match' });
                    mark.setText(text.slice(matchIndex, matchIndex + query.length));
                    fragment.append(mark);
                    searchMatches.push(mark);
                    cursor = matchIndex + query.length;
                    matchIndex = normalizedText.indexOf(query, cursor);
                }

                if (cursor < text.length) {
                    fragment.append(content.ownerDocument.createTextNode(text.slice(cursor)));
                }
                textNode.parentNode?.replaceChild(fragment, textNode);
            }

            if (searchMatches.length) {
                focusSearchMatch(0);
            } else {
                searchStatus.setText('No matches');
            }
        };

        searchInput.addEventListener('input', updateSearch);
        searchInput.addEventListener('keydown', (event) => {
            if (event.key === 'Escape') {
                searchInput.value = '';
                updateSearch();
            } else if (event.key === 'Enter' && searchMatches.length) {
                event.preventDefault();
                focusSearchMatch(activeSearchIndex + (event.shiftKey ? -1 : 1));
            }
        });

        pdfButton.addEventListener('click', () => {
            void this.exportPdf(content, pdfButton, pdfStatus);
        });

        // Make internal anchor links scroll within the pane
        content.querySelectorAll('a[href^="#"]').forEach((link) => {
            link.addEventListener('click', (e) => {
                e.preventDefault();
                const href = link.getAttribute('href');
                if (!href) return;
                const targetId = href.slice(1);
                // Obsidian's renderer creates heading IDs from the heading text
                const target = content.querySelector(`[data-heading="${this.headingToDataAttr(targetId)}"]`)
                    || content.querySelector(`#${CSS.escape(targetId)}`);
                if (target) {
                    target.scrollIntoView({ behavior: 'smooth', block: 'start' });
                }
            });
        });
    }

    private async exportPdf(content: HTMLElement, button: HTMLButtonElement, status: HTMLSpanElement): Promise<void> {
        button.disabled = true;
        status.setText('Preparing PDF...');
        new Notice('Preparing help PDF...');

        try {
            await new Promise<void>((resolve) => window.setTimeout(resolve, 0));
            const version = this.plugin.manifest.version;
            const generatedAt = new Date().toLocaleString();
            status.setText('Preparing print layout...');
            const printableContent = content.cloneNode(true) as HTMLElement;
            printableContent.querySelectorAll('mark.storyline-help-search-match').forEach((mark) => {
                mark.replaceWith(printableContent.ownerDocument.createTextNode(mark.textContent || ''));
            });
            printableContent.normalize();
            printableContent.querySelectorAll('h1, h2, h3, h4, h5, h6').forEach((heading) => {
                const element = heading as HTMLElement;
                const id = this.headingToSlug(element.textContent || '');
                if (id) element.id = id;
            });
            const html = `<!DOCTYPE html>
<html lang="en">
<head>
<meta charset="UTF-8">
<title>StoryLine Help - v${version}</title>
<style>
    @page { size: A4; margin: 18mm; }
    body { font-family: Arial, Helvetica, sans-serif; font-size: 11pt; line-height: 1.5; color: #222; }
    h1 { font-size: 22pt; margin: 0 0 0.6em; border-bottom: 1px solid #888; padding-bottom: 0.25em; }
    h2 { font-size: 16pt; margin-top: 1.4em; page-break-after: avoid; }
    h3 { font-size: 13pt; margin-top: 1.1em; page-break-after: avoid; }
    h4, h5, h6 { page-break-after: avoid; }
    p, ul, ol, pre, table { page-break-inside: avoid; }
    table { width: 100%; border-collapse: collapse; font-size: 9pt; }
    th, td { border: 1px solid #aaa; padding: 4px 6px; text-align: left; }
    th { background: #eee; }
    code, pre { font-family: 'Courier New', monospace; font-size: 9pt; }
    pre { white-space: pre-wrap; }
    a { color: #222; text-decoration: none; }
</style>
</head>
<body>
<p><strong>StoryLine Help</strong><br>Version: ${version}<br>Generated: ${generatedAt}</p>
<hr>
${printableContent.innerHTML}
</body>
</html>`;

            status.setText('Generating PDF...');
            const pdfBytes = await this.printHtmlToPdf(html, status);
            if (!pdfBytes) {
                status.setText('Desktop PDF unavailable');
                new Notice('Direct help PDF export requires desktop Obsidian.');
                return;
            }

            status.setText('Saving PDF...');
            const filename = `StoryLine Help (v${version}).pdf`;
            const pdfBuffer = this.toArrayBuffer(pdfBytes);
            const existing = this.app.vault.getAbstractFileByPath(filename);
            if (existing instanceof TFile) {
                await this.app.vault.modifyBinary(existing, pdfBuffer);
            } else {
                await this.app.vault.createBinary(filename, pdfBuffer);
            }
            status.setText('PDF ready');
            new Notice(`Created ${filename}`);
        } catch (error) {
            console.error('StoryLine: failed to create Help PDF', error);
            status.setText('PDF export failed');
            new Notice('Could not create the help PDF.');
        } finally {
            button.disabled = false;
        }
    }

    private async printHtmlToPdf(html: string, status: HTMLSpanElement): Promise<Uint8Array | null> {
        if (typeof (window as unknown as Record<string, unknown>).require !== 'function') return null;

        return new Promise<Uint8Array | null>((resolve) => {
            try {
                const webview = activeDocument.createElementNS('http://www.w3.org/1999/xhtml', 'webview') as unknown as {
                    setCssStyles: (styles: Record<string, string>) => void;
                    setAttribute: (name: string, value: string) => void;
                    addEventListener: (event: string, callback: (...args: unknown[]) => void) => void;
                    remove: () => void;
                    printToPDF: (options: Record<string, unknown>) => Promise<Uint8Array>;
                };
                applyStaticStyleClasses(webview, [{ property: "position", className: "sl-generated-style-position-fixed" }, { property: "left", className: "sl-generated-style-left-9999px" }, { property: "top", className: "sl-generated-style-top-9999px" }, { property: "width", className: "sl-generated-style-width-1px" }, { property: "height", className: "sl-generated-style-height-1px" }]);
                webview.setAttribute('nodeintegration', 'false');
                webview.setAttribute('webpreferences', 'contextIsolation=true');
                webview.setAttribute('src', 'data:text/html;charset=utf-8,' + encodeURIComponent(html));

                const cleanup = () => {
                    try { webview.remove(); } catch { /* noop */ }
                };
                const timer = window.setTimeout(() => {
                    cleanup();
                    resolve(null);
                }, 30_000);

                webview.addEventListener('dom-ready', () => {
                    void (async () => {
                        try {
                            status.setText('Rendering PDF...');
                            await new Promise<void>((resolveDelay) => window.setTimeout(resolveDelay, 500));
                            const pdfBuffer = await webview.printToPDF({
                                pageSize: 'A4',
                                printBackground: true,
                                preferCSSPageSize: true,
                                displayHeaderFooter: true,
                                headerTemplate: '<span></span>',
                                footerTemplate: '<div style="width:100%;text-align:center;font-size:9px;color:#888;"><span class="pageNumber"></span></div>',
                            });
                            window.clearTimeout(timer);
                            cleanup();
                            resolve(new Uint8Array(pdfBuffer));
                        } catch (error) {
                            console.error('StoryLine Help PDF: printToPDF failed', error);
                            window.clearTimeout(timer);
                            cleanup();
                            resolve(null);
                        }
                    })();
                });
                webview.addEventListener('did-fail-load', () => {
                    window.clearTimeout(timer);
                    cleanup();
                    resolve(null);
                });
                activeDocument.body.appendChild(webview as unknown as Node);
            } catch (error) {
                console.error('StoryLine Help PDF: webview unavailable', error);
                resolve(null);
            }
        });
    }

    private toArrayBuffer(bytes: Uint8Array): ArrayBuffer {
        const buffer = new ArrayBuffer(bytes.byteLength);
        new Uint8Array(buffer).set(bytes);
        return buffer;
    }

    /**
     * Convert a URL-fragment slug back to the heading text format
     * Obsidian uses for data-heading attributes.
     * e.g. "board-view" → "Board View"
     */
    private headingToDataAttr(slug: string): string {
        return slug
            .replace(/-/g, ' ')
            .replace(/\b\w/g, (c) => c.toUpperCase());
    }

    private headingToSlug(text: string): string {
        return text
            .trim()
            .toLowerCase()
            .replace(/[^\w\s-]/g, '')
            .replace(/\s+/g, '-');
    }
}
 
