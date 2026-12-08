import { Decoration, EditorView, ViewPlugin, WidgetType } from '@codemirror/view';
import type { DecorationSet, ViewUpdate } from '@codemirror/view';
import { scanCommentFragments } from '../components/CommentsPanel';

type CommentClickHandler = (view: EditorView, commentId: string) => void;

class PointCommentWidget extends WidgetType {
    constructor(
        private readonly id: string,
        private readonly comment: string,
        private readonly author: string,
    ) {
        super();
    }

    eq(other: WidgetType): boolean {
        return other instanceof PointCommentWidget
            && other.id === this.id
            && other.comment === this.comment
            && other.author === this.author;
    }

    toDOM(): HTMLElement {
        const label = this.author ? `Comment by ${this.author}: ${this.comment}` : `Comment: ${this.comment}`;
        const marker = activeDocument.body.createEl('span', {
            cls: 'sl-comment-marker',
            attr: {
                'data-comment-id': this.id,
                'aria-label': label,
                role: 'button',
                tabindex: '0',
                title: label,
            },
        });
        marker.remove();
        marker.addEventListener('keydown', (event) => {
            if (event.key !== 'Enter' && event.key !== ' ') return;
            event.preventDefault();
            marker.click();
        });
        return marker;
    }
}

function buildCommentDecorations(view: EditorView): DecorationSet {
    const decorations: ReturnType<typeof Decoration.range>[] = [];
    const hiddenDefinitions = new Set<string>();
    const source = view.state.doc.toString();

    for (const fragment of scanCommentFragments(source)) {
        if (fragment.format === 'markdown'
            && fragment.definitionStart !== undefined
            && fragment.definitionEnd !== undefined) {
            const key = `${fragment.definitionStart}:${fragment.definitionEnd}`;
            if (!hiddenDefinitions.has(key)) {
                decorations.push(Decoration.replace({}).range(fragment.definitionStart, fragment.definitionEnd));
                hiddenDefinitions.add(key);
            }
        }
        if (fragment.kind === 'point') {
            decorations.push(Decoration.replace({
                widget: new PointCommentWidget(fragment.id, fragment.comment, fragment.author),
            }).range(fragment.openStart, fragment.closeEnd));
            continue;
        }

        decorations.push(Decoration.replace({}).range(fragment.openStart, fragment.openEnd));
        decorations.push(Decoration.mark({
            class: 'sl-comment-highlight',
            attributes: { 'data-comment-id': fragment.id },
        }).range(fragment.openEnd, fragment.closeStart));
        decorations.push(Decoration.replace({}).range(fragment.closeStart, fragment.closeEnd));
    }

    return decorations.length > 0 ? Decoration.set(decorations, true) : Decoration.none;
}

class CommentDecorations {
    decorations: DecorationSet;
    private readonly view: EditorView;
    private readonly onCommentClick: CommentClickHandler;
    private readonly handleClick = (event: MouseEvent): void => {
        if (event.button !== 0 || event.ctrlKey || event.metaKey || event.shiftKey || event.altKey) return;

        const eventTarget = event.target as Node | null;
        const target = eventTarget && typeof (eventTarget as Element).closest === 'function'
            ? eventTarget as Element
            : eventTarget?.parentElement;
        const marker = target?.closest<HTMLElement>(
            '.sl-comment-highlight[data-comment-id], .sl-comment-marker[data-comment-id]',
        );
        const commentId = marker?.dataset.commentId || this.findCommentAtClick(event);
        if (commentId) this.onCommentClick(this.view, commentId);
    };

    constructor(view: EditorView, onCommentClick: CommentClickHandler) {
        this.view = view;
        this.onCommentClick = onCommentClick;
        this.decorations = buildCommentDecorations(view);
        view.dom.addEventListener('click', this.handleClick, true);
    }

    update(update: ViewUpdate): void {
        if (update.docChanged) this.decorations = buildCommentDecorations(update.view);
    }

    destroy(): void {
        this.view.dom.removeEventListener('click', this.handleClick, true);
    }

    private findCommentAtClick(event: MouseEvent): string | undefined {
        const position = this.view.posAtCoords({ x: event.clientX, y: event.clientY });
        if (position === null) return undefined;
        return scanCommentFragments(this.view.state.doc.toString()).find((fragment) => (
            fragment.kind === 'range'
                ? position >= fragment.openEnd && position <= fragment.closeStart
                : position >= fragment.openStart && position <= fragment.closeEnd
        ))?.id;
    }
}

export function createCommentEditorExtension(onCommentClick: CommentClickHandler): ReturnType<typeof ViewPlugin.fromClass> {
    return ViewPlugin.fromClass(class extends CommentDecorations {
        constructor(view: EditorView) {
            super(view, onCommentClick);
        }
    }, {
        decorations: (plugin) => plugin.decorations,
    });
}