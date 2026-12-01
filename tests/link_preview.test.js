const { test } = require('node:test');
const assert = require('node:assert/strict');

test('preview falls back to the original host when both metadata services are offline', async () => {
    global.window = global;
    global.fetch = async () => { throw new Error('offline fixture'); };
    require('../js/link_preview.js');
    assert.equal(await PostIt.LinkPreview.fetchMetadata('invalid'), null);
    const preview = await PostIt.LinkPreview.fetchMetadata('https://example.com/article');
    assert.equal(preview.domain, 'example.com');
    assert.equal(preview.url, 'https://example.com/article');
});
