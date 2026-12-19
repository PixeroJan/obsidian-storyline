import { Decoration, EditorView, ViewPlugin, WidgetType } from '@codemirror/view';
import { keymap } from '@codemirror/view';
import { Prec, StateEffect, type Extension } from '@codemirror/state';
import type { DecorationSet, ViewUpdate } from '@codemirror/view';
import { isManualIndentProtectedPosition, scanManualIndentMarkers, type ManualIndentMarkerKind, type ProseLine } from '../utils/manualIndent';
import { setInlineStyleProperty } from '../utils/staticStyles';

export interface ManualIndentWidths {
    paragraph: string;
    inline: string;
}

const manualIndentWidthsChanged = StateEffect.define<void>();
const activeManualIndentViews = new Set<EditorView>();

class InlineSpacerWidget extends WidgetType {
    constructor(
        private readonly width: string,
        private readonly label = 'Inline spacing',
    ) {
        super();
    }

    eq(other: WidgetType): boolean {
        return other instanceof InlineSpacerWidget && other.width === this.width && other.label === this.label;
    }

    toDOM(): HTMLElement {
        const element = activeDocument.body.createSpan({
            cls: 'sl-inline-indent-spacer',
            attr: { 'aria-label': this.label, role: 'img' },
        });
        setInlineStyleProperty(element, "width", this.width);
        element.remove();
        return element;
    }
}

class HiddenIndentMarkerWidget extends WidgetType {
    eq(other: WidgetType): boolean {
        return other instanceof HiddenIndentMarkerWidget;
    }

    toDOM(): HTMLElement {
        const element = activeDocument.body.createSpan({
            cls: 'sl-manual-indent-source-marker',
            attr: { 'aria-hidden': 'true' },
        });
        element.remove();
        return element;
    }
}

function buildDecorations(view: EditorView, widths: ManualIndentWidths): DecorationSet {
    const scan = scanManualIndentMarkers(view.state.doc.toString());
    const decorations: Array<{ from: number; to: number; decoration: Decoration }> = [];
    for (const marker of scan.markers) {
        if (marker.kind === 'spacer') {
            decorations.push({
                from: marker.from,
                to: marker.to,
                decoration: Decoration.replace({
                    widget: new InlineSpacerWidget(widths.inline),
                }),
            });
        } else {
            decorations.push({
                from: marker.from,
                to: marker.to,
                decoration: Decoration.replace({ widget: new HiddenIndentMarkerWidget() }),
            });
        }
    }
    for (const line of scan.lines) {
        if (!line.paragraphStart || !line.indentMarker) continue;
        const textIndent = line.indentMarker.kind === 'no-indent' ? '0' : widths.paragraph;
        decorations.push({
            from: line.from,
            to: line.from,
            decoration: Decoration.line({
                attributes: { style: `text-indent:${textIndent}` },
            }),
        });
    }
    decorations.sort((left, right) => left.from - right.from || left.to - right.to);
    const ranges = decorations.map(({ from, to, decoration }) => decoration.range(from, to));
    return ranges.length ? Decoration.set(ranges, true) : Decoration.none;
}

class ManualIndentDecorations {
    decorations: DecorationSet;
    private readonly view: EditorView;
    private readonly getWidths: () => ManualIndentWidths;

    constructor(view: EditorView, getWidths: () => ManualIndentWidths) {
        this.view = view;
        this.getWidths = getWidths;
        activeManualIndentViews.add(view);
        this.decorations = buildDecorations(view, getWidths());
    }

    update(update: ViewUpdate): void {
        const widthsChanged = update.transactions.some(transaction =>
            transaction.effects.some(effect => effect.is(manualIndentWidthsChanged)),
        );
        if (update.docChanged || update.viewportChanged || widthsChanged) {
            this.decorations = buildDecorations(update.view, this.getWidths());
        }
    }

    destroy(): void {
        activeManualIndentViews.delete(this.view);
    }
}

export function refreshManualIndentViews(): void {
    for (const view of activeManualIndentViews) {
        view.dispatch({ effects: manualIndentWidthsChanged.of() });
    }
}

function lineAt(scan: ReturnType<typeof scanManualIndentMarkers>, position: number): ProseLine | undefined {
    return [...scan.lines, ...scan.blankLines].find(line => position >= line.from && position <= line.to);
}

function selectedLines(view: EditorView, scan: ReturnType<typeof scanManualIndentMarkers>): ProseLine[] {
    const selected = new Set<number>();
    for (const range of view.state.selection.ranges) {
        const start = view.state.doc.lineAt(range.from).number;
        let end = view.state.doc.lineAt(range.to).number;
        if (range.to > range.from && range.to === view.state.doc.line(end).from) end--;
        for (let number = start; number <= end; number++) selected.add(view.state.doc.line(number).from);
    }
    return [...scan.lines, ...scan.blankLines].filter(line => line.paragraphStart && selected.has(line.from));
}

function markerState(line: ProseLine): ManualIndentMarkerKind | 'auto' {
    return line.indentMarker?.kind || 'auto';
}

function changeForState(line: ProseLine, state: 'indent' | 'no-indent' | 'auto'): { from: number; to: number; insert: string } | null {
    const marker = line.indentMarker;
    const leading = line.text.match(/^[ \t]*/)?.[0].length ?? 0;
    const start = line.from + leading;
    const insert = state === 'indent' ? '{s:i}' : state === 'no-indent' ? '{s:n}' : '';
    if (marker && marker.kind === state) return null;
    if (!marker && !insert) return null;
    return { from: marker?.from ?? start, to: marker?.to ?? start, insert };
}

export function setParagraphIndent(view: EditorView, state: 'indent' | 'no-indent' | 'auto'): boolean {
    const scan = scanManualIndentMarkers(view.state.doc.toString());
    const lines = selectedLines(view, scan);
    if (!lines.length) return false;
    const changes = lines.map(line => changeForState(line, state)).filter((change): change is NonNullable<typeof change> => !!change);
    if (changes.length) view.dispatch({ changes });
    return true;
}

export function cycleParagraphIndent(view: EditorView): boolean {
    const scan = scanManualIndentMarkers(view.state.doc.toString());
    const lines = selectedLines(view, scan);
    if (!lines.length) return false;
    const changes = lines.map(line => {
        const current = markerState(line);
        const next = current === 'indent' ? 'auto' : current === 'no-indent' ? 'indent' : 'no-indent';
        return changeForState(line, next);
    }).filter((change): change is NonNullable<typeof change> => !!change);
    if (changes.length) view.dispatch({ changes });
    return true;
}

export function insertInlineSpacer(view: EditorView): boolean {
    const selection = view.state.selection.main;
    if (selection.from !== selection.to) return false;
    const scan = scanManualIndentMarkers(view.state.doc.toString());
    const line = lineAt(scan, selection.head);
    if (!line || !line.text.trim() || isManualIndentProtectedPosition(line.text, selection.head - line.from)) return false;
    view.dispatch({ changes: { from: selection.head, insert: '{s:t}' } });
    return true;
}

function isAtParagraphStart(line: ProseLine, position: number): boolean {
    const leading = line.text.match(/^[ \t]*/)?.[0].length ?? 0;
    const logicalStart = line.indentMarker?.to ?? line.from + leading;
    return line.paragraphStart && position <= logicalStart;
}

function deleteManualIndentMarker(view: EditorView, direction: 'backward' | 'forward'): boolean {
    const selection = view.state.selection.main;
    if (!selection.empty) return false;
    const position = selection.head;
    const scan = scanManualIndentMarkers(view.state.doc.toString());
    const target = scan.markers.find(marker => direction === 'backward'
            ? marker.from < position && marker.to >= position
            : marker.from <= position && marker.to > position);
    if (!target) return false;
    view.dispatch({ changes: { from: target.from, to: target.to, insert: '' } });
    return true;
}

function handleTab(view: EditorView, shift: boolean): boolean {
    const selection = view.state.selection.main;
    if (shift) {
        if (!cycleParagraphIndent(view)) return false;
    } else if (selection.from !== selection.to) {
        if (!setParagraphIndent(view, 'indent')) return false;
    } else {
        const scan = scanManualIndentMarkers(view.state.doc.toString());
        const line = lineAt(scan, selection.head);
        if (!line) return false;
        if (isAtParagraphStart(line, selection.head)) setParagraphIndent(view, 'indent');
        else if (!insertInlineSpacer(view)) return false;
    }
    return true;
}

export function createManualIndentExtension(
    getWidths: () => ManualIndentWidths,
    isTabIndentEnabled: () => boolean = () => true,
): Extension {
    const decorations = ViewPlugin.fromClass(class extends ManualIndentDecorations {
        constructor(view: EditorView) {
            super(view, getWidths);
        }
    }, { decorations: plugin => plugin.decorations });
    const indentKeys = Prec.highest(keymap.of([
        { key: 'Backspace', run: view => deleteManualIndentMarker(view, 'backward') },
        { key: 'Delete', run: view => deleteManualIndentMarker(view, 'forward') },
        { key: 'Tab', run: view => isTabIndentEnabled() ? handleTab(view, false) : false },
        { key: 'Shift-Tab', run: view => isTabIndentEnabled() ? handleTab(view, true) : false },
    ]));
    return [decorations, indentKeys];
}

export function renderManualIndentPreview(root: HTMLElement, widths: ManualIndentWidths): void {
    const paragraphNodes = root.querySelectorAll('p') as NodeListOf<Element>;
    for (const candidate of Array.from(paragraphNodes)) {
        if (!candidate.instanceOf(HTMLParagraphElement)) continue;
        const paragraph = candidate;
        if (paragraph.closest('blockquote, li, pre, code, .math, .math-inline, .math-block')) continue;
        const textNodes = collectEligibleTextNodes(paragraph);
        const firstText = textNodes.find(node => Boolean(node.textContent?.trim()));
        if (firstText?.textContent) {
            const state = firstText.textContent.match(/^[ \t]*(\{s:([in])\}|\u200c[ \t]+)/i);
            if (state) {
                paragraph.style.setProperty('text-indent', state[2] === 'n' ? '0' : widths.paragraph);
                firstText.textContent = firstText.textContent.slice(state[0].length);
                if (!paragraph.textContent?.trim() && !paragraph.querySelector('img, br, svg, video, audio, iframe')) {
                    paragraph.remove();
                    continue;
                }
            }
        }
        for (const textNode of textNodes) replaceInlineSpacers(textNode, widths.inline);
    }
}

function collectEligibleTextNodes(element: HTMLElement): Text[] {
    const document = element.ownerDocument;
    const walker = document.createTreeWalker(element, 4, {
        acceptNode(node) {
            const parent = node.parentElement;
            return parent?.closest('code, pre, .math, .math-inline, .math-block') ? 2 : 1;
        },
    });
    const result: Text[] = [];
    let node = walker.nextNode();
    while (node) {
        if (node.nodeType === Node.TEXT_NODE) result.push(node as Text);
        node = walker.nextNode();
    }
    return result;
}

function replaceInlineSpacers(textNode: Text, _width: string): void {
    const text = textNode.textContent || '';
    if (!text.includes('{s:t}')) return;
    const fragment = createFragment();
    let cursor = 0;
    const pattern = /\{s:t\}|\{s:i\}/g;
    let match: RegExpExecArray | null;
    while ((match = pattern.exec(text))) {
        if (match.index > cursor) fragment.append(textNode.ownerDocument.createTextNode(text.slice(cursor, match.index)));
        const spacer = textNode.ownerDocument.body.createSpan({
            cls: 'sl-inline-indent-spacer',
            attr: { 'aria-label': 'Inline spacing' },
        });
        spacer.remove();
        fragment.append(spacer);
        cursor = match.index + match[0].length;
    }
    if (cursor < text.length) fragment.append(textNode.ownerDocument.createTextNode(text.slice(cursor)));
    textNode.replaceWith(fragment);
}