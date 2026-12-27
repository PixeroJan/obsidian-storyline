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
    };
}

for (const location of [['Airport'], ['Airport', 'Gate 1']]) {
    test(`Boarding appears at ${location.join(' and ')} and counts once in the world`, () => {
        const metadata = JSON.stringify({ type: 'scene', title: 'Boarding', location });
        const scene = MetadataParser.parseContent(`---\n${metadata}\n---`, 'Boarding.md');
        const view = Object.create(LocationView.prototype);
        view.plugin = {};
        view.sceneManager = { getAllScenes: () => [scene], queryService: { getFilteredScenes: () => [scene] } };
        view.locationManager = {
            getChildLocations: () => [],
            getLocationsForWorld: () => [{ name: 'Airport' }, { name: 'Gate 1' }],
        };
        for (const name of location) {
            const container = panel();
            view.renderLocationSidePanel(container, { name });
            assert.deepEqual(container.text.slice(1, 4), ['1', 'Scenes', 'Scenes here']);
            assert.ok(container.text.includes('Boarding'));
        }
        const world = panel();
        view.renderWorldSidePanel(world, { name: 'Earth' });
        assert.deepEqual(world.text.slice(3, 5), ['1', 'Scenes']);
    });
}
