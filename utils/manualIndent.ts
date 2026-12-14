export type ManualIndentMarkerKind = 'indent' | 'no-indent' | 'spacer';

export interface ManualIndentMarker {
    from: number;
    to: number;
    kind: ManualIndentMarkerKind;
}

export interface ProseLine {
    from: number;
    to: number;
    text: string;
    paragraphStart: boolean;
    indentMarker?: ManualIndentMarker;
}

export interface ManualIndentScan {
    lines: ProseLine[];
    blankLines: ProseLine[];
    markers: ManualIndentMarker[];
}

function inlineCodeRanges(line: string): Array<[number, number]> {
    const ranges: Array<[number, number]> = [];
    let cursor = 0;
    while (cursor < line.length) {
        const opening = line.indexOf('`', cursor);
        if (opening < 0) break;
        let delimiterEnd = opening;
        while (line[delimiterEnd] === '`') delimiterEnd++;
        const delimiter = line.slice(opening, delimiterEnd);
        let closing = line.indexOf(delimiter, delimiterEnd);
        while (closing >= 0 && line[closing - 1] === '`') closing = line.indexOf(delimiter, closing + delimiter.length);
        if (closing < 0) {
            cursor = delimiterEnd;
            continue;
        }
        ranges.push([opening, closing + delimiter.length]);
        cursor = closing + delimiter.length;
    }
    return ranges;
}

function inlineMathRanges(line: string): Array<[number, number]> {
    const ranges: Array<[number, number]> = [];
    const pattern = /(^|[^\\])(\$\$?|\\\(|\\\[)/g;
    let opening: RegExpExecArray | null;
    while ((opening = pattern.exec(line))) {
        const openingStart = opening.index + opening[1].length;
        const openingDelimiter = opening[2];
        const delimiter = openingDelimiter === '\\(' ? '\\)' : openingDelimiter === '\\[' ? '\\]' : openingDelimiter;
        const closing = line.indexOf(delimiter, pattern.lastIndex);
        if (closing < 0) continue;
        ranges.push([openingStart, closing + delimiter.length]);
        pattern.lastIndex = closing + delimiter.length;
    }
    return ranges;
}

function intersects(range: [number, number], from: number, to: number): boolean {
    return from < range[1] && to > range[0];
}

function isExcludedBlockLine(text: string): boolean {
    const trimmed = text.trim();
    return /^\s{0,3}(?:#{1,6}\s|>|[-+*]\s|\d+[.)]\s|(?:-{3,}|\*{3,}|_{3,})\s*$)/.test(text)
        || /^\s{4,}\S/.test(text)
        || /^\t/.test(text)
        || /^\s*<!--/.test(text)
        || /^\s*<(?:div|table|pre|script|style|iframe|details|ul|ol|li)(?:\s|>|\/)/i.test(text)
        || trimmed.startsWith('|') && trimmed.endsWith('|');
}

export function scanManualIndentMarkers(markdown: string): ManualIndentScan {
    const lines: ProseLine[] = [];
    const blankLines: ProseLine[] = [];
    const markers: ManualIndentMarker[] = [];
    let offset = 0;
    let lineIndex = 0;
    let frontmatter = false;
    let frontmatterSeen = false;
    let fence: { char: string; length: number } | null = null;
    let inMath = false;
    let inParagraph = false;
    let htmlBlock = false;
    let lastLineStructural = false;

    while (offset <= markdown.length) {
        const newline = markdown.indexOf('\n', offset);
        const rawEnd = newline < 0 ? markdown.length : newline;
        const contentEnd = rawEnd > offset && markdown[rawEnd - 1] === '\r' ? rawEnd - 1 : rawEnd;
        const text = markdown.slice(offset, contentEnd);
        const from = offset;
        const to = contentEnd;
        offset = newline < 0 ? markdown.length + 1 : newline + 1;

        if (lineIndex === 0 && text.trim() === '---') {
            frontmatter = true;
            frontmatterSeen = true;
            lastLineStructural = true;
            lineIndex++;
            continue;
        }
        if (frontmatter) {
            if (text.trim() === '---' || text.trim() === '...') frontmatter = false;
            lastLineStructural = true;
            lineIndex++;
            continue;
        }

        const fenceMatch = text.match(/^ {0,3}(`{3,}|~{3,})/);
        if (fence) {
            const close = text.match(/^ {0,3}(`+|~+)[ \t]*$/);
            if (close && close[1][0] === fence.char && close[1].length >= fence.length) fence = null;
            lastLineStructural = true;
            lineIndex++;
            continue;
        }
        if (fenceMatch) {
            fence = { char: fenceMatch[1][0], length: fenceMatch[1].length };
            inParagraph = false;
            lastLineStructural = true;
            lineIndex++;
            continue;
        }

        if (/^\s*\$\$\s*$/.test(text)) {
            inMath = !inMath;
            inParagraph = false;
            lastLineStructural = true;
            lineIndex++;
            continue;
        }
        if (inMath) {
            lastLineStructural = true;
            lineIndex++;
            continue;
        }
        if (htmlBlock) {
            if (/<\/(?:div|table|pre|script|style|iframe|details|ul|ol)>/i.test(text)) htmlBlock = false;
            lastLineStructural = true;
            lineIndex++;
            continue;
        }
        if (/^\s*<(?:div|table|pre|script|style|iframe|details|ul|ol)(?:\s|>|\/)/i.test(text)) {
            htmlBlock = !/<\/(?:div|table|pre|script|style|iframe|details|ul|ol)>/i.test(text);
            inParagraph = false;
            lastLineStructural = true;
            lineIndex++;
            continue;
        }

        if (!text.trim()) {
            const codeIndentedBlank = /^(?: {4,}|\t)/.test(text);
            if (!lastLineStructural && !codeIndentedBlank) blankLines.push({ from, to, text, paragraphStart: true });
            if (codeIndentedBlank) lastLineStructural = true;
            inParagraph = false;
            lineIndex++;
            continue;
        }
        if (isExcludedBlockLine(text)) {
            inParagraph = false;
            lastLineStructural = true;
            lineIndex++;
            continue;
        }

        const paragraphStart = !inParagraph;
        inParagraph = true;
        lastLineStructural = false;
        const line: ProseLine = { from, to, text, paragraphStart };
        const leading = text.match(/^[ \t]*/)?.[0].length ?? 0;
        const stateMatch = text.slice(leading).match(/^\{s:([in])\}/);
        if (stateMatch) {
            const marker: ManualIndentMarker = {
                from: from + leading,
                to: from + leading + stateMatch[0].length,
                kind: stateMatch[1] === 'i' ? 'indent' : 'no-indent',
            };
            if (paragraphStart) {
                line.indentMarker = marker;
                markers.push(marker);
            } else {
                markers.push({ ...marker, kind: stateMatch[1] === 'i' ? 'spacer' : 'no-indent' });
            }
        }
        if (paragraphStart && !stateMatch) {
            const legacyMatch = text.slice(leading).match(/^\u200c(?=[ \t])/i);
            if (legacyMatch) {
                const legacyWhitespace = text.slice(leading + 1).match(/^[ \t]+/)?.[0].length ?? 0;
                const marker: ManualIndentMarker = {
                    from: from + leading,
                    to: from + leading + 1 + legacyWhitespace,
                    kind: 'indent',
                };
                line.indentMarker = marker;
                markers.push(marker);
            }
        }

        const protectedRanges = [...inlineCodeRanges(text), ...inlineMathRanges(text)];
        const spacerPattern = /\{s:t\}/g;
        let match: RegExpExecArray | null;
        while ((match = spacerPattern.exec(text))) {
            const markerFrom = from + match.index;
            const markerTo = markerFrom + match[0].length;
            if (protectedRanges.some(range => intersects(range, match!.index, match!.index + match![0].length))) continue;
            if (line.indentMarker && intersects([line.indentMarker.from, line.indentMarker.to], markerFrom, markerTo)) continue;
            markers.push({ from: markerFrom, to: markerTo, kind: 'spacer' });
        }

        lines.push(line);
        lineIndex++;
        if (newline < 0) break;
    }

    void frontmatterSeen;
    markers.sort((left, right) => left.from - right.from);
    return { lines, blankLines, markers };
}

export function isManualIndentProtectedPosition(line: string, position: number): boolean {
    return [...inlineCodeRanges(line), ...inlineMathRanges(line)].some(range => position >= range[0] && position <= range[1]);
}

export function stripManualIndentMarkers(markdown: string): string {
    const markers = scanManualIndentMarkers(markdown).markers;
    let result = markdown;
    for (const marker of markers.reverse()) result = result.slice(0, marker.from) + result.slice(marker.to);
    return result;
}

export function normalizeIndentWidth(value: string | undefined, fallback: string): string {
    const candidate = value?.trim() || fallback;
    return /^(?:\d+(?:\.\d+)?|\.\d+)(?:px|em|rem|pt|in|cm|mm|%)$/i.test(candidate) ? candidate : fallback;
}

export function cssLengthToPoints(value: string, fontSize: number): number {
    const match = value.match(/^((?:\d+(?:\.\d+)?|\.\d+))(px|em|rem|pt|in|cm|mm|%)$/i);
    if (!match) return fontSize * 2;
    const amount = Number(match[1]);
    switch (match[2].toLowerCase()) {
        case 'px': return amount * 0.75;
        case 'em':
        case 'rem': return amount * fontSize;
        case 'pt': return amount;
        case 'in': return amount * 72;
        case 'cm': return amount * 72 / 2.54;
        case 'mm': return amount * 72 / 25.4;
        case '%': return amount / 100 * fontSize;
        default: return fontSize * 2;
    }
}