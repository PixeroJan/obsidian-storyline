export interface StaticStyleClass {
    property: string;
    className: string;
}

const appliedStyleClasses = new WeakMap<HTMLElement, Map<string, string>>();

function toCssPropertyName(property: string): string {
    if (property.startsWith('--')) return property;
    if (property === 'cssFloat') return 'float';
    return property
        .replace(/[A-Z]/g, character => `-${character.toLowerCase()}`)
        .replace(/^(ms|moz|webkit|o)-/, '-$1-');
}

function clearAppliedStyleClass(element: HTMLElement, property: string): void {
    const activeClasses = appliedStyleClasses.get(element);
    const previousClass = activeClasses?.get(property);
    if (previousClass) element.classList.remove(previousClass);
    activeClasses?.delete(property);
    if (activeClasses?.size === 0) appliedStyleClasses.delete(element);
}

export function applyStaticStyleClasses(
    element: HTMLElement | null | undefined,
    staticStyles: readonly StaticStyleClass[],
    dynamicStyles?: Partial<CSSStyleDeclaration>,
): void {
    if (!element) return;

    const changedProperties = new Set(staticStyles.map(style => style.property));
    for (const property of Object.keys(dynamicStyles ?? {})) {
        changedProperties.add(toCssPropertyName(property));
    }

    for (const property of changedProperties) clearAppliedStyleClass(element, property);

    if (staticStyles.length > 0) {
        let nextClasses = appliedStyleClasses.get(element);
        if (!nextClasses) {
            nextClasses = new Map();
            appliedStyleClasses.set(element, nextClasses);
        }
        for (const style of staticStyles) {
            element.classList.add(style.className);
            nextClasses.set(style.property, style.className);
        }
    }

    if (dynamicStyles) element.setCssStyles(dynamicStyles);
}

export function setInlineStyleProperty(element: HTMLElement, property: string, value: string): string {
    const cssProperty = toCssPropertyName(property);
    clearAppliedStyleClass(element, cssProperty);
    element.style.setProperty(cssProperty, value);
    return value;
}

export function removeInlineStyleProperty(element: HTMLElement, property: string): string {
    const cssProperty = toCssPropertyName(property);
    clearAppliedStyleClass(element, cssProperty);
    return element.style.removeProperty(cssProperty);
}