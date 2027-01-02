const fs = require('node:fs');
const path = require('node:path');
const test = require('node:test');
const assert = require('node:assert/strict');

const source = fs.readFileSync(path.join(__dirname, '..', 'iptv.js'), 'utf8');

function extractBetween(start, end) {
    const a = source.indexOf(start);
    const b = source.indexOf(end, a);
    assert.notEqual(a, -1, 'start marker exists: ' + start);
    assert.notEqual(b, -1, 'end marker exists: ' + end);
    return source.slice(a, b);
}

const m3uFunctions = extractBetween('    function parseAttributes(line) {', '    function requestText(url) {');
const parseM3U = new Function(m3uFunctions + '\nreturn parseM3U;')();
const dateFunction = extractBetween('    function parseXmltvDate(value) {', '    function parseXmltv(content) {');
const parseXmltvDate = new Function(dateFunction + '\nreturn parseXmltvDate;')();
const escapeFunction = extractBetween('    function escapeHtml(value) {', '    function parseAttributes(line) {');
const escapeHtml = new Function(escapeFunction + '\nreturn escapeHtml;')();

test('M3U parser reads channel and VOD entries', () => {
    const fixture = [
        '#EXTM3U',
        '#EXTINF:-1 tvg-id="one" tvg-logo="https://example.test/logo.png" group-title="News;Ukraine",Channel, HD',
        '#EXTVLCOPT:http-user-agent=Test',
        'https://example.test/live.m3u8',
        '#EXTINF:-1 tvg-name="Movie" group-title="Movies",Movie title',
        'https://example.test/movie.mp4',
        '#EXTINF:-1 tvg-id="orphan",No URL',
        '#EXTINF:-1 tvg-id="legacy",Legacy RTMP',
        'rtmp://example.test/live'
    ].join('\n');
    const result = parseM3U(fixture);
    assert.equal(result.length, 2);
    assert.equal(result[0].title, 'Channel, HD');
    assert.equal(result[0].id, 'one');
    assert.deepEqual(result[0].groups, ['News', 'Ukraine']);
    assert.equal(result[1].name, 'Movie');
    assert.equal(result[1].url, 'https://example.test/movie.mp4');
});

test('M3U parser handles a UTF-8 BOM and Windows newlines', () => {
    const result = parseM3U('\uFEFF#EXTM3U\r\n#EXTINF:-1 group-title="General",Channel\r\nhttps://example.test/a.m3u8\r\n');
    assert.equal(result.length, 1);
    assert.equal(result[0].title, 'Channel');
});


test('Premium M3U metadata is parsed and language eligibility is strict', () => {
    const fixture = '#EXTM3U\n#EXTINF:-1 group-title="Premium ресурс" audio-lang="uk" video-quality="HD" source-name="Official" stream-status="verified",Premium movie channel\nhttps://example.test/premium.m3u8';
    const item = parseM3U(fixture)[0];
    assert.equal(item.audioLang, 'uk');
    assert.equal(item.quality, 'HD');
    assert.equal(item.source, 'Official');
    assert.equal(item.streamStatus, 'verified');
    const premiumFunctions = extractBetween('    function isPremiumLanguageAllowed(item) {', '    function uniqueGroups(items) {');
    const isPremiumLanguageAllowed = new Function(premiumFunctions + '\nreturn isPremiumLanguageAllowed;')();
    assert.equal(isPremiumLanguageAllowed(item), true);
    assert.equal(isPremiumLanguageAllowed({ audioLang: 'ru' }), true);
    assert.equal(isPremiumLanguageAllowed({ audioLang: 'en,de' }), false);
    assert.equal(isPremiumLanguageAllowed({ audioLang: '' }), false);
});

test('XMLTV dates normalize timezone offsets correctly', () => {
    assert.equal(
        parseXmltvDate('20261231120000 +0300'),
        parseXmltvDate('20261231090000 +0000')
    );
    assert.equal(parseXmltvDate('bad-date'), 0);
});

test('HTML output escapes untrusted playlist metadata', () => {
    assert.equal(escapeHtml('<img src=x onerror=1>'), '&lt;img src=x onerror=1&gt;');
    assert.equal(escapeHtml('"test" & \'value\''), '&quot;test&quot; &amp; &#39;value&#39;');
});

test('plugin integrates with native Lampa IPTV, EPG and TV navigation APIs', () => {
    assert.match(source, /Lampa\.Player\.iptv/);
    assert.match(source, /Lampa\.Player\.programReady/);
    assert.match(source, /Lampa\.Controller\.add\(controllerName/);
    assert.match(source, /Lampa\.Activity\.push/);
    assert.match(source, /Lampa\.Keyboard\.open/);
    assert.match(source, /Lampa\.Player\.playlist/);
    assert.match(source, /lampa-iptv-player\/main\/docs\/epg\.json/);
});

test('catalogues load progressively with horizontal remote navigation', () => {
    assert.match(source, /var pageSize = gridPageSize\(\)/);
    assert.match(source, /Math\.ceil\(allItems\.length \/ pageSize\)/);
    assert.match(source, /this\.scrollLeft \+ this\.clientWidth >= this\.scrollWidth - 420/);
    assert.match(source, /\.miptv__nav\{display:flex;flex-direction:row/);
    assert.match(source, /\.miptv__grid\{display:flex;flex-direction:row/);
    assert.match(source, /overflow-x:auto;overflow-y:hidden/);
    assert.doesNotMatch(source, /container\.scrollTop/);
    assert.match(source, /root\.find\('\[data-screen\]'\)\.on\('hover:focus'/);
    assert.match(source, /function scrollFocusedElement\(el\)/);
    assert.match(source, /root\.find\('\.selector'\)\.on\('hover:focus'/);
});


test('remote navigation stays within horizontal rails and moves vertically between sections', () => {
    assert.match(source, /function navigationZone\(el\)/);
    assert.match(source, /function moveWithinZone\(selector, direction, current\)/);
    assert.ok(source.includes("nav: '.miptv__nav .selector'"));
    assert.ok(source.includes("groups: '.miptv__groups .selector'"));
    assert.ok(source.includes("grid: '.miptv__grid .selector'"));
    assert.match(source, /function handleBack\(\)/);
    assert.match(source, /back: handleBack/);
    assert.match(source, /state\.focusKey = screen === 'home' \? 'nav-home'/);
    assert.doesNotMatch(source, /var bestScore = Infinity/);
});


test('Lampa remote navigation refreshes selector collection and remembers row focus', () => {
    assert.match(source, /Lampa\.Controller\.collectionSet\(root\);\s*Lampa\.Controller\.collectionFocus\(el, root\)/);
    assert.match(source, /typeof enabledController === 'string'[\s\S]*enabledController\.name/);
    assert.match(source, /function rememberedFocusable\(zone, selector\)/);
    assert.match(source, /state\.focusMemory\[state\.activeScreen\]/);
    assert.match(source, /function handleBack\(\)/);
    assert.match(source, /if \(zone === 'nav' && state\.activeScreen !== 'home'\)\s*\{\s*switchScreen\('home'\)/);
    assert.match(source, /state\.focusKey = \$\(this\)\.attr\('data-focus-id'\) \|\| 'group-0'/);
});

test('live preview ticker does not rebuild the video DOM and HLS recovers from stalls', () => {
    const ticker = source.slice(source.indexOf('        function startTicker() {'), source.indexOf('        function stopTicker() {'));
    assert.doesNotMatch(ticker, /render\(\)/);
    assert.match(ticker, /updatePreview\(item, previewVideoEnabled\(\)\)/);
    assert.match(source, /maxBufferLength: 20/);
    assert.match(source, /activeHls\.startLoad\(\)/);
    assert.match(source, /video\.onwaiting = recoverStalledPreview/);
    assert.match(source, /video\.onended = function/);
});

test('channel preview loads HLS.js when native HLS playback is unavailable', () => {
    assert.match(source, /function loadHlsJs\(\)/);
    assert.match(source, /cdn\.jsdelivr\.net\/npm\/hls\.js/);
    assert.match(source, /unpkg\.com\/hls\.js/);
    assert.match(source, /video\.muted = true/);
    assert.match(source, /function startWithHlsJs\(\)/);
    assert.match(source, /state\.activeScreen === 'channels' && items\.length\)\s*\{[\s\S]*schedulePreview\(focusedItem \? Number\(focusedItem\[1\]\) : previewIndex\)/);
});


test('plugin initializes once and registers a working Lampa menu entry', () => {
    const vm = require('node:vm');
    const components = {};
    const handlers = {};
    const pushed = [];
    let appendedMenuItem = null;
    const menuItem = {
        on: function (events, callback) { handlers[events] = callback; return this; }
    };
    const menuList = {
        length: 1,
        append: function (item) { appendedMenuItem = item; return this; }
    };
    const jq = function (selector) {
        if (typeof selector === 'string' && selector.indexOf('<li') === 0) return menuItem;
        if (selector === '.menu .menu__list') {
            return { eq: function () { return menuList; } };
        }
        return {
            on: function () { return this; },
            eq: function () { return menuList; },
            append: function () { return this; },
            length: 1
        };
    };
    const Lampa = {
        Storage: { get: (_key, fallback) => fallback, set: () => {}, field: () => true },
        Component: {
            get: name => components[name],
            add: (name, component) => { components[name] = component; }
        },
        Activity: { push: data => pushed.push(data) },
        SettingsApi: { addComponent: () => {}, addParam: () => {} },
        Controller: { add: () => {}, toggle: () => {}, collectionSet: () => {}, collectionFocus: () => {} },
        Listener: { follow: () => {} }
    };
    const sandbox = {
        window: null,
        Lampa,
        $: jq,
        document: {
            getElementById: id => id === 'marisava_lampa_iptv_menu' ? appendedMenuItem : null
        },
        console,
        setTimeout,
        clearTimeout,
        Promise
    };
    sandbox.window = sandbox;
    sandbox.appready = true;
    vm.runInNewContext(source, sandbox);
    assert.ok(components.marisava_iptv_screen);
    assert.ok(appendedMenuItem, 'menu item is appended to the real menu list');
    assert.equal(typeof handlers['hover:enter click'], 'function');
    handlers['hover:enter click']();
    assert.equal(pushed.length, 1);
    assert.equal(pushed[0].component, 'marisava_iptv_screen');

    // Loading the same script twice must not register a duplicate menu entry.
    vm.runInNewContext(source, sandbox);
    assert.equal(pushed.length, 1);
});

test('all top-level sections and EPG cards scroll horizontally', () => {
    assert.doesNotMatch(source, /\['guide', 'Програма'\]/);
    assert.match(source, /\.miptv__toolbar\{display:flex;gap:\.8em;align-items:center;flex-wrap:nowrap;overflow-x:auto/);
    assert.match(source, /\.miptv__programs\{display:flex;flex-direction:row/);
    assert.match(source, /\.miptv__stats\{display:flex;gap:\.8em;flex-wrap:nowrap/);
});

test('in-player settings screen exposes custom playlists, XMLTV and playback controls', () => {
    assert.match(source, /\['settings', 'Налаштування'\]/);
    assert.match(source, /function renderSettings\(\)/);
    assert.match(source, /data-setting-add-playlist/);
    assert.match(source, /data-setting-save-epg/);
    assert.match(source, /data-setting-toggle="preview"/);
    assert.match(source, /data-setting-toggle="epg"/);
    assert.match(source, /data-setting-toggle="page-size"/);
});

test('custom M3U playlists are persisted and loaded into their selected catalogue', () => {
    assert.match(source, /customPlaylists: readStore\('custom_playlists', \[\]\)/);
    assert.match(source, /parseM3U\(value\)\.forEach\(function \(item\)/);
    assert.match(source, /customEntries\[playlist\.type\]\.push\(item\)/);
    assert.match(source, /saveStore\('custom_playlists', state\.customPlaylists\)/);
});

test('custom XMLTV source is loaded and merged with built-in EPG sources', () => {
    assert.match(source, /customEpgUrl: readStore\('custom_epg_url', ''\)/);
    assert.match(source, /state\.customEpgUrl \? requestText\(state\.customEpgUrl\)\.then\(parseXmltv\)/);
    assert.match(source, /var customGuide = guides\[2\]/);
    assert.match(source, /saveStore\('custom_epg_url', url\)/);
});

test('home screen uses the premium Marisava hero treatment', () => {
    assert.match(source, /miptv__hero-premium/);
    assert.match(source, /PREMIUM IPTV EXPERIENCE/);
    assert.match(source, /miptv__settings-card/);
});
