import assert from 'node:assert/strict';
import { createRequire } from 'node:module';
import { test } from 'node:test';
import { runInNewContext } from 'node:vm';
import { buildSync } from 'esbuild';

// Obsidian supplies these APIs at runtime. JSON is valid YAML for our fixtures.
const obsidian = new Proxy({ parseYaml: JSON.parse, setIcon() {} }, {
    get: (target, key) => target[key] ?? class {},
});
const bundle = buildSync({
    stdin: {
        contents: `export { LocationView } from './views/LocationView';
                   export { MetadataParser } from './services/MetadataParser';`,
        resolveDir: process.cwd(),
    },
    bundle: true, platform: 'node', packages: 'external', write: false,
});
const module = {};
const require = createRequire(import.meta.url);
runInNewContext(bundle.outputFiles[0].text, {
    module, require: name => name === 'obsidian' ? obsidian : require(name),
});
const { LocationView, MetadataParser } = module.exports;

function panel() {
    const text = [];
    function create(options) {
        if (options?.text) text.push(options.text.trim());
        return this;
    }
    return {
        text, createDiv: create, createSpan: create,
        createEl(tag, options) { return create.call(this, options); },
        addEventListener() {},
        setAttribute() {},
        setCssStyles() {},
        classList: { add() {} },
    };
}

for (const location of [['Airport'], ['Airport', 'Gate 1'], 'Paris, France']) {
    const names = Array.isArray(location) ? location : [location];
    test(`Boarding appears at ${names.join(' and ')} and counts once in the world`, () => {
        const metadata = JSON.stringify({ type: 'scene', title: 'Boarding', location });
        const scene = MetadataParser.parseContent(`---\n${metadata}\n---`, 'Boarding.md');
        const view = Object.create(LocationView.prototype);
        view.plugin = {};
        view.collapsedTreeNodes = new Set();
        view.sceneManager = { getAllScenes: () => [scene], queryService: { getFilteredScenes: () => [scene] } };
        view.locationManager = {
            getChildLocations: () => [],
            getLocationsForWorld: () => names.map(name => ({ name })),
        };
        const world = panel();
        view.renderWorldSidePanel(world, { name: 'Earth' });
        for (const name of names) {
            const container = panel();
            view.renderLocationSidePanel(container, { name });
            const tree = panel();
            view.renderLocationNode(tree, { name }, [scene], 0);
            assert.deepEqual({
                panel: container.text.slice(1, 4),
                listed: container.text.includes('Boarding'),
                tree: tree.text,
                world: world.text.slice(3, 5),
            }, {
                panel: ['1', 'Scenes', 'Scenes here'],
                listed: true,
                tree: [name, '1 sc'],
                world: ['1', 'Scenes'],
            });
        }
    });
}
