 
/**
 * RelationshipMap — interactive SVG graph of character relationships.
 *
 * Parses allies / enemies / family fields and renders
 * a force-directed-style graph using simple spring physics.
 */

import type { Character } from '../models/Character';
import { RELATION_BASE_TYPE_BY_CATEGORY, getRoleDisplay } from '../models/Character';
import { applyStaticStyleClasses } from '../utils/staticStyles';

export type RelationshipType = 'ally' | 'enemy' | 'romantic' | 'family' | 'mentor' | 'other';

export interface CharacterRelationship {
    from: string;
    to: string;
    type: RelationshipType;
    label?: string;
}

interface GraphNode {
    id: string;
    label: string;
    role?: string;
    x: number;
    y: number;
    vx: number;
    vy: number;
    /** Is this character matched to a full Character file? */
    hasProfile: boolean;
}

interface GraphEdge {
    source: string;
    target: string;
    type: RelationshipType;
    label?: string;
    twoWay?: boolean;
    relationId?: string;
    relationType?: string;
    inverseType?: string;
}

/** Read a CSS custom property from the body, falling back to the provided default */
function resolveThemeColor(varName: string, fallback: string): string {
    const val = getComputedStyle(activeDocument.body).getPropertyValue(varName).trim();
    return val || fallback;
}

function getEdgeColors(): Record<RelationshipType, string> {
    return {
        ally: resolveThemeColor('--sl-rel-ally', '#4CAF50'),
        enemy: resolveThemeColor('--sl-rel-enemy', '#F44336'),
        romantic: resolveThemeColor('--sl-rel-romantic', '#E91E63'),
        family: resolveThemeColor('--sl-rel-family', '#FF9800'),
        mentor: resolveThemeColor('--sl-rel-mentor', '#9C27B0'),
        other: resolveThemeColor('--sl-rel-other', '#9E9E9E'),
    };
}

const EDGE_DASHES: Record<RelationshipType, string> = {
    ally: '',
    enemy: '6,3',
    romantic: '2,4',
    family: '',
    mentor: '8,3,2,3',
    other: '4,4',
};

const EDGE_STYLE_LABELS: Record<RelationshipType, string> = {
    ally: 'solid',
    enemy: 'dashed',
    romantic: 'dotted',
    family: 'solid',
    mentor: 'dash-dot',
    other: 'dashed',
};

/**
 * Renders an interactive relationship map inside the given container.
 */
export class RelationshipMap {
    private container: HTMLElement;
    private characters: Character[];
    private nodes: GraphNode[] = [];
    private edges: GraphEdge[] = [];
    private svg: SVGSVGElement | null = null;
    private wrapper: HTMLElement | null = null;
    private width = 800;
    private height = 500;
    private animFrame = 0;
    private dragging: GraphNode | null = null;
    private panX = 0;
    private panY = 0;
    private isPanning = false;
    private panStart = { x: 0, y: 0 };
    private zoom = 1;
    private onSelectCharacter?: (name: string) => void;
    private lastNodeClick: { id: string; timestamp: number } | null = null;
    private resizeObserver: ResizeObserver | null = null;
    private aliasMap: Map<string, string>;
    /** Issue #222 — relationship types currently hidden by the user. */
    private hiddenTypes: Set<RelationshipType> = new Set();

    constructor(
        container: HTMLElement,
        characters: Character[],
        onSelectCharacter?: (name: string) => void,
        aliasMap?: Map<string, string>,
    ) {
        this.container = container;
        this.characters = characters;
        this.onSelectCharacter = onSelectCharacter;
        this.aliasMap = aliasMap || this.buildAliasMap();
    }

    render(): void {
        this.container.empty();
        this.lastNodeClick = null;

        // Build graph data
        this.buildGraph();

        if (this.nodes.length === 0) {
            const empty = this.container.createDiv('relationship-map-empty');
            empty.createEl('p', { text: 'No relationships to display. Add allies, enemies, or romantic history to your characters.' });
            return;
        }

        // Legend — Issue #222: each item is a toggle that shows/hides that
        // relationship type. Clicking re-renders the SVG immediately.
        const legend = this.container.createDiv('relationship-map-legend');
        const edgeColors = getEdgeColors();
        for (const [type, color] of Object.entries(edgeColors) as Array<[RelationshipType, string]>) {
            const item = legend.createDiv('relationship-map-legend-item');
            item.classList.add('relationship-map-legend-toggle');
            const isHidden = this.hiddenTypes.has(type);
            if (isHidden) item.classList.add('is-off');
            const swatch = item.createSpan({ cls: 'relationship-map-legend-swatch' });
            const dashPattern = EDGE_DASHES[type]
                ? EDGE_DASHES[type].split(',').map(Number).filter(Number.isFinite)
                : [];
            let dashOffset = 0;
            const dashStops = dashPattern.map((length, index) => {
                const start = dashOffset;
                dashOffset += length;
                return `${index % 2 === 0 ? color : 'transparent'} ${start}px ${dashOffset}px`;
            });
            applyStaticStyleClasses(swatch, [{ property: "width", className: "sl-generated-style-width-24px" }, { property: "height", className: "sl-generated-style-height-2px" }, { property: "flex", className: "sl-generated-style-flex-0-0-24px" }], {
                background: isHidden
                    ? 'transparent'
                    : dashStops.length
                        ? `repeating-linear-gradient(90deg, ${dashStops.join(', ')})`
                        : color,
            });
            item.createSpan({ text: `${type.charAt(0).toUpperCase() + type.slice(1)} (${EDGE_STYLE_LABELS[type]})` });
            item.addEventListener('click', () => {
                if (this.hiddenTypes.has(type)) {
                    this.hiddenTypes.delete(type);
                } else {
                    this.hiddenTypes.add(type);
                }
                this.render();
            });
        }

        const directionLegend = this.container.createDiv('relationship-map-direction-legend');
        const reciprocalKey = directionLegend.createSpan('relationship-map-direction-key');
        reciprocalKey.createEl('strong', { text: '\u2194' });
        reciprocalKey.createSpan({ text: ' Reverse relationship present' });
        const oneSidedKey = directionLegend.createSpan('relationship-map-direction-key');
        oneSidedKey.createEl('strong', { text: '\u2192' });
        oneSidedKey.createSpan({ text: ' One-way or reverse relationship missing' });

        // SVG container
        const wrapper = this.container.createDiv('relationship-map-wrapper');
        this.wrapper = wrapper;
        const rect = wrapper.getBoundingClientRect();
        this.width = Math.max(600, rect.width || 800);
        this.height = Math.max(400, rect.height || 500);

        const svgNS = 'http://www.w3.org/2000/svg';
        this.svg = activeDocument.createElementNS(svgNS, 'svg');
        this.svg.setAttribute('width', '100%');
        this.svg.setAttribute('height', '100%');
        this.svg.setAttribute('viewBox', `0 0 ${this.width} ${this.height}`);
        this.svg.classList.add('relationship-map-svg');
        wrapper.appendChild(this.svg);

        // Resize observer — update dimensions when container changes
        this.resizeObserver = new ResizeObserver((entries) => {
            for (const entry of entries) {
                const cr = entry.contentRect;
                if (cr.width > 0 && cr.height > 0) {
                    this.width = Math.max(600, cr.width);
                    this.height = Math.max(400, cr.height);
                    if (this.svg) {
                        this.svg.setAttribute('viewBox', `0 0 ${this.width} ${this.height}`);
                    }
                    this.renderSVG();
                }
            }
        });
        this.resizeObserver.observe(wrapper);

        // Pan support
        this.svg.addEventListener('mousedown', (e) => {
            if (e.target === this.svg) {
                this.isPanning = true;
                this.panStart = { x: e.clientX - this.panX, y: e.clientY - this.panY };
            }
        });
        window.addEventListener('mousemove', (e) => {
            if (this.isPanning) {
                this.panX = e.clientX - this.panStart.x;
                this.panY = e.clientY - this.panStart.y;
                this.renderSVG();
            }
        });
        window.addEventListener('mouseup', () => { this.isPanning = false; });

        // Zoom support (mouse wheel)
        this.svg.addEventListener('wheel', (e) => {
            e.preventDefault();
            const factor = e.deltaY < 0 ? 1.1 : 0.9;
            const newZoom = Math.min(5, Math.max(0.2, this.zoom * factor));
            // Zoom toward cursor position
            const svgRect = this.svg!.getBoundingClientRect();
            const mx = e.clientX - svgRect.left;
            const my = e.clientY - svgRect.top;
            this.panX = mx - (mx - this.panX) * (newZoom / this.zoom);
            this.panY = my - (my - this.panY) * (newZoom / this.zoom);
            this.zoom = newZoom;
            this.renderSVG();
        }, { passive: false });

        // Start simulation
        this.runSimulation();
    }

    destroy(): void {
        if (this.animFrame) window.cancelAnimationFrame(this.animFrame);
        this.animFrame = 0;
        if (this.resizeObserver) {
            this.resizeObserver.disconnect();
            this.resizeObserver = null;
        }
    }

    // ── Graph building ─────────────────────────────────

    private buildGraph(): void {
        const nodeMap = new Map<string, GraphNode>();
        const edgeList: GraphEdge[] = [];

        // Create nodes for all characters with profiles
        for (const char of this.characters) {
            const canonicalName = this.resolveName(char.name);
            const key = canonicalName.toLowerCase();
            if (!nodeMap.has(key)) {
                nodeMap.set(key, {
                    id: key,
                    label: canonicalName,
                    role: getRoleDisplay(char.role) || undefined,
                    x: this.width / 2 + (Math.random() - 0.5) * this.width * 0.6,
                    y: this.height / 2 + (Math.random() - 0.5) * this.height * 0.6,
                    vx: 0,
                    vy: 0,
                    hasProfile: true,
                });
            }
        }

        // Parse relationships from structured rows
        for (const char of this.characters) {
            const fromKey = this.resolveName(char.name).toLowerCase();
            if (Array.isArray(char.relations)) {
                for (const relation of char.relations) {
                    const baseType = RELATION_BASE_TYPE_BY_CATEGORY[relation.category] || 'other';
                    const name = relation.target?.trim();
                    if (!name) continue;
                    const target = this.resolveName(name);
                    this.ensureNode(nodeMap, target);
                    edgeList.push({
                        source: fromKey,
                        target: target.toLowerCase(),
                        type: baseType,
                        twoWay: relation.twoWay !== false,
                        relationId: relation.relationId,
                        relationType: relation.type,
                        inverseType: relation.inverseType || relation.type,
                    });
                }
            }

            // Legacy free-text family/background field may contain relatives by name.
            if (char.family) {
                for (const name of this.parseNames(char.family)) {
                    const target = this.resolveName(name);
                    this.ensureNode(nodeMap, target);
                    edgeList.push({ source: fromKey, target: target.toLowerCase(), type: 'family' });
                }
            }
        }

        // Show reciprocal arrows only when the matching reverse row exists,
        // rather than inferring it from the source row's twoWay preference.
        for (const edge of edgeList) {
            if (!edge.relationType) continue;
            edge.twoWay = edgeList.some(candidate => {
                if (candidate === edge
                    || candidate.source !== edge.target
                    || candidate.target !== edge.source
                    || candidate.type !== edge.type
                    || !candidate.relationType) return false;
                if (edge.relationId && candidate.relationId) {
                    return edge.relationId === candidate.relationId;
                }
                return candidate.relationType === edge.inverseType
                    && candidate.inverseType === edge.relationType;
            });
        }

        // Deduplicate reciprocal edges while keeping each one-sided direction.
        const edgeSet = new Set<string>();
        const deduped: GraphEdge[] = [];
        for (const e of edgeList) {
            const fwd = `${e.source}|${e.target}|${e.type}`;
            const rev = `${e.target}|${e.source}|${e.type}`;
            if (!edgeSet.has(fwd) && (e.twoWay === false || !edgeSet.has(rev))) {
                edgeSet.add(fwd);
                deduped.push(e);
            }
        }

        this.nodes = Array.from(nodeMap.values());
        this.edges = deduped;
    }

    private ensureNode(map: Map<string, GraphNode>, name: string): void {
        const key = name.toLowerCase();
        if (!map.has(key)) {
            map.set(key, {
                id: key,
                label: name,
                x: this.width / 2 + (Math.random() - 0.5) * this.width * 0.6,
                y: this.height / 2 + (Math.random() - 0.5) * this.height * 0.6,
                vx: 0,
                vy: 0,
                hasProfile: false,
            });
        }
    }

    private buildAliasMap(): Map<string, string> {
        const aliases = new Map<string, string>();
        for (const char of this.characters) aliases.set(char.name.toLowerCase(), char.name);
        for (const char of this.characters) {
            if (!char.nickname) continue;
            for (const nickname of char.nickname.split(/[,;\n]/).map(value => value.trim()).filter(Boolean)) {
                aliases.set(nickname.toLowerCase(), char.name);
            }
        }
        return aliases;
    }

    private resolveName(value: string): string {
        const cleaned = this.cleanReference(value);
        return this.aliasMap.get(cleaned.toLowerCase()) || cleaned;
    }

    private cleanReference(value: string): string {
        const trimmed = value.trim();
        const match = trimmed.match(/^\[\[([^\]]+)\]\]$/);
        if (!match) return trimmed;
        const inner = match[1];
        const [target, display] = inner.split('|', 2).map(part => part.trim());
        const targetName = target.split('#')[0].split('/').pop()?.trim() || target;
        return this.aliasMap.get(targetName.toLowerCase())
            || this.aliasMap.get((display || '').toLowerCase())
            || display
            || targetName;
    }

    /**
     * Parse a free-text field into individual names.
     * Handles comma-separated, [[wikilinks]], and lines.
     */
    private parseNames(text: string): string[] {
        // Strip wikilinks
        let cleaned = text.replace(/\[\[([^\]]+)\]\]/g, '$1');
        // Split on commas, semicolons, newlines, "and"
        const parts = cleaned.split(/[,;\n]|\band\b/i);
        return parts
            .map(p => p.trim())
            .filter(p => p.length > 0 && p.length < 60);
    }

    // ── Simulation & rendering ─────────────────────────

    private runSimulation(): void {
        let iterations = 0;
        const maxIterations = 300;

        const tick = () => {
            if (!this.svg) return;
            iterations++;

            // Physics step
            this.applyForces();

            // Update node positions
            for (const node of this.nodes) {
                if (node === this.dragging) continue;
                node.x += node.vx;
                node.y += node.vy;
                node.vx *= 0.85; // damping
                node.vy *= 0.85;
                // Keep in bounds
                node.x = Math.max(40, Math.min(this.width - 40, node.x));
                node.y = Math.max(40, Math.min(this.height - 40, node.y));
            }

            this.renderSVG();

            if (iterations < maxIterations) {
                this.animFrame = window.requestAnimationFrame(tick);
            }
        };

        this.animFrame = window.requestAnimationFrame(tick);
    }

    private applyForces(): void {
        const repulsion = 3000;
        const springLength = 120;
        const springK = 0.02;
        const centerGravity = 0.001;

        // Repulsion between all nodes
        for (let i = 0; i < this.nodes.length; i++) {
            for (let j = i + 1; j < this.nodes.length; j++) {
                const a = this.nodes[i];
                const b = this.nodes[j];
                const dx = b.x - a.x;
                const dy = b.y - a.y;
                const dist = Math.max(1, Math.sqrt(dx * dx + dy * dy));
                const force = repulsion / (dist * dist);
                const fx = (dx / dist) * force;
                const fy = (dy / dist) * force;
                a.vx -= fx;
                a.vy -= fy;
                b.vx += fx;
                b.vy += fy;
            }
        }

        // Spring forces along edges
        for (const edge of this.edges) {
            const a = this.nodes.find(n => n.id === edge.source);
            const b = this.nodes.find(n => n.id === edge.target);
            if (!a || !b) continue;
            const dx = b.x - a.x;
            const dy = b.y - a.y;
            const dist = Math.max(1, Math.sqrt(dx * dx + dy * dy));
            const displacement = dist - springLength;
            const force = springK * displacement;
            const fx = (dx / dist) * force;
            const fy = (dy / dist) * force;
            a.vx += fx;
            a.vy += fy;
            b.vx -= fx;
            b.vy -= fy;
        }

        // Center gravity
        for (const node of this.nodes) {
            node.vx += (this.width / 2 - node.x) * centerGravity;
            node.vy += (this.height / 2 - node.y) * centerGravity;
        }
    }

    private renderSVG(): void {
        if (!this.svg) return;
        const svgNS = 'http://www.w3.org/2000/svg';

        // Clear and re-draw (simple approach — works fine for < 100 nodes)
        while (this.svg.firstChild) this.svg.removeChild(this.svg.firstChild);

        const edgeColors = getEdgeColors();
        const defs = activeDocument.createElementNS(svgNS, 'defs');
        this.svg.appendChild(defs);

        // Transform group for panning + zoom
        const g = activeDocument.createElementNS(svgNS, 'g');
        g.setAttribute('transform', `translate(${this.panX},${this.panY}) scale(${this.zoom})`);
        this.svg.appendChild(g);

        // Draw edges
        for (const [index, edge] of this.edges.entries()) {
            // Issue #222 — skip edges whose type the user has toggled off.
            if (this.hiddenTypes.has(edge.type)) continue;
            const a = this.nodes.find(n => n.id === edge.source);
            const b = this.nodes.find(n => n.id === edge.target);
            if (!a || !b) continue;

            const dx = b.x - a.x;
            const dy = b.y - a.y;
            const distance = Math.max(1, Math.sqrt(dx * dx + dy * dy));
            const unitX = dx / distance;
            const unitY = dy / distance;
            const sourceRadius = a.hasProfile ? 18 : 12;
            const targetRadius = b.hasProfile ? 18 : 12;
            const line = activeDocument.createElementNS(svgNS, 'line');
            line.setAttribute('x1', String(a.x + unitX * sourceRadius));
            line.setAttribute('y1', String(a.y + unitY * sourceRadius));
            line.setAttribute('x2', String(b.x - unitX * targetRadius));
            line.setAttribute('y2', String(b.y - unitY * targetRadius));
            line.setAttribute('stroke', edgeColors[edge.type]);
            line.setAttribute('stroke-width', '2');
            if (EDGE_DASHES[edge.type]) {
                line.setAttribute('stroke-dasharray', EDGE_DASHES[edge.type]);
            }
            if (edge.twoWay === false) {
                const markerId = `relationship-map-arrow-${index}`;
                const marker = activeDocument.createElementNS(svgNS, 'marker');
                marker.setAttribute('id', markerId);
                marker.setAttribute('markerWidth', '8');
                marker.setAttribute('markerHeight', '8');
                marker.setAttribute('refX', '8');
                marker.setAttribute('refY', '4');
                marker.setAttribute('orient', 'auto');
                marker.setAttribute('markerUnits', 'userSpaceOnUse');
                const path = activeDocument.createElementNS(svgNS, 'path');
                path.setAttribute('d', 'M 0 0 L 8 4 L 0 8 z');
                path.setAttribute('fill', edgeColors[edge.type]);
                marker.appendChild(path);
                defs.appendChild(marker);
                line.setAttribute('marker-end', `url(#${markerId})`);
            }
            g.appendChild(line);

            // Edge label at midpoint
            if (edge.label) {
                const text = activeDocument.createElementNS(svgNS, 'text');
                text.setAttribute('x', String((a.x + b.x) / 2));
                text.setAttribute('y', String((a.y + b.y) / 2 - 6));
                text.setAttribute('text-anchor', 'middle');
                text.setAttribute('fill', edgeColors[edge.type]);
                text.setAttribute('font-size', '10');
                text.textContent = edge.label;
                g.appendChild(text);
            }
        }

        // Draw nodes
        for (const node of this.nodes) {
            // Circle
            const circle = activeDocument.createElementNS(svgNS, 'circle');
            circle.setAttribute('cx', String(node.x));
            circle.setAttribute('cy', String(node.y));
            circle.setAttribute('r', node.hasProfile ? '18' : '12');
            circle.setAttribute('fill', node.hasProfile
                ? 'var(--interactive-accent)'
                : 'var(--background-modifier-border)');
            circle.setAttribute('stroke', 'var(--background-primary)');
            circle.setAttribute('stroke-width', '2');
            circle.classList.add('relationship-map-node');

            // Drag support
            circle.addEventListener('mousedown', (e) => {
                if (e.button !== 0) return;
                e.stopPropagation();
                this.dragging = node;
                const startX = e.clientX;
                const startY = e.clientY;
                let wasDragged = false;
                const onMove = (me: MouseEvent) => {
                    if (!this.svg) return;
                    if (Math.hypot(me.clientX - startX, me.clientY - startY) > 5) wasDragged = true;
                    const svgRect = this.svg.getBoundingClientRect();
                    node.x = (me.clientX - svgRect.left - this.panX) / this.zoom;
                    node.y = (me.clientY - svgRect.top - this.panY) / this.zoom;
                    this.renderSVG();
                };
                const onUp = () => {
                    this.dragging = null;
                    window.removeEventListener('mousemove', onMove);
                    window.removeEventListener('mouseup', onUp);
                    if (wasDragged) {
                        this.lastNodeClick = null;
                    } else if (node.hasProfile) {
                        this.registerNodeClick(node);
                    }
                };
                window.addEventListener('mousemove', onMove);
                window.addEventListener('mouseup', onUp);
            });

            g.appendChild(circle);

            // Label
            const text = activeDocument.createElementNS(svgNS, 'text');
            text.setAttribute('x', String(node.x));
            text.setAttribute('y', String(node.y + (node.hasProfile ? 30 : 24)));
            text.setAttribute('text-anchor', 'middle');
            text.setAttribute('fill', 'var(--text-normal)');
            text.setAttribute('font-size', node.hasProfile ? '12' : '10');
            text.setAttribute('font-weight', node.hasProfile ? '600' : '400');
            text.textContent = node.label;
            g.appendChild(text);

            // Role badge
            if (node.role && node.hasProfile) {
                const badge = activeDocument.createElementNS(svgNS, 'text');
                badge.setAttribute('x', String(node.x));
                badge.setAttribute('y', String(node.y - 24));
                badge.setAttribute('text-anchor', 'middle');
                badge.setAttribute('fill', 'var(--text-muted)');
                badge.setAttribute('font-size', '9');
                badge.textContent = node.role;
                g.appendChild(badge);
            }
        }
    }

    private registerNodeClick(node: GraphNode): void {
        const now = Date.now();
        if (this.lastNodeClick?.id === node.id && now - this.lastNodeClick.timestamp <= 450) {
            this.lastNodeClick = null;
            this.onSelectCharacter?.(node.label);
            return;
        }
        this.lastNodeClick = { id: node.id, timestamp: now };
    }
}
 
