(function () {
    'use strict';

    var PLUGIN_ID = 'marisava_lampa_iptv';
    var DATA_BASE = 'https://raw.githubusercontent.com/marisava/iptv/main/docs/';
    var URLS = {
        channels: DATA_BASE + 'channels.m3u',
        premium: DATA_BASE + 'premium.m3u',
        movies: DATA_BASE + 'movies.m3u',
        series: DATA_BASE + 'series.m3u',
        epg: 'https://raw.githubusercontent.com/marisava/lampa-iptv-player/main/docs/epg.json',
        antenaEpg: 'https://pls.antenna-tv.com/pl/fbvC2kDY9F.xml'
    };
    var state = {
        channels: [], premium: [], movies: [], series: [], epg: {},
        favorites: readStore('favorites', []),
        history: readStore('history', []),
        customPlaylists: readStore('custom_playlists', []),
        customEpgUrl: readStore('custom_epg_url', ''),
        settingsPlaylistUrl: '',
        settingsEpgUrl: '',
        settingsPlaylistType: 'channels',
        activeScreen: 'home',
        category: 'Усі',
        search: '',
        page: 0,
        loading: false,
        error: '',
        epgLoaded: false,
        epgError: '',
        refreshView: null,
        focusKey: '',
        screenMemory: {},
        focusMemory: {},
        guideChannelId: '',
        restoreController: null,
        stopPreview: null
    };

    if (window[PLUGIN_ID + '_ready']) return;
    window[PLUGIN_ID + '_ready'] = true;

    /* ---------- persistence ---------- */

    function readStore(key, fallback) {
        try {
            var value = Lampa.Storage.get(PLUGIN_ID + '_' + key, fallback);
            return value || fallback;
        } catch (e) { return fallback; }
    }

    function saveStore(key, value) {
        try { Lampa.Storage.set(PLUGIN_ID + '_' + key, value); } catch (e) {}
    }

    /* ---------- settings helpers ---------- */

    function epgEnabled() {
        try { return readStore('show_epg', true) !== false; }
        catch (e) { return true; }
    }

    function previewVideoEnabled() {
        try { return readStore('preview_video', true) !== false; }
        catch (e) { return true; }
    }

    function cardEpgEnabled() {
        try { return readStore('card_epg', true) !== false; }
        catch (e) { return true; }
    }

    function previewDelay() {
        try {
            var value = parseInt(Lampa.Storage.get(PLUGIN_ID + '_preview_delay', '450'), 10);
            return value > 0 ? value : 450;
        } catch (e) { return 450; }
    }

    function gridPageSize() {
        try {
            var value = parseInt(Lampa.Storage.get(PLUGIN_ID + '_page_size', '48'), 10);
            return value > 0 ? value : 48;
        } catch (e) { return 48; }
    }

    function epgRefreshMinutes() {
        try {
            return parseInt(Lampa.Storage.get(PLUGIN_ID + '_epg_refresh', '0'), 10) || 0;
        } catch (e) { return 0; }
    }

    /* ---------- utils ---------- */

    function escapeHtml(value) {
        return String(value == null ? '' : value).replace(/[&<>"']/g, function (c) {
            return {'&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;',"'":'&#39;'}[c];
        });
    }

    function debounce(fn, wait) {
        var timer = null;
        return function () {
            var args = arguments, self = this;
            if (timer) clearTimeout(timer);
            timer = setTimeout(function () { timer = null; fn.apply(self, args); }, wait);
        };
    }

    function parseAttributes(line) {
        var attrs = {};
        var re = /([\w-]+)="([^"]*)"/g;
        var match;
        while ((match = re.exec(line))) attrs[match[1]] = match[2];
        return attrs;
    }

    function parseM3U(text) {
        var lines = String(text || '').replace(/^﻿/, '').split(/\r?\n/);
        var result = [];
        var pending = null;
        lines.forEach(function (line) {
            line = line.trim();
            if (!line) return;
            if (line.indexOf('#EXTINF:') === 0) {
                var comma = line.indexOf(',');
                var head = comma >= 0 ? line.slice(0, comma) : line;
                var title = comma >= 0 ? line.slice(comma + 1).trim() : 'Без назви';
                var attrs = parseAttributes(head);
                pending = {
                    title: title,
                    name: attrs['tvg-name'] || title,
                    id: attrs['tvg-id'] || '',
                    logo: attrs['tvg-logo'] || '',
                    group: attrs['group-title'] || 'Інше',
                    groups: (attrs['group-title'] || 'Інше').split(';').map(function (v) { return v.trim(); }).filter(Boolean),
                    audioLang: attrs['audio-lang'] || attrs['tvg-language'] || '',
                    quality: attrs['video-quality'] || '',
                    source: attrs['source-name'] || '',
                    streamStatus: attrs['stream-status'] || '',
                    url: '',
                    attrs: attrs
                };
            } else if (line.charAt(0) !== '#') {
                if (pending) {
                    pending.url = line;
                    // Lampa's native HTML5 player accepts HTTP(S) streams;
                    // RTMP and other legacy transports cannot be played reliably on Smart TVs.
                    if (/^https?:\/\//i.test(line)) result.push(pending);
                    pending = null;
                }
            }
        });
        return result;
    }

    function requestText(url) {
        if (window.fetch) {
            return fetch(url, { cache: 'no-cache' }).then(function (response) {
                if (!response.ok) throw new Error('HTTP ' + response.status + ' — ' + url);
                return response.text();
            });
        }
        return new Promise(function (resolve, reject) {
            $.ajax({ url: url, dataType: 'text', cache: false,
                success: resolve,
                error: function (xhr) { reject(new Error('HTTP ' + (xhr.status || 'error') + ' — ' + url)); }
            });
        });
    }

    /* ---------- catalogues ---------- */

    function loadCatalogues(force) {
        if (state.loading && !force) return Promise.resolve();
        state.loading = true;
        state.error = '';
        state.premium = [];
        if (state.refreshView) state.refreshView();
        var customEntries = { channels: [], movies: [], series: [] };
        var jobs = [
            requestText(URLS.channels).then(function (value) { state.channels = parseM3U(value); }),
            requestText(URLS.movies).then(function (value) { state.movies = parseM3U(value); }),
            requestText(URLS.series).then(function (value) { state.series = parseM3U(value); }),
            requestText(URLS.premium).then(function (value) {
                state.premium = parseM3U(value).filter(isPremiumLanguageAllowed);
                state.premium.forEach(function (item) {
                    item.group = 'Premium ресурс';
                    item.groups = ['Premium ресурс'];
                });
                state.premium.sort(function (a, b) { return premiumQualityRank(a.quality) - premiumQualityRank(b.quality); });
            })
        ];
        (state.customPlaylists || []).forEach(function (playlist) {
            if (!playlist || !playlist.url || !customEntries[playlist.type]) return;
            jobs.push(requestText(playlist.url).then(function (value) {
                parseM3U(value).forEach(function (item) {
                    item.group = playlist.name || 'Мій плейлист';
                    item.groups = [item.group];
                    item.type = playlist.type;
                    customEntries[playlist.type].push(item);
                });
            }));
        });
        return Promise.all(jobs.map(function (job) {
            return job.catch(function (error) { return error; });
        })).then(function (results) {
            state.loading = false;
            state.channels = state.channels.concat(customEntries.channels);
            state.movies = state.movies.concat(customEntries.movies);
            state.series = state.series.concat(customEntries.series);
            var failed = [];
            if (results[0] instanceof Error) failed.push('Телеканали');
            if (results[1] instanceof Error) failed.push('Фільми');
            if (results[2] instanceof Error) failed.push('Серіали');
            if (results[3] instanceof Error) failed.push('Premium ресурс');
            if (!(results[0] instanceof Error) && !(results[3] instanceof Error)) {
                state.channels = state.channels.concat(state.premium);
            }
            if (!state.channels.length && !state.movies.length && !state.series.length) {
                state.error = 'Не вдалося завантажити каталоги: ' + failed.join(', ');
            } else if (failed.length) {
                state.error = 'Не завантажено: ' + failed.join(', ') + '. Інші розділи доступні.';
            }
            loadEPG().catch(function () {
                if (state.refreshView) state.refreshView();
            });
        });
    }

    /* ---------- EPG ---------- */

    var lastEpgLoad = 0;
    var epgTimer = null;

    function scheduleEpgRefresh() {
        if (epgTimer) { clearTimeout(epgTimer); epgTimer = null; }
        var minutes = epgRefreshMinutes();
        if (!minutes || !epgEnabled()) return;
        epgTimer = setTimeout(function () {
            loadEPG(true).catch(function () {}).then(function () {
                scheduleEpgRefresh();
            });
        }, minutes * 60000);
    }

    function loadEPG(force) {
        if (!epgEnabled()) return Promise.resolve();
        if (!force && lastEpgLoad && state.epgLoaded && Date.now() - lastEpgLoad < 300000) {
            return Promise.resolve();
        }
        lastEpgLoad = Date.now();
        return Promise.all([
            requestText(URLS.epg).then(function (content) {
                var payload = JSON.parse(content);
                return payload && payload.channels ? payload.channels : {};
            }).catch(function () { return {}; }),
            requestText(URLS.antenaEpg).then(parseXmltv).catch(function () { return {}; }),
            state.customEpgUrl ? requestText(state.customEpgUrl).then(parseXmltv).catch(function () { return {}; }) :
                Promise.resolve({ programmes: {}, namesById: {} })
        ]).then(function (guides) {
            var merged = {};
            Object.keys(guides[0] || {}).forEach(function (id) {
                merged[id] = (guides[0][id] || []).slice();
            });
            var antennaGuide = guides[1] || { programmes: {}, namesById: {} };
            Object.keys(antennaGuide.programmes || {}).forEach(function (id) {
                merged[id] = (merged[id] || []).concat(antennaGuide.programmes[id] || []);
                merged[id].sort(function (a, b) { return a.start - b.start; });
            });
            var customGuide = guides[2] || { programmes: {}, namesById: {} };
            Object.keys(customGuide.programmes || {}).forEach(function (id) {
                merged[id] = (merged[id] || []).concat(customGuide.programmes[id] || []);
                merged[id].sort(function (a, b) { return a.start - b.start; });
            });
            var namesToId = {};
            var ambiguousNames = {};
            [antennaGuide, customGuide].forEach(function (guideSource) {
              Object.keys(guideSource.namesById || {}).forEach(function (id) {
                (guideSource.namesById[id] || []).forEach(function (name) {
                    var key = normalizeEpgName(name);
                    if (!key) return;
                    if (namesToId[key] && namesToId[key] !== id) ambiguousNames[key] = true;
                    else namesToId[key] = id;
                });
              });
            });
            state.channels.forEach(function (channel) {
                var currentGuide = channel.id && merged[channel.id];
                if (currentGuide && currentGuide.length) return;
                var key = normalizeEpgName(channel.title);
                var match = namesToId[key] || namesToId[normalizeEpgName(channel.name)];
                if (match && !ambiguousNames[key]) channel.id = match;
            });
            state.epg = merged;
            state.epgLoaded = true;
            state.epgError = Object.keys(merged).length ? '' : 'Не вдалося завантажити EPG';
            scheduleEpgRefresh();
            if (Lampa.PlayerIPTV && Lampa.PlayerIPTV.select && Lampa.Player.programReady) {
                var activeChannel = Lampa.PlayerIPTV.select();
                if (activeChannel && (activeChannel.id || activeChannel.tvg_id)) {
                    var activeGuide = state.epg[activeChannel.id || activeChannel.tvg_id] || [];
                    var activePosition = activeGuide.findIndex(function (p) {
                        return p.start <= Date.now() && p.stop > Date.now();
                    });
                    if (activePosition < 0) activePosition = activeGuide.findIndex(function (p) { return p.start > Date.now(); });
                    Lampa.Player.programReady({
                        channel: activeChannel,
                        position: Math.max(0, activePosition),
                        total: activeGuide.length
                    });
                }
            }
            if (state.refreshView) state.refreshView();
        });
    }

    function parseXmltvDate(value) {
        if (!value) return 0;
        var match = value.match(/^(\d{4})(\d{2})(\d{2})(\d{2})(\d{2})(\d{2})/);
        if (!match) return 0;
        var timestamp = Date.UTC(+match[1], +match[2] - 1, +match[3], +match[4], +match[5], +match[6]);
        var zone = value.slice(match[0].length).match(/([+-])(\d{2})(\d{2})/);
        if (zone) {
            var offset = (+zone[2] * 60 + +zone[3]) * 60000;
            timestamp += zone[1] === '+' ? -offset : offset;
        }
        return timestamp;
    }

    function parseXmltv(content) {
        var result = {};
        var namesById = {};
        try {
            if (!window.DOMParser) return { programmes: result, namesById: namesById };
            var documentXml = new window.DOMParser().parseFromString(String(content || ''), 'application/xml');
            if (documentXml.getElementsByTagName('parsererror').length) return { programmes: result, namesById: namesById };
            var channels = documentXml.getElementsByTagName('channel');
            for (var c = 0; c < channels.length; c++) {
                var channelNode = channels[c];
                var id = channelNode.getAttribute('id') || '';
                if (!id) continue;
                namesById[id] = [];
                var displayNames = channelNode.getElementsByTagName('display-name');
                for (var n = 0; n < displayNames.length; n++) {
                    var displayName = String(displayNames[n].textContent || displayNames[n].text || '').trim();
                    if (displayName) namesById[id].push(displayName);
                }
            }
            var programmes = documentXml.getElementsByTagName('programme');
            for (var i = 0; i < programmes.length; i++) {
                var node = programmes[i];
                var channelId = node.getAttribute('channel') || '';
                var start = parseXmltvDate(node.getAttribute('start') || '');
                var stop = parseXmltvDate(node.getAttribute('stop') || '');
                var titleNode = node.getElementsByTagName('title')[0];
                var title = titleNode ? String(titleNode.textContent || titleNode.text || '').trim() : '';
                if (!channelId || !start || !stop || stop <= start || !title) continue;
                if (!result[channelId]) result[channelId] = [];
                result[channelId].push({ title: title, start: start, stop: stop });
            }
            Object.keys(result).forEach(function (id) {
                result[id].sort(function (a, b) { return a.start - b.start; });
            });
        } catch (error) {}
        return { programmes: result, namesById: namesById };
    }

    function normalizeEpgName(value) {
        return String(value || '').toLowerCase().replace(/^(?:antenna|кадр)\s+/i, '')
            .replace(/ё/g, 'е').replace(/[^a-zа-яіїєґ0-9]+/gi, ' ').replace(/\s+/g, ' ').trim();
    }

    /* ---------- favorites / history ---------- */

    function isFavorite(item) {
        return state.favorites.indexOf(item.url) >= 0;
    }

    function toggleFavorite(item) {
        var index = state.favorites.indexOf(item.url);
        if (index >= 0) state.favorites.splice(index, 1);
        else state.favorites.unshift(item.url);
        saveStore('favorites', state.favorites);
    }

    function addHistory(item) {
        state.history = state.history.filter(function (entry) { return entry.url !== item.url; });
        state.history.unshift({ title: item.title, url: item.url, logo: item.logo, type: item.type || 'channel', group: item.group || '', name: item.name || '' });
        state.history = state.history.slice(0, 40);
        saveStore('history', state.history);
    }

    /* ---------- playback ---------- */

    function playChannel(item, index) {
        addHistory({ title: item.title, url: item.url, logo: item.logo, type: 'channel' });
        if (typeof state.stopPreview === 'function') state.stopPreview();
        if (Lampa.Player && Lampa.Player.iptv) {
            if (typeof Lampa.Player.callback === 'function' && typeof state.restoreController === 'function') {
                Lampa.Player.callback(state.restoreController);
            }
            Lampa.Player.iptv({
                // The native Lampa IPTV player reads the initial stream from the
                // top-level object before calling onGetChannel().
                url: item.url,
                title: item.title,
                name: item.title,
                logo: item.logo || '',
                id: item.id || '',
                tvg_id: item.id || '',
                total: state.channels.length,
                position: Math.max(0, index),
                onGetChannel: function (position) {
                    var channel = state.channels[position] || item;
                    var result = {
                        url: channel.url, title: channel.title, name: channel.title,
                        logo: channel.logo, id: channel.id, tvg_id: channel.id
                    };
                    var guide = state.epg[channel.id] || [];
                    var current = guide.findIndex(function (p) { return p.start <= Date.now() && p.stop > Date.now(); });
                    if (current < 0) current = guide.findIndex(function (p) { return p.start > Date.now(); });
                    if (Lampa.Player.programReady) {
                        Lampa.Player.programReady({ channel: result, position: Math.max(0, current), total: guide.length });
                    }
                    return result;
                },
                onPlay: function (channel) {
                    addHistory({ title: channel.title, url: channel.url, logo: channel.logo, type: 'channel' });
                },
                onGetProgram: function (channel, position, container) {
                    var guide = state.epg[channel.id || channel.tvg_id] || [];
                    var target = container && container[0] ? container[0] : container;
                    if (!target) return;
                    var $target = $(target);
                    $target.empty();
                    var offset = Math.max(0, position || 0);
                    var list = guide.slice(offset, offset + 2);
                    if (!list.length) {
                        $target.text('Програма передач недоступна');
                        return;
                    }
                    list.forEach(function (program) {
                        var row = $('<div class="iptv-epg-current"></div>');
                        var time = new Date(program.start).toLocaleTimeString([], {hour: '2-digit', minute: '2-digit'});
                        row.text(time + '  ' + program.title);
                        $target.append(row);
                    });
                }
            });
        } else {
            Lampa.Noty.show('Ця версія Lampa не підтримує IPTV API');
        }
    }

    function playVod(item, type) {
        addHistory({ title: item.title, url: item.url, logo: item.logo, type: type, group: item.group, name: item.name });
        if (typeof state.stopPreview === 'function') state.stopPreview();
        if (Lampa.Player && Lampa.Player.play) {
            if (typeof Lampa.Player.callback === 'function' && typeof state.restoreController === 'function') {
                Lampa.Player.callback(state.restoreController);
            }
            Lampa.Player.play({
                url: item.url,
                title: item.title,
                movie: { title: item.title, name: item.title, poster_path: item.logo },
                source: 'iptv'
            });
            if (type === 'series' && Lampa.Player.playlist) {
                var episodes = state.series.filter(function (entry) {
                    return entry.group === item.group || entry.name === item.name;
                });
                if (episodes.length > 1) {
                    Lampa.Player.playlist(episodes.map(function (entry) {
                        return { title: entry.title, url: entry.url };
                    }));
                }
            }
        } else Lampa.Noty.show('Плеєр Lampa недоступний');
    }

    function playHistoryEntry(entry) {
        if (!entry) return;
        if (entry.type === 'channel') {
            var channel = state.channels.find(function (x) { return x.url === entry.url; });
            if (channel) playChannel(channel, state.channels.indexOf(channel));
            else if (Lampa.Player && Lampa.Player.play) Lampa.Player.play({ url: entry.url, title: entry.title });
        } else {
            var vod = state.movies.concat(state.series).find(function (x) { return x.url === entry.url; });
            if (vod) playVod(vod, vod === state.movies.find(function (x) { return x.url === entry.url; }) ? 'movies' : 'series');
            else if (Lampa.Player && Lampa.Player.play) Lampa.Player.play({ url: entry.url, title: entry.title });
        }
    }

    /* ---------- premium helpers ---------- */

    function isPremiumLanguageAllowed(item) {
        var language = String(item.audioLang || '').toLowerCase();
        return /(^|[,;\s])(uk|ua|ukr|ukrainian|українська|ru|rus|russian|російська)([,;\s]|$)/i.test(language);
    }

    function premiumQualityRank(value) {
        var quality = String(value || '').toUpperCase().replace(/\s+/g, '');
        if (quality === 'HD' || quality === '720P') return 1;
        if (quality === 'FHD' || quality === 'FULLHD' || quality === '1080P') return 2;
        if (quality === '4K' || quality === 'UHD' || quality === '2160P' || quality === '8K') return 3;
        return 9;
    }

    function uniqueGroups(items) {
        var groups = {'Усі': true};
        items.forEach(function (item) {
            (item.groups || [item.group || 'Інше']).forEach(function (group) { groups[group || 'Інше'] = true; });
        });
        return Object.keys(groups);
    }

    function currentItems() {
        var items = state.activeScreen === 'movies' ? state.movies :
            state.activeScreen === 'series' ? state.series :
            state.activeScreen === 'favorites' ? state.channels.concat(
                state.movies.map(function (item) { return Object.assign({ type: 'movies' }, item); }),
                state.series.map(function (item) { return Object.assign({ type: 'series' }, item); })
            ).filter(isFavorite) :
            state.activeScreen === 'history' ? state.history : state.channels;

        if (state.category !== 'Усі' && ['channels', 'guide', 'movies', 'series'].indexOf(state.activeScreen) >= 0) {
            items = items.filter(function (item) {
                var itemGroups = item.groups || [item.group || 'Інше'];
                return itemGroups.indexOf(state.category) >= 0;
            });
        }
        if (state.search) {
            var q = state.search.toLowerCase();
            items = items.filter(function (item) {
                var guideText = item.id && state.epg[item.id] ?
                    state.epg[item.id].map(function (p) { return p.title; }).join(' ') : '';
                return (item.title + ' ' + (item.group || '') + ' ' + (item.name || '') + ' ' + guideText).toLowerCase().indexOf(q) >= 0;
            });
        }
        return items;
    }

    /* ---------- styles ---------- */

    var STAR_SVG = '<svg viewBox="0 0 24 24" width="18" height="18"><path fill="currentColor" d="M12 17.27L18.18 21l-1.64-7.03L22 9.24l-7.19-.61L12 2 9.19 8.63 2 9.24l5.46 4.73L5.82 21z"/></svg>';

    var STYLE = [
        '.miptv{position:relative;top:0;color:#f4f7ff;background:#080d19;width:100%;height:100vh;min-height:100vh;padding:1em 1.5em;overflow:hidden;display:flex;flex-direction:column;box-sizing:border-box;font-family:Arial,sans-serif}',
        '.miptv *{box-sizing:border-box}.miptv__top{display:flex;align-items:center;justify-content:space-between;margin-bottom:.8em;flex:0 0 auto}',
        '.miptv__brand{font-size:1.45em;font-weight:800;letter-spacing:.08em}.miptv__brand span{color:#36c7ed}',
        '.miptv__status{color:#8290a8;font-size:.85em;text-align:right}.miptv__layout{display:flex;flex-direction:column;gap:.65em;flex:1 1 auto;min-height:0;height:100%;overflow:hidden}',
        '.miptv__nav{display:flex;flex-direction:row;gap:.55em;min-height:0;flex:0 0 auto;overflow-x:auto;overflow-y:hidden;white-space:nowrap;padding:.2em .15em .45em}.miptv__nav button{background:#111b2c;border:1px solid transparent;border-radius:.7em;color:#b9c5d8;padding:.9em;text-align:left;font-size:1em;flex:0 0 auto;white-space:nowrap;text-align:center}',
        '.miptv__nav button.active{background:#12354b;color:#fff;border-color:#29bde6}.miptv button.selector:focus,.miptv button:focus,.miptv input:focus,.miptv .selector.focus{outline:3px solid #43d2f5;outline-offset:3px;border-color:#43d2f5;box-shadow:0 0 0 2px rgba(67,210,245,.22);position:relative;z-index:2}',
        '.miptv__main{display:flex;flex-direction:column;min-width:0;min-height:0;height:100%;overflow:hidden;overscroll-behavior:contain;padding:0 .3em .35em 0}.miptv__hero{background:linear-gradient(110deg,#102c45,#101b31 62%,#17213a);border:1px solid #243b59;border-radius:1.1em;padding:1.8em 2em;margin-bottom:1.5em}',
        '.miptv__eyebrow{color:#45c8ed;text-transform:uppercase;letter-spacing:.15em;font-size:.75em;font-weight:bold}.miptv__hero h2{font-size:2em;margin:.45em 0}.miptv__hero p{color:#aab8cc;margin:0}',
        '.miptv__toolbar{display:flex;gap:.8em;align-items:center;flex-wrap:nowrap;overflow-x:auto;overflow-y:hidden;white-space:nowrap;margin:1em 0 1.2em}.miptv__toolbar input{background:#111b2c;border:1px solid #2a3b55;border-radius:.6em;color:#fff;padding:.8em 1em;min-width:16em;font-size:1em}.miptv__search-label{color:#45c8ed;font-weight:bold;white-space:nowrap}',
        '.miptv__toolbar button{background:#17243a;color:#dce8f7;border:1px solid #2b405e;border-radius:.6em;padding:.75em 1em}',
        '.miptv__groups{display:flex;gap:.5em;overflow-x:auto;overflow-y:hidden;padding:.3em 0 1em;flex:0 0 auto}.miptv__groups button{white-space:nowrap;background:#111b2c;color:#aebbd0;border:1px solid #27364d;border-radius:2em;padding:.55em .9em;flex:0 0 auto}.miptv__groups button.active{background:#16415a;color:#fff;border-color:#35c5e9}',
        '.miptv__grid{display:flex;flex-direction:row;flex:1 1 auto;min-width:0;min-height:0;width:100%;gap:.8em;overflow-x:auto;overflow-y:hidden;overscroll-behavior-x:contain;overscroll-behavior-y:none;align-items:stretch;padding:.45em .35em .8em;scrollbar-width:thin}.miptv__grid>.miptv__card{flex:0 0 11em;width:11em;min-width:11em;max-width:11em}.miptv__card{background:#111b2b;border:1px solid #22334c;border-radius:.8em;min-height:8.4em;padding:1em;color:#fff;text-align:left;display:flex;flex-direction:column;justify-content:space-between;gap:.7em;overflow:hidden;position:relative}',
        '.miptv__card:hover{background:#172a42}.miptv__logo{height:3.3em;display:flex;align-items:center;justify-content:center}.miptv__logo img{max-width:80%;max-height:3.2em;object-fit:contain}.miptv__name{font-weight:700;line-height:1.3}.miptv__meta{font-size:.78em;color:#8ea1bc;display:flex;justify-content:space-between;gap:.5em}.miptv__tags{display:flex;gap:.35em;flex-wrap:wrap}.miptv__tag{font-size:.68em;color:#bfefff;background:#15384c;border:1px solid #285b73;border-radius:1em;padding:.2em .5em}',
        '.miptv__empty{padding:1.3em;color:#98a8bf;background:#111b2b;border-radius:.8em;flex:0 0 auto}.miptv__loading{color:#49c9ec;padding:.7em 0;flex:0 0 auto}.miptv__error{padding:1em;color:#ffb4b4;background:#2a1420;border:1px solid #5c2b38;border-radius:.8em;margin:.6em 0;flex:0 0 auto}',
        '.miptv__preview{display:grid;grid-template-columns:minmax(12em,.9fr) minmax(0,1.1fr);gap:1.2em;background:#0e1929;border:1px solid #29415e;border-radius:1em;padding:1em;margin:1em 0 1.2em;min-height:11em}',
        '.miptv__preview-media{position:relative;min-height:9em;background:#050a12;border-radius:.65em;overflow:hidden;display:flex;align-items:center;justify-content:center}',
        '.miptv__preview-media video,.miptv__preview-media img{width:100%;height:100%;max-height:13em;object-fit:contain}',
        '.miptv__preview-placeholder{color:#8ea1bc;text-align:center;padding:1em}',
        '.miptv__preview-copy{min-width:0;display:flex;flex-direction:column;justify-content:center;gap:.45em}',
        '.miptv__preview-label{font-size:.72em;color:#43c8eb;letter-spacing:.12em;text-transform:uppercase;font-weight:bold}',
        '.miptv__preview-title{font-size:1.25em;font-weight:bold;color:#fff}',
        '.miptv__preview-program{color:#dce8f7;line-height:1.35}',
        '.miptv__preview-meta{font-size:.82em;color:#8ea1bc}',
        '.miptv__preview-progress{height:.3em;background:#26364b;border-radius:1em;overflow:hidden;margin-top:.25em}.miptv__preview-progress span{display:block;height:100%;background:#35c5e9}',
        '.miptv__preview-hint{font-size:.78em;color:#8ea1bc;margin-top:.2em}',
        '.miptv__programs{display:flex;flex-direction:row;gap:.65em;flex:1 1 auto;min-width:0;overflow-x:auto;overflow-y:hidden;overscroll-behavior-x:contain;padding:.4em}.miptv__program{flex:0 0 15em;background:#111b2b;border:1px solid #263a55;border-radius:.7em;padding:1em;margin:0}.miptv__program.current{border-color:#35c5e9;background:#123047}.miptv__program-title{font-weight:700;margin-bottom:.45em}.miptv__program-time{font-size:.85em;color:#8ea1bc}.miptv__guide-back{margin:0 0 1em;background:#17243a;color:#fff;border:1px solid #2b405e;border-radius:.6em;padding:.8em 1em}',
        '.miptv__fav{position:absolute;top:.6em;right:.7em;color:#5a6d88;font-size:1.1em;cursor:pointer;line-height:1;z-index:3}.miptv__fav.active{color:#f4c95d}.miptv__recent{white-space:nowrap;max-width:18em;overflow:hidden;text-overflow:ellipsis;background:#111b2c;color:#e7eef9;border:1px solid #27364d;border-radius:.7em;padding:.8em 1em}.miptv__pages{display:flex;align-items:center;justify-content:center;gap:1.2em;padding:1em}.miptv__pages button{background:#17243a;color:#fff;border:1px solid #2b405e;border-radius:.6em;padding:.8em 1em}.miptv__pages button:disabled{opacity:.35}',
        '.miptv__epg-now{font-size:.72em;color:#7fd4f0;overflow:hidden;text-overflow:ellipsis;white-space:nowrap}',
        '.miptv__resume{border:1px solid #35c5e9!important;background:linear-gradient(110deg,#123a54,#101b31)!important;margin-bottom:1em;min-height:5em}',
        '.miptv__resume .miptv__resume-play{color:#45c8ed;font-weight:bold;letter-spacing:.1em;font-size:.8em}',
        '.miptv__stats{display:flex;gap:.8em;flex-wrap:nowrap;overflow-x:auto;overflow-y:hidden;white-space:nowrap;margin:0 0 1.2em}.miptv__stat{flex:0 0 auto}',
        '.miptv__stat{background:#111b2c;border:1px solid #27364d;border-radius:.7em;padding:.8em 1.2em;color:#b9c5d8;font-size:.92em;min-width:8em}',
        '.miptv__stat b{color:#45c8ed;display:block;font-size:1.4em;margin-bottom:.15em}',
        '.miptv__guide-title{font-size:1.2em;font-weight:bold;color:#fff;margin:.2em 0 .8em}',
        '.miptv__hero-premium{position:relative;overflow:hidden;min-height:17em;display:flex;flex-direction:column;justify-content:center;padding:2.2em 2.6em;border:1px solid rgba(202,170,105,.42);background:radial-gradient(ellipse at 82% 18%,rgba(186,145,74,.24),transparent 34%),linear-gradient(112deg,#080d16 0%,#182231 54%,#2b241b 100%);box-shadow:0 1.2em 3.5em rgba(0,0,0,.28)}',
        '.miptv__hero-premium:after{content:"";position:absolute;right:5%;top:-35%;width:22em;height:22em;border:1px solid rgba(213,180,119,.18);border-radius:50%;box-shadow:0 0 0 2.4em rgba(213,180,119,.035),0 0 0 5em rgba(213,180,119,.025);pointer-events:none}',
        '.miptv__hero-brand{display:flex;align-items:center;gap:.8em;color:#e8d4ad;font-weight:800;letter-spacing:.18em;font-size:.9em;margin-bottom:1.5em;position:relative;z-index:1}',
        '.miptv__hero-brand i{display:block;color:#9b8b70;font-style:normal;font-size:.62em;letter-spacing:.28em;margin-top:.35em}',
        '.miptv__hero-mark{display:flex;align-items:center;justify-content:center;width:2.7em;height:2.7em;border:1px solid #b89b68;border-radius:.55em;color:#e8d4ad;font-family:Georgia,serif;font-size:1.15em}',
        '.miptv__hero-premium .miptv__eyebrow{color:#d3b77f;letter-spacing:.24em}',
        '.miptv__hero-premium h2{font-family:Georgia,serif;font-size:2.6em;letter-spacing:.015em;font-weight:500;color:#f4ead7;margin:.35em 0}',
        '.miptv__hero-premium p{max-width:42em;color:#b9b5ad;font-size:1.05em}',
        '.miptv__hero-foot{display:flex;gap:.8em;align-items:center;color:#b99e70;font-size:.72em;letter-spacing:.2em;font-weight:bold;margin-top:1.7em;position:relative;z-index:1}',
        '.miptv__settings-intro{padding:.35em .2em .6em;flex:0 0 auto}.miptv__settings-intro h2{font-family:Georgia,serif;font-size:2em;font-weight:500;margin:.25em 0;color:#f0e4ce}.miptv__settings-intro p{margin:0;color:#9ba8ba}',
        '.miptv__settings-grid{align-items:stretch}.miptv__settings-grid>.miptv__settings-card{flex:0 0 25em;width:25em;min-width:25em;max-width:25em}',
        '.miptv__settings-card{display:flex;flex-direction:column;align-items:stretch;gap:.75em;background:linear-gradient(145deg,#172131,#0e1521);border:1px solid rgba(183,155,107,.25);border-radius:1em;padding:1.15em;overflow:hidden}',
        '.miptv__settings-card h3{font-family:Georgia,serif;font-size:1.35em;font-weight:500;color:#f0e4ce;margin:0}.miptv__settings-card p{color:#9eacbf;font-size:.88em;line-height:1.4;margin:0}',
        '.miptv__settings-kicker{font-size:.68em;letter-spacing:.2em;color:#c5a975;font-weight:bold}',
        '.miptv__settings-card input{width:100%;min-width:0;background:#080e18;border:1px solid #3b4655;border-radius:.55em;padding:.85em;color:#f5f1e9;font-size:.9em}',
        '.miptv__settings-types{display:flex;gap:.35em;flex-wrap:nowrap}.miptv__settings-types button,.miptv__settings-toggle{background:#202b39;color:#cbd3dc;border:1px solid #3b4655;border-radius:.55em;padding:.7em .8em;white-space:nowrap}',
        '.miptv__settings-types button.active{background:#463b29;color:#f3dfb6;border-color:#b99b68}',
        '.miptv__settings-action{background:linear-gradient(100deg,#8f7447,#b89b68);color:#10151c;border:1px solid #d0b47f;border-radius:.55em;padding:.8em 1em;font-weight:bold}',
        '.miptv__settings-note{font-size:.78em;color:#8593a6;line-height:1.4}.miptv__settings-list{display:flex;flex-direction:column;gap:.4em;max-height:9em;overflow-y:auto}',
        '.miptv__settings-entry{display:flex;align-items:center;justify-content:space-between;gap:.5em;color:#cbd3dc;font-size:.8em}.miptv__settings-entry span{overflow:hidden;text-overflow:ellipsis;white-space:nowrap}.miptv__settings-entry button{background:#34212a;color:#f1b8b8;border:1px solid #68404a;border-radius:.45em;padding:.45em .65em}',
        '@media(max-width:760px){.miptv__hero-premium{padding:1.2em;min-height:14em}.miptv__hero-premium h2{font-size:1.8em}.miptv__settings-grid>.miptv__settings-card{flex-basis:22em;width:22em;min-width:22em;max-width:22em}}',
        '.miptv__nav::-webkit-scrollbar,.miptv__main::-webkit-scrollbar,.miptv__groups::-webkit-scrollbar,.miptv__grid::-webkit-scrollbar{width:0;height:6px}',
        '.miptv__nav::-webkit-scrollbar-thumb,.miptv__main::-webkit-scrollbar-thumb,.miptv__groups::-webkit-scrollbar-thumb{background:#2b405e;border-radius:3px}',
        'body.marisava-iptv-fullscreen .head,body.marisava-iptv-fullscreen .wrap__left,body.marisava-iptv-fullscreen .navigation-bar{display:none!important}',
        'body.marisava-iptv-fullscreen .wrap{height:100vh!important;min-height:100vh!important}',
        'body.marisava-iptv-fullscreen .wrap__content{width:100%!important;max-width:none!important;height:100vh!important;min-height:100vh!important;padding-top:0!important;margin:0!important;transform:none!important;flex:1 1 100%!important}',
        'body.marisava-iptv-fullscreen .activitys,body.marisava-iptv-fullscreen .activitys__slides,body.marisava-iptv-fullscreen .activity,body.marisava-iptv-fullscreen .activity__body{width:100%!important;height:100%!important;min-height:100%!important}',
        '.miptv--channels{padding:.65em 1.2em}',
        '.miptv--channels .miptv__top{display:none}',
        '.miptv--channels .miptv__layout{display:flex;flex-direction:column;gap:.5em;height:100%;min-height:0}',
        '.miptv--channels .miptv__main{display:flex;flex-direction:column;overflow:hidden;min-height:0;height:100%;padding-right:0}',
        '.miptv--channels .miptv__toolbar{flex:0 0 auto;flex-wrap:nowrap;gap:.65em;margin:0 0 .65em;min-height:3.1em}',
        '.miptv--channels .miptv__toolbar input{flex:1 1 auto;min-width:0;max-width:none;height:3.1em;font-size:1.08em}',
        '.miptv--channels .miptv__preview{grid-template-columns:minmax(19em,1.05fr) minmax(0,.95fr);gap:1em;min-height:15em;height:16em;flex:0 0 16em;margin:0 0 .55em;padding:.8em}',
        '.miptv--channels .miptv__preview-media{height:100%;min-height:0;aspect-ratio:16/9}',
        '.miptv--channels .miptv__preview-media video,.miptv--channels .miptv__preview-media img{width:100%;height:100%;max-height:none;object-fit:contain}',
        '.miptv--channels .miptv__preview-copy{gap:.38em}',
        '.miptv--channels .miptv__groups{flex:0 0 auto;margin:0;padding:.2em 0 .55em;max-height:4.4em}',
        '.miptv--channels .miptv__grid{display:flex;flex-direction:row;flex:1 1 auto;min-height:4em;height:auto;max-height:none;overflow-x:auto;overflow-y:hidden}',
        '.miptv--channels .miptv__pages{flex:0 0 auto;padding:.35em 0}',
        '@media(max-width:760px){.miptv{padding:.6em}.miptv__layout{display:flex;flex-direction:column}.miptv__nav{flex-direction:row;overflow-x:auto;overflow-y:hidden}.miptv__nav button{white-space:nowrap}.miptv__hero h2{font-size:1.4em}.miptv--channels .miptv__layout{display:flex;flex-direction:column}.miptv--channels .miptv__preview{grid-template-columns:1fr;min-height:13em;height:13em;flex-basis:13em}.miptv--channels .miptv__preview-copy{display:none}}'
    ].join('');

    /* ---------- screen ---------- */

    function Screen(object) {
        var root = $('<div class="miptv"></div>');
        var self = this;
        var controllerName = 'marisava_iptv_content';
        var previewTimer = null;
        var previewCurrentUrl = '';
        var previewHls = null;
        var previewHlsLoadPromise = null;
        var previewHlsAttempted = false;
        var previewRecoveryTimer = null;
        var previewIndex = 0;
        var minuteTimer = null;

        /* --- preview helpers --- */

        function previewProgram(item) {
            var guide = epgEnabled() && cardEpgEnabled() && item && item.id ? (state.epg[item.id] || []) : [];
            var now = Date.now();
            var current = guide.find(function (program) { return program.start <= now && program.stop > now; });
            var next = current ? guide.find(function (program) { return program.start >= current.stop; }) : guide.find(function (program) { return program.start > now; });
            var percent = current && current.stop > current.start ? Math.max(0, Math.min(100, (now - current.start) / (current.stop - current.start) * 100)) : 0;
            return { current: current, next: next, percent: percent };
        }

        function loadHlsJs() {
            if (window.Hls && window.Hls.isSupported && window.Hls.isSupported()) return Promise.resolve(window.Hls);
            if (previewHlsLoadPromise) return previewHlsLoadPromise;
            previewHlsLoadPromise = new Promise(function (resolve, reject) {
                var sources = [
                    'https://cdn.jsdelivr.net/npm/hls.js@1.5.20/dist/hls.min.js',
                    'https://unpkg.com/hls.js@1.5.20/dist/hls.min.js'
                ];
                var index = 0;
                function nextSource() {
                    if (window.Hls && window.Hls.isSupported && window.Hls.isSupported()) { resolve(window.Hls); return; }
                    if (index >= sources.length) {
                        previewHlsLoadPromise = null;
                        reject(new Error('HLS.js не завантажився або MSE не підтримується'));
                        return;
                    }
                    var script = document.createElement('script');
                    script.src = sources[index++];
                    script.async = true;
                    script.crossOrigin = 'anonymous';
                    script.onload = function () {
                        if (window.Hls && window.Hls.isSupported && window.Hls.isSupported()) resolve(window.Hls);
                        else nextSource();
                    };
                    script.onerror = nextSource;
                    (document.head || document.getElementsByTagName('head')[0] || document.documentElement).appendChild(script);
                }
                nextSource();
            });
            return previewHlsLoadPromise;
        }

        function stopPreviewVideo() {
            if (previewRecoveryTimer) {
                clearTimeout(previewRecoveryTimer);
                previewRecoveryTimer = null;
            }
            var video = root.find('.miptv__preview video')[0];
            if (video) {
                video.onerror = null;
                video.onplaying = null;
                video.onwaiting = null;
                video.onstalled = null;
                video.onended = null;
                try { video.pause(); video.removeAttribute('src'); video.load(); } catch (ignore) {}
            }
            if (previewHls) { try { previewHls.destroy(); } catch (ignoreHls) {} previewHls = null; }
            previewHlsAttempted = false;
            previewCurrentUrl = '';
        }

        function updatePreview(item, allowVideo) {
            var panel = root.find('.miptv__preview');
            if (!panel.length || !item) return;
            var info = previewProgram(item);
            var logo = panel.find('.miptv__preview-logo');
            if (item.logo) logo.attr('src', item.logo).show(); else logo.hide();
            panel.find('.miptv__preview-title').text(item.title || 'Без назви');
            panel.find('.miptv__preview-program').text(info.current ? 'ЗАРАЗ · ' + info.current.title : (state.activeScreen === 'channels' ? 'Поточна передача недоступна' : ''));
            panel.find('.miptv__preview-next').text(info.next ? 'ДАЛІ · ' + info.next.title : '');
            panel.find('.miptv__preview-meta').text(
                (item.group || '') +
                (item.quality ? '  ·  ' + item.quality : '') +
                (item.streamStatus ? '  ·  ' + item.streamStatus : '')
            );
            panel.find('.miptv__preview-progress span').css('width', info.percent + '%');
            var video = panel.find('video')[0];
            if (!video) return;
            var placeholder = panel.find('.miptv__preview-placeholder');
            var isHls = /\.m3u8($|\?)/i.test(item.url || '');
            if (!allowVideo || !item.url || !/^https?:\/\//i.test(item.url)) {
                stopPreviewVideo();
                placeholder.text('Відеопопередній перегляд вимкнений або потік недоступний').show();
                logo.show(); video.hide();
                return;
            }
            if (previewCurrentUrl === item.url) return;
            stopPreviewVideo();
            previewCurrentUrl = item.url;
            previewHlsAttempted = false;
            video.muted = true;
            video.autoplay = true;
            video.playsInline = true;
            video.setAttribute('muted', 'muted');
            video.setAttribute('autoplay', 'autoplay');
            video.setAttribute('playsinline', 'playsinline');
            video.setAttribute('webkit-playsinline', 'webkit-playsinline');
            video.preload = 'auto';
            placeholder.text('Підключення до трансляції…').show();
            video.style.display = 'block';
            logo.hide();

            function showError(message) {
                if (previewCurrentUrl === item.url) placeholder.text(message).show();
            }
            function startWithHlsJs() {
                if (previewHlsAttempted || previewHls || previewCurrentUrl !== item.url) return;
                previewHlsAttempted = true;
                loadHlsJs().then(function (Hls) {
                    if (previewCurrentUrl !== item.url) return;
                    if (!Hls.isSupported()) throw new Error('Цей пристрій не підтримує HLS/MSE');
                    previewHls = new Hls({
                        maxBufferLength: 20,
                        maxMaxBufferLength: 30,
                        backBufferLength: 30,
                        maxBufferSize: 30 * 1000 * 1000,
                        liveSyncDurationCount: 3,
                        liveMaxLatencyDurationCount: 6,
                        manifestLoadingMaxRetry: 6,
                        levelLoadingMaxRetry: 6,
                        fragLoadingMaxRetry: 6,
                        fragLoadingRetryDelay: 1000,
                        enableWorker: false,
                        lowLatencyMode: false
                    });
                    var activeHls = previewHls;
                    activeHls.on(Hls.Events.MANIFEST_PARSED, function () {
                        if (previewHls !== activeHls || previewCurrentUrl !== item.url) return;
                        var playResult = video.play();
                        if (playResult && typeof playResult.catch === 'function') {
                            playResult.catch(function () { showError('Натисніть OK на каналі, щоб відкрити повний перегляд'); });
                        }
                    });
                    var networkRecoveries = 0;
                    var mediaRecoveries = 0;
                    activeHls.on(Hls.Events.ERROR, function (event, data) {
                        if (previewHls !== activeHls || previewCurrentUrl !== item.url || !data || !data.fatal) return;
                        if (data.type === Hls.ErrorTypes.NETWORK_ERROR && networkRecoveries < 6) {
                            networkRecoveries++;
                            try { activeHls.startLoad(); return; } catch (ignoreNetworkRecovery) {}
                        }
                        if (data.type === Hls.ErrorTypes.MEDIA_ERROR && mediaRecoveries < 4) {
                            mediaRecoveries++;
                            try { activeHls.recoverMediaError(); return; } catch (ignoreRecovery) {}
                        }
                        showError('Потік перервався: пристрій або сервер не відновив трансляцію');
                    });
                    activeHls.loadSource(item.url);
                    activeHls.attachMedia(video);
                }).catch(function () {
                    showError('Не вдалося завантажити HLS-декодер. Перевірте інтернет або підтримку відео пристроєм');
                    logo.show();
                });
            }

            video.onplaying = function () {
                if (previewRecoveryTimer) {
                    clearTimeout(previewRecoveryTimer);
                    previewRecoveryTimer = null;
                }
                if (previewCurrentUrl === item.url) placeholder.hide();
            };
            function recoverStalledPreview() {
                if (previewRecoveryTimer) clearTimeout(previewRecoveryTimer);
                previewRecoveryTimer = setTimeout(function () {
                    previewRecoveryTimer = null;
                    if (previewCurrentUrl !== item.url) return;
                    if (previewHls) {
                        try { previewHls.startLoad(); } catch (ignoreStartLoad) {}
                    }
                    var playResult = video.play();
                    if (playResult && typeof playResult.catch === 'function') {
                        playResult.catch(function () {});
                    }
                }, 7000);
            }
            video.onwaiting = recoverStalledPreview;
            video.onstalled = recoverStalledPreview;
            video.onended = function () {
                if (previewCurrentUrl !== item.url || state.activeScreen !== 'channels') return;
                try { video.currentTime = 0; } catch (ignoreTime) {}
                var playResult = video.play();
                if (playResult && typeof playResult.catch === 'function') {
                    playResult.catch(function () {});
                }
            };
            video.onerror = function () {
                if (previewCurrentUrl !== item.url) return;
                if (isHls && !previewHlsAttempted) startWithHlsJs();
                else showError('Помилка відтворення потоку. Спробуйте відкрити канал повністю');
            };

            var canNative = !!(video.canPlayType && (
                video.canPlayType('application/vnd.apple.mpegurl') ||
                video.canPlayType('application/x-mpegURL')
            ));
            if (isHls && !canNative) startWithHlsJs();
            else {
                try {
                    video.src = item.url;
                    var playResult = video.play();
                    if (playResult && typeof playResult.catch === 'function') {
                        playResult.catch(function () {
                            if (isHls) startWithHlsJs();
                            else showError('Пристрій не дозволив запустити мініперегляд');
                        });
                    }
                } catch (error) {
                    if (isHls) startWithHlsJs();
                    else showError('Мініперегляд недоступний для цього потоку');
                }
            }
        }

        function schedulePreview(index) {
            if (['channels', 'movies', 'series'].indexOf(state.activeScreen) < 0) return;
            previewIndex = Math.max(0, Number(index) || 0);
            if (previewTimer) clearTimeout(previewTimer);
            previewTimer = setTimeout(function () {
                var item = currentItems()[previewIndex];
                if (item) updatePreview(item, previewVideoEnabled());
            }, previewDelay());
        }

        function stopPreview() {
            if (previewTimer) clearTimeout(previewTimer);
            previewTimer = null;
            stopPreviewVideo();
        }

        /* --- navigation --- */

        function scrollFocusedElement(el) {
            if (!el || !el.getBoundingClientRect) return;
            var container = el.closest ? el.closest('.miptv__grid, .miptv__groups, .miptv__nav, .miptv__toolbar, .miptv__main') : null;
            if (!container) return;
            var itemRect = el.getBoundingClientRect();
            var box = container.getBoundingClientRect();
            if (itemRect.left < box.left) container.scrollLeft -= (box.left - itemRect.left) + 12;
            else if (itemRect.right > box.right) container.scrollLeft += (itemRect.right - box.right) + 12;
        }

        function navigationZone(el) {
            if (!el || !el.closest) return '';
            if (el.closest('.miptv__nav')) return 'nav';
            if (el.closest('.miptv__toolbar')) return 'toolbar';
            if (el.closest('.miptv__groups')) return 'groups';
            if (el.closest('.miptv__grid')) return 'grid';
            return 'main';
        }

        function rememberFocus(focusId, zone) {
            if (!focusId) return;
            if (!state.focusMemory[state.activeScreen]) state.focusMemory[state.activeScreen] = {};
            state.focusMemory[state.activeScreen][zone || 'main'] = focusId;
            if (zone && zone !== 'nav') state.focusMemory[state.activeScreen].content = focusId;
            state.focusKey = focusId;
        }

        function focusElement(el) {
            if (!el) return;
            var focusId = el.getAttribute && el.getAttribute('data-focus-id');
            if (focusId) rememberFocus(focusId, navigationZone(el));
            try {
                // Rebuild Lampa's selector collection after every DOM replacement.
                Lampa.Controller.collectionSet(root);
                Lampa.Controller.collectionFocus(el, root);
            } catch (e) {
                try { if (el.focus) el.focus(); } catch (e2) {}
            }
            scrollFocusedElement(el);
        }

        function firstFocusable(selector) {
            var found = root.find(selector);
            return found && found.length ? found[0] : null;
        }

        function rememberedFocusable(zone, selector) {
            var memory = state.focusMemory[state.activeScreen] || {};
            var key = memory[zone];
            if (key) {
                var remembered = root.find('[data-focus-id="' + key + '"]');
                if (remembered.length) return remembered[0];
            }
            return firstFocusable(selector);
        }

        function moveWithinZone(selector, direction, current) {
            var list = root.find(selector);
            var currentIndex = -1;
            list.each(function (index) {
                if (this === current) currentIndex = index;
            });
            if (currentIndex < 0) return false;
            var nextIndex = currentIndex + (direction === 'left' ? -1 : 1);
            if (nextIndex >= 0 && nextIndex < list.length) {
                focusElement(list[nextIndex]);
                return true;
            }

            // Load the next catalogue batch only when the remote reaches the
            // last currently rendered card; keep focus on the first new card.
            if (selector === '.miptv__grid .selector' && direction === 'right') {
                var allItems = currentItems();
                var visibleCount = Math.min(allItems.length, (state.page + 1) * gridPageSize());
                if (!state.loading && visibleCount < allItems.length) {
                    state.page++;
                    state.focusKey = 'item-' + visibleCount;
                    render();
                    return true;
                }
            }
            return false;
        }

        function moveFocus(direction) {
            var current = root.find('.selector.focus')[0] ||
                root.find('.selector:focus')[0] ||
                (state.focusKey ? firstFocusable('[data-focus-id="' + state.focusKey + '"]') : null);

            if (!current) {
                focusElement(firstFocusable('.miptv__nav .selector.active') || firstFocusable('.selector'));
                return;
            }

            var zone = navigationZone(current);
            if (direction === 'left' || direction === 'right') {
                var horizontalZones = {
                    nav: '.miptv__nav .selector',
                    toolbar: '.miptv__toolbar .selector',
                    groups: '.miptv__groups .selector',
                    grid: '.miptv__grid .selector',
                    main: '.miptv__main .selector'
                };
                moveWithinZone(horizontalZones[zone] || '.miptv__main .selector', direction, current);
                return;
            }

            var target = null;
            var hasGroups = !!firstFocusable('.miptv__groups .selector');
            if (direction === 'down') {
                if (zone === 'nav') {
                    target = hasGroups
                        ? rememberedFocusable('groups', '.miptv__groups .selector.active')
                        : rememberedFocusable('toolbar', '.miptv__toolbar .selector');
                    if (!target) target = rememberedFocusable('grid', '.miptv__grid .selector');
                    if (!target) target = firstFocusable('.miptv__main .selector');
                } else if (zone === 'toolbar') {
                    target = hasGroups
                        ? rememberedFocusable('groups', '.miptv__groups .selector.active')
                        : rememberedFocusable('grid', '.miptv__grid .selector');
                    if (!target) target = firstFocusable('.miptv__main .selector');
                } else if (zone === 'groups') {
                    target = rememberedFocusable('grid', '.miptv__grid .selector');
                    if (!target) target = firstFocusable('.miptv__main .selector');
                }
            } else if (direction === 'up') {
                if (zone === 'grid') {
                    target = rememberedFocusable('groups', '.miptv__groups .selector.active') ||
                        rememberedFocusable('toolbar', '.miptv__toolbar .selector') ||
                        firstFocusable('.miptv__nav .selector.active');
                } else if (zone === 'groups') {
                    target = rememberedFocusable('toolbar', '.miptv__toolbar .selector') ||
                        firstFocusable('.miptv__nav .selector.active');
                } else if (zone === 'toolbar' || zone === 'main') {
                    target = firstFocusable('.miptv__nav .selector.active');
                }
            }
            if (target) focusElement(target);
        }

        function handleBack() {
            if (state.activeScreen === 'guide' && state.guideChannelId) {
                state.guideChannelId = '';
                state.focusKey = 'screen-guide';
                render();
                return;
            }

            var current = root.find('.selector.focus')[0] ||
                root.find('.selector:focus')[0] ||
                (state.focusKey ? firstFocusable('[data-focus-id="' + state.focusKey + '"]') : null);
            var zone = navigationZone(current);
            var target = null;

            if (zone === 'grid') {
                target = rememberedFocusable('groups', '.miptv__groups .selector.active') ||
                    rememberedFocusable('toolbar', '.miptv__toolbar .selector');
            } else if (zone === 'groups' || zone === 'toolbar' || zone === 'main') {
                target = firstFocusable('.miptv__nav .selector.active');
            }

            if (target) {
                focusElement(target);
                return;
            }

            if (zone === 'nav' && state.activeScreen !== 'home') {
                switchScreen('home');
                return;
            }
            if (state.activeScreen === 'home' && zone !== 'nav') {
                focusElement(firstFocusable('.miptv__nav [data-screen="home"]'));
                return;
            }
            if (state.activeScreen === 'home' && zone === 'nav' &&
                    state.focusKey !== 'nav-home') {
                focusElement(firstFocusable('.miptv__nav [data-screen="home"]'));
                return;
            }
            Lampa.Activity.backward();
        }

        /* --- html builders --- */

        function statusText() {
            var parts = [];
            if (state.loading) parts.push('Завантаження…');
            parts.push('Канали: ' + state.channels.length);
            if (state.movies.length) parts.push('Фільми: ' + state.movies.length);
            if (state.series.length) parts.push('Серіали: ' + state.series.length);
            if (state.epgLoaded) parts.push('EPG: ✓');
            else if (state.epgError) parts.push('EPG: ✗');
            return parts.join(' · ');
        }

        function cardHtml(item, index) {
            var info = state.activeScreen === 'channels' || state.activeScreen === 'guide' ? previewProgram(item) : { current: null };
            var tags = (item.groups && item.groups.length ? item.groups : [item.group || 'Інше']).slice(0, 2);
            return '<button class="miptv__card selector" data-item="' + index + '" data-focus-id="item-' + index + '">' +
                '<span class="miptv__fav' + (isFavorite(item) ? ' active' : '') + '" data-fav="' + index + '">' + STAR_SVG + '</span>' +
                '<div class="miptv__logo">' + (item.logo ? '<img src="' + escapeHtml(item.logo) + '" alt="" onerror="this.style.display=\'none\'">' : '') + '</div>' +
                '<div class="miptv__name">' + escapeHtml(item.title) + '</div>' +
                (info.current ? '<div class="miptv__epg-now">' + escapeHtml(info.current.title) + '</div>' : '') +
                '<div class="miptv__meta"><span>' + escapeHtml(item.quality || item.streamStatus || '') + '</span><span>' + escapeHtml(item.source || '') + '</span></div>' +
                '<div class="miptv__tags">' + tags.map(function (t) { return '<span class="miptv__tag">' + escapeHtml(t) + '</span>'; }).join('') + '</div>' +
                '</button>';
        }

        function previewPanelHtml() {
            return '<div class="miptv__preview">' +
                '<div class="miptv__preview-media">' +
                '<div class="miptv__preview-placeholder">Виберіть елемент для перегляду</div>' +
                '<img class="miptv__preview-logo" style="display:none" alt="">' +
                '<video playsinline webkit-playsinline preload="none" style="display:none"></video>' +
                '</div>' +
                '<div class="miptv__preview-copy">' +
                '<div class="miptv__preview-label">Попередній перегляд</div>' +
                '<div class="miptv__preview-title"></div>' +
                '<div class="miptv__preview-program"></div>' +
                '<div class="miptv__preview-next"></div>' +
                '<div class="miptv__preview-meta"></div>' +
                '<div class="miptv__preview-progress"><span style="width:0%"></span></div>' +
                '<div class="miptv__preview-hint">OK — дивитися · довге OK — в обране · пауза/стоп — у плеєрі</div>' +
                '</div></div>';
        }

        function renderHome() {
            var html = '<div class="miptv__hero miptv__hero-premium">' +
                '<div class="miptv__hero-brand"><span class="miptv__hero-mark">M</span><span>MARISAVA <i>ENTERTAINMENT</i></span></div>' +
                '<div class="miptv__eyebrow">PREMIUM IPTV EXPERIENCE</div>' +
                '<h2>Ваш простір розваг</h2>' +
                '<p>Телебачення наживо, кіно та серіали — в одному елегантному інтерфейсі.</p>' +
                '<div class="miptv__hero-foot"><span>LIVE TV</span><span>·</span><span>MOVIES</span><span>·</span><span>SERIES</span></div></div>';
            if (state.history.length) {
                var last = state.history[0];
                html += '<button class="miptv__card selector miptv__resume" data-resume="0" data-focus-id="resume-0">' +
                    '<div class="miptv__resume-play">▶ ПРОДОВЖИТИ ПЕРЕГЛЯД</div>' +
                    '<div class="miptv__name">' + escapeHtml(last.title) + '</div>' +
                    '<div class="miptv__meta"><span>' + escapeHtml(last.group || last.type || '') + '</span></div></button>';
            }
            html += '<div class="miptv__stats">' +
                '<div class="miptv__stat"><b>' + state.channels.length + '</b>ТБ-канали</div>' +
                '<div class="miptv__stat"><b>' + state.movies.length + '</b>Фільми</div>' +
                '<div class="miptv__stat"><b>' + state.series.length + '</b>Серіали</div>' +
                '<div class="miptv__stat"><b>' + state.favorites.length + '</b>Обране</div></div>';
            if (state.error) html += '<div class="miptv__error">' + escapeHtml(state.error) + '</div>';
            return html;
        }

        function renderSettings() {
            var playlists = state.customPlaylists || [];
            var html = '<div class="miptv__settings-intro"><div class="miptv__eyebrow">PERSONAL CONTROL CENTER</div>' +
                '<h2>Налаштування плеєра</h2><p>Керуйте джерелами контенту та поведінкою IPTV.</p></div>' +
                '<div class="miptv__grid miptv__settings-grid">' +
                '<section class="miptv__settings-card"><div class="miptv__settings-kicker">01 / CONTENT</div>' +
                '<h3>Плейлисти</h3><p>Додайте власний M3U-плейлист за прямим HTTP(S)-посиланням.</p>' +
                '<input class="selector" type="text" value="' + escapeHtml(state.settingsPlaylistUrl) + '" placeholder="https://example.com/playlist.m3u" data-setting-input="playlist" data-focus-id="settings-playlist-url">' +
                '<div class="miptv__settings-types">' +
                ['channels', 'movies', 'series'].map(function (type) {
                    var label = type === 'channels' ? 'Телеканали' : type === 'movies' ? 'Фільми' : 'Серіали';
                    return '<button class="selector' + (state.settingsPlaylistType === type ? ' active' : '') + '" data-playlist-type="' + type + '" data-focus-id="settings-type-' + type + '">' + label + '</button>';
                }).join('') +
                '</div><button class="selector miptv__settings-action" data-setting-add-playlist="1" data-focus-id="settings-add-playlist">＋ Додати плейлист</button>' +
                (playlists.length ? '<div class="miptv__settings-list">' + playlists.map(function (playlist, index) {
                    return '<div class="miptv__settings-entry"><span>' + escapeHtml(playlist.name || playlist.url) + '</span>' +
                        '<button class="selector" data-playlist-remove="' + index + '" data-focus-id="settings-remove-' + index + '">Видалити</button></div>';
                }).join('') + '</div>' : '<div class="miptv__settings-note">Власних плейлистів поки немає.</div>') +
                '</section>' +
                '<section class="miptv__settings-card"><div class="miptv__settings-kicker">02 / PROGRAM GUIDE</div>' +
                '<h3>Програма передач</h3><p>Додайте власне джерело EPG у форматі XMLTV (.xml або .xml.gz, якщо сервер повертає XML).</p>' +
                '<input class="selector" type="text" value="' + escapeHtml(state.settingsEpgUrl || state.customEpgUrl) + '" placeholder="https://example.com/epg.xml" data-setting-input="epg" data-focus-id="settings-epg-url">' +
                '<button class="selector miptv__settings-action" data-setting-save-epg="1" data-focus-id="settings-save-epg">Зберегти джерело EPG</button>' +
                '<div class="miptv__settings-note">' + (state.customEpgUrl ? 'Власне джерело EPG підключено.' : 'Використовуються стандартні джерела EPG.') + '</div>' +
                '</section>' +
                '<section class="miptv__settings-card"><div class="miptv__settings-kicker">03 / PLAYER</div><h3>Відтворення та інтерфейс</h3>' +
                '<p>Швидкі перемикачі основних функцій плеєра.</p>' +
                '<button class="selector miptv__settings-toggle" data-setting-toggle="preview" data-focus-id="settings-preview">Відеоперегляд: ' + (previewVideoEnabled() ? 'Увімкнено' : 'Вимкнено') + '</button>' +
                '<button class="selector miptv__settings-toggle" data-setting-toggle="epg" data-focus-id="settings-epg">Програма передач: ' + (epgEnabled() ? 'Увімкнено' : 'Вимкнено') + '</button>' +
                '<button class="selector miptv__settings-toggle" data-setting-toggle="card-epg" data-focus-id="settings-card-epg">Передачі на картках: ' + (cardEpgEnabled() ? 'Увімкнено' : 'Вимкнено') + '</button>' +
                '<button class="selector miptv__settings-toggle" data-setting-toggle="page-size" data-focus-id="settings-page-size">Карток за завантаження: ' + gridPageSize() + '</button>' +
                '</section>' +
                '<section class="miptv__settings-card"><div class="miptv__settings-kicker">04 / MAINTENANCE</div><h3>Обслуговування</h3>' +
                '<p>Оновіть каталоги та програму передач після зміни джерел.</p>' +
                '<button class="selector miptv__settings-action" data-setting-refresh="1" data-focus-id="settings-refresh">⟳ Оновити каталоги та EPG</button>' +
                '<div class="miptv__settings-note">Налаштування та власні посилання зберігаються локально на цьому пристрої.</div>' +
                '</section></div>';
            return html;
        }

        function renderGuideList(items) {
            if (!items.length) return '<div class="miptv__empty">Немає каналів з програмою передач. Спробуйте оновити EPG кнопкою «Оновити».</div>';
            return '<div class="miptv__grid">' + items.map(function (item, index) { return cardHtml(item, index); }).join('') + '</div>';
        }

        function renderGuidePrograms() {
            var channel = state.channels.find(function (c) { return (c.id || '') === state.guideChannelId; }) || { title: state.guideChannelId };
            var guide = state.epg[state.guideChannelId] || [];
            var now = Date.now();
            var html = '<button class="miptv__guide-back selector" data-guide-back="1" data-focus-id="guide-back">← Назад до списку каналів</button>' +
                '<div class="miptv__guide-title">' + escapeHtml(channel.title) + '</div>';
            if (!guide.length) return html + '<div class="miptv__empty">Програма для цього каналу відсутня.</div>';
            html += '<div class="miptv__programs">';
            guide.slice(0, 60).forEach(function (program) {
                var current = program.start <= now && program.stop > now;
                var time = new Date(program.start).toLocaleTimeString([], {hour: '2-digit', minute: '2-digit'}) +
                    ' – ' + new Date(program.stop).toLocaleTimeString([], {hour: '2-digit', minute: '2-digit'});
                html += '<div class="miptv__program' + (current ? ' current' : '') + '">' +
                    '<div class="miptv__program-time">' + time + (current ? ' · ЗАРАЗ' : '') + '</div>' +
                    '<div class="miptv__program-title">' + escapeHtml(program.title) + '</div></div>';
            });
            return html + '</div>';
        }

        /* --- main render --- */

        function render() {
            root.toggleClass('miptv--channels', state.activeScreen === 'channels');
            var nav = [
                ['home', 'Головна'], ['channels', 'ТБ-канали'],
                ['movies', 'Фільми'], ['series', 'Серіали'], ['favorites', 'Обране'], ['history', 'Історія'],
                ['settings', 'Налаштування']
            ];
            var allItems = currentItems();
            var pageSize = gridPageSize();
            var pageCount = Math.max(1, Math.ceil(allItems.length / pageSize));
            state.page = Math.max(0, Math.min(state.page, pageCount - 1));
            var items = allItems.slice(0, (state.page + 1) * pageSize);
            var previousScroll = {};
            ['nav', 'toolbar', 'groups', 'grid', 'programs'].forEach(function (name) {
                var rail = root.find('.miptv__' + name)[0];
                previousScroll[name] = rail ? rail.scrollLeft : 0;
            });

            var groups = uniqueGroups(state.activeScreen === 'movies' ? state.movies :
                state.activeScreen === 'series' ? state.series : state.channels);
            if (['channels', 'guide'].indexOf(state.activeScreen) >= 0 && groups.indexOf('Premium ресурс') < 0) {
                groups.push('Premium ресурс');
            }
            if (state.category === 'Antena TV') {
                groups = ['Усі', 'Усі категорії'].concat(groups.filter(function (group) { return group.indexOf('Antena TV / ') === 0; }));
            } else {
                groups = groups.filter(function (group) { return group.indexOf('Antena TV / ') !== 0; });
            }

            var html = '<div class="miptv__top">' +
                '<div class="miptv__brand">MARISAVA <span>IPTV</span></div>' +
                '<div class="miptv__status">' + escapeHtml(statusText()) + '</div></div>' +
                '<div class="miptv__layout">' +
                '<div class="miptv__nav">' + nav.map(function (entry) {
                    return '<button class="selector' + (state.activeScreen === entry[0] ? ' active' : '') + '" data-screen="' + entry[0] + '" data-focus-id="nav-' + entry[0] + '">' + entry[1] + '</button>';
                }).join('') + '</div>' +
                '<div class="miptv__main">';

            if (state.activeScreen === 'home') {
                html += renderHome();
            } else if (state.activeScreen === 'settings') {
                html += renderSettings();
            } else if (state.activeScreen === 'guide' && state.guideChannelId) {
                html += renderGuidePrograms();
            } else {
                // toolbar
                html += '<div class="miptv__toolbar">' +
                    '<span class="miptv__search-label">Пошук</span>' +
                    '<input class="selector" type="text" value="' + escapeHtml(state.search) + '" placeholder="Назва, група, передача…" data-focus-id="search">' +
                    '<button class="selector" data-search="1" data-focus-id="search-open">⌨ Ввести</button>' +
                    (state.search ? '<button class="selector" data-search-clear="1" data-focus-id="search-clear">✕ Очистити</button>' : '') +
                    '<button class="selector" data-refresh="1" data-focus-id="refresh">⟳ Оновити</button></div>';
                // groups
                if (['channels', 'guide', 'movies', 'series'].indexOf(state.activeScreen) >= 0 && groups.length > 1) {
                    html += '<div class="miptv__groups">' + groups.map(function (group, gi) {
                        return '<button class="selector' + (state.category === group ? ' active' : '') + '" data-group="' + escapeHtml(group) + '" data-focus-id="group-' + gi + '">' + escapeHtml(group) + '</button>';
                    }).join('') + '</div>';
                }
                if (state.activeScreen === 'guide') {
                    html += renderGuideList(items);
                } else {
                    if (['channels', 'movies', 'series'].indexOf(state.activeScreen) >= 0) html += previewPanelHtml();
                    if (state.loading) html += '<div class="miptv__loading">Завантаження каталогів…</div>';
                    if (state.error) html += '<div class="miptv__error">' + escapeHtml(state.error) + '</div>';
                    if (items.length) {
                        html += '<div class="miptv__grid">' + items.map(function (item, index) { return cardHtml(item, index); }).join('') + '</div>';
                    } else if (!state.loading) {
                        html += '<div class="miptv__empty">Нічого не знайдено. Спробуйте змінити категорію або запит.</div>';
                    }
                }
            }

            html += '</div></div>';
            root.html(html);
            bindEvents();

            ['nav', 'toolbar', 'groups', 'grid', 'programs'].forEach(function (name) {
                var rail = root.find('.miptv__' + name)[0];
                if (rail && previousScroll[name]) {
                    try { rail.scrollLeft = previousScroll[name]; } catch (e) {}
                }
            });
            if (state.activeScreen === 'channels' && items.length) {
                var focusedItem = /^item-(\\d+)$/.exec(state.focusKey || '');
                schedulePreview(focusedItem ? Number(focusedItem[1]) : previewIndex);
            }
            if (state.focusKey && Lampa.Controller && Lampa.Controller.enabled) {
                try {
                    var enabledController = Lampa.Controller.enabled();
                    var enabledName = typeof enabledController === 'string'
                        ? enabledController
                        : enabledController && enabledController.name;
                    if (enabledName === controllerName) {
                        Lampa.Controller.collectionSet(root);
                        var focusTarget = root.find('[data-focus-id="' + state.focusKey + '"]');
                        Lampa.Controller.collectionFocus(focusTarget.length ? focusTarget[0] : false, root);
                    }
                } catch (e) {}
            }
        }

        /* --- events --- */

        function openKeyboard() {
            if (Lampa.Keyboard && Lampa.Keyboard.open) {
                try {
                    Lampa.Keyboard.open({
                        value: state.search,
                        placeholder: 'Назва, група, передача…',
                        callback: function (value) {
                            state.search = (value || '').trim();
                            state.page = 0;
                            state.focusKey = 'item-0';
                            render();
                        }
                    });
                    return;
                } catch (e) {}
            }
            var input = root.find('.miptv__toolbar input')[0];
            if (input && input.focus) input.focus();
        }

        function switchScreen(screen) {
            if (state.activeScreen === screen) return;
            state.screenMemory[state.activeScreen] = {
                category: state.category,
                page: state.page,
                focusKey: state.focusKey
            };
            state.activeScreen = screen;
            var saved = state.screenMemory[screen];
            state.page = saved ? saved.page : 0;
            state.category = saved ? saved.category : 'Усі';
            state.guideChannelId = '';
            var focusMemory = state.focusMemory[screen] || {};
            var savedFocus = saved && saved.focusKey;
            if (screen === 'settings' && !savedFocus) savedFocus = focusMemory.content || '';
            if (!savedFocus || savedFocus.indexOf('nav-') === 0) {
                savedFocus = focusMemory.content || '';
            }
            state.focusKey = screen === 'home' ? 'nav-home' :
                screen === 'settings' ? 'settings-playlist-url' :
                (savedFocus || (['channels', 'guide', 'movies', 'series'].indexOf(screen) >= 0 ? 'group-0' : 'item-0'));
            stopPreview();
            render();
        }

        function bindEvents() {
            var searchInput = root.find('.miptv__toolbar input');
            var searchDebounced = debounce(function () {
                state.search = (searchInput.val() || '').trim();
                state.page = 0;
                render();
            }, 350);
            searchInput.on('input', searchDebounced);

            root.find('[data-screen]').on('hover:focus', function () {
                state.focusKey = $(this).attr('data-focus-id') || ('screen-' + $(this).attr('data-screen'));
            });
            root.find('[data-screen]').on('hover:enter click', function () {
                switchScreen($(this).attr('data-screen'));
            });

            root.find('[data-group]').on('hover:focus', function () {
                state.focusKey = $(this).attr('data-focus-id');
                scrollFocusedElement(this);
            });
            root.find('[data-group]').on('hover:enter click', function () {
                var group = $(this).attr('data-group');
                state.category = group === 'Усі категорії' ? 'Antena TV' : group;
                state.page = 0;
                state.focusKey = $(this).attr('data-focus-id') || 'group-0';
                render();
            });

            root.find('.miptv__grid').on('scroll', function () {
                if (state.loading || (state.page + 1) * gridPageSize() >= currentItems().length) return;
                if (this.scrollLeft + this.clientWidth >= this.scrollWidth - 420) {
                    state.page++;
                    render();
                }
            });

            root.find('[data-page]').on('hover:focus', function () { state.focusKey = $(this).attr('data-focus-id'); });
            root.find('[data-page]').on('hover:enter click', function () {
                var action = $(this).attr('data-page');
                if (action === 'prev' && state.page > 0) state.page--;
                else if (action === 'more') state.page++;
                else return;
                state.focusKey = action === 'more' ? 'page-more' : 'page-prev';
                render();
            });

            root.find('[data-search]').on('hover:focus', function () { state.focusKey = 'search-open'; });
            root.find('[data-search]').on('hover:enter click', openKeyboard);
            searchInput.on('hover:focus', function () { state.focusKey = 'search'; });
            searchInput.on('hover:enter', openKeyboard);

            root.find('[data-search-clear]').on('hover:focus', function () { state.focusKey = 'search-clear'; });
            root.find('[data-search-clear]').on('hover:enter click', function () {
                state.search = '';
                state.page = 0;
                state.focusKey = 'search';
                render();
            });

            root.find('[data-refresh]').on('hover:focus', function () { state.focusKey = 'refresh'; });
            root.find('[data-refresh]').on('hover:enter click', function () {
                if (Lampa.Noty) Lampa.Noty.show('Оновлення каталогів та EPG…');
                state.page = 0;
                loadCatalogues(true).then(function () {
                    if (state.refreshView) state.refreshView();
                });
            });

            root.find('[data-guide-back]').on('hover:focus', function () { state.focusKey = 'guide-back'; });
            root.find('[data-guide-back]').on('hover:enter click', function () {
                state.guideChannelId = '';
                state.focusKey = 'screen-guide';
                render();
            });

            root.find('[data-setting-input]').on('input', function () {
                var kind = $(this).attr('data-setting-input');
                if (kind === 'playlist') state.settingsPlaylistUrl = $(this).val() || '';
                if (kind === 'epg') state.settingsEpgUrl = $(this).val() || '';
            });
            root.find('[data-setting-input]').on('hover:enter', function () {
                var input = this;
                var kind = $(input).attr('data-setting-input');
                var currentValue = kind === 'playlist' ? state.settingsPlaylistUrl : state.settingsEpgUrl;
                if (Lampa.Keyboard && Lampa.Keyboard.open) {
                    Lampa.Keyboard.open({
                        value: currentValue || '',
                        placeholder: kind === 'playlist' ? 'Посилання на M3U-плейлист' : 'Посилання на XMLTV EPG',
                        callback: function (value) {
                            if (kind === 'playlist') state.settingsPlaylistUrl = value || '';
                            else state.settingsEpgUrl = value || '';
                            render();
                        }
                    });
                } else if (input && input.focus) input.focus();
            });
            root.find('[data-playlist-type]').on('hover:focus', function () {
                state.focusKey = $(this).attr('data-focus-id');
            });
            root.find('[data-playlist-type]').on('hover:enter click', function () {
                state.settingsPlaylistType = $(this).attr('data-playlist-type');
                state.focusKey = $(this).attr('data-focus-id');
                render();
            });
            root.find('[data-setting-add-playlist]').on('hover:enter click', function () {
                var url = String(state.settingsPlaylistUrl || '').trim();
                if (!/^https?:\/\//i.test(url)) {
                    if (Lampa.Noty) Lampa.Noty.show('Вкажіть коректне HTTP(S)-посилання на M3U');
                    return;
                }
                if ((state.customPlaylists || []).some(function (item) { return item.url === url; })) {
                    if (Lampa.Noty) Lampa.Noty.show('Цей плейлист уже додано');
                    return;
                }
                var name = 'Мій плейлист ' + (state.customPlaylists.length + 1);
                state.customPlaylists.push({ name: name, url: url, type: state.settingsPlaylistType });
                saveStore('custom_playlists', state.customPlaylists);
                state.settingsPlaylistUrl = '';
                state.focusKey = 'settings-add-playlist';
                loadCatalogues(true).then(render);
                if (Lampa.Noty) Lampa.Noty.show('Плейлист додано');
            });
            root.find('[data-playlist-remove]').on('hover:enter click', function () {
                var index = Number($(this).attr('data-playlist-remove'));
                if (index < 0 || index >= state.customPlaylists.length) return;
                state.customPlaylists.splice(index, 1);
                saveStore('custom_playlists', state.customPlaylists);
                state.focusKey = 'settings-add-playlist';
                loadCatalogues(true).then(render);
            });
            root.find('[data-setting-save-epg]').on('hover:enter click', function () {
                var url = String(state.settingsEpgUrl || '').trim();
                if (url && !/^https?:\/\//i.test(url)) {
                    if (Lampa.Noty) Lampa.Noty.show('Вкажіть коректне HTTP(S)-посилання на XMLTV');
                    return;
                }
                state.customEpgUrl = url;
                saveStore('custom_epg_url', url);
                state.focusKey = 'settings-save-epg';
                loadEPG(true).then(render);
                if (Lampa.Noty) Lampa.Noty.show(url ? 'Джерело EPG збережено' : 'Власне джерело EPG видалено');
            });
            root.find('[data-setting-toggle]').on('hover:enter click', function () {
                var setting = $(this).attr('data-setting-toggle');
                if (setting === 'preview') {
                    saveStore('preview_video', !previewVideoEnabled());
                    if (typeof state.stopPreview === 'function') state.stopPreview();
                } else if (setting === 'epg') {
                    saveStore('show_epg', !epgEnabled());
                    if (epgEnabled()) loadEPG(true);
                    else { state.epg = {}; state.epgLoaded = false; scheduleEpgRefresh(); }
                } else if (setting === 'card-epg') {
                    saveStore('card_epg', !cardEpgEnabled());
                } else if (setting === 'page-size') {
                    var nextSize = gridPageSize() === 24 ? 48 : gridPageSize() === 48 ? 96 : 24;
                    saveStore('page_size', String(nextSize));
                }
                state.focusKey = 'settings-' + (setting === 'card-epg' ? 'card-epg' : setting === 'page-size' ? 'page-size' : setting);
                render();
            });
            root.find('[data-setting-refresh]').on('hover:enter click', function () {
                state.focusKey = 'settings-refresh';
                loadCatalogues(true).then(render);
                if (Lampa.Noty) Lampa.Noty.show('Оновлення каталогів та EPG…');
            });

            root.find('[data-resume]').on('hover:focus', function () { state.focusKey = 'resume-0'; });
            root.find('[data-resume]').on('hover:enter click', function () {
                playHistoryEntry(state.history[0]);
            });

            root.find('[data-fav]').on('click', function (event) {
                if (event && event.stopPropagation) event.stopPropagation();
                var index = Number($(this).attr('data-fav'));
                var item = currentItems()[index];
                if (!item) return;
                toggleFavorite(item);
                render();
                if (Lampa.Noty) Lampa.Noty.show(isFavorite(item) ? 'Додано в обране' : 'Видалено з обраного');
            });

            root.find('.selector').on('hover:focus', function () {
                var focusId = $(this).attr('data-focus-id');
                if (focusId) rememberFocus(focusId, navigationZone(this));
                if ($(this).is('[data-item]')) {
                    scrollFocusedElement(this);
                    schedulePreview(Number($(this).attr('data-item')));
                }
            });

            root.find('[data-item]').on('hover:long', function () {
                var index = Number($(this).attr('data-item'));
                var item = currentItems()[index];
                if (!item) return;
                toggleFavorite(item);
                render();
                if (Lampa.Noty) Lampa.Noty.show(isFavorite(item) ? 'Додано в обране' : 'Видалено з обраного');
            });

            root.find('[data-item]').on('hover:enter', function () {
                var index = Number($(this).attr('data-item'));
                var item = currentItems()[index];
                if (!item) return;
                if (state.activeScreen === 'guide') {
                    state.guideChannelId = item.id || item.tvg_id || '';
                    if (!state.guideChannelId) {
                        if (Lampa.Noty) Lampa.Noty.show('Для цього каналу немає ідентифікатора програми передач');
                        return;
                    }
                    state.focusKey = 'guide-back';
                    stopPreview();
                    render();
                } else if (state.activeScreen === 'channels') {
                    playChannel(item, state.channels.indexOf(item));
                } else if (state.activeScreen === 'favorites') {
                    var favIndex = state.channels.indexOf(item);
                    if (favIndex >= 0) playChannel(item, favIndex);
                    else playVod(item, item.type || 'movies');
                } else if (state.activeScreen === 'history') {
                    playHistoryEntry(item);
                } else {
                    playVod(item, state.activeScreen);
                }
            });
        }

        /* --- controller --- */

        function activateController() {
            if (!Lampa.Controller) return;
            if (document.body && document.body.classList) document.body.classList.add('marisava-iptv-fullscreen');
            Lampa.Controller.add(controllerName, {
                invisible: true,
                toggle: function () {
                    Lampa.Controller.collectionSet(root);
                    var focusTarget = state.focusKey ? root.find('[data-focus-id="' + state.focusKey + '"]') : false;
                    Lampa.Controller.collectionFocus(focusTarget && focusTarget.length ? focusTarget[0] : false, root);
                    if (state.activeScreen === 'channels') schedulePreview(previewIndex);
                },
                left: function () { moveFocus('left'); },
                right: function () { moveFocus('right'); },
                up: function () { moveFocus('up'); },
                down: function () { moveFocus('down'); },
                back: handleBack
            });
            Lampa.Controller.toggle(controllerName);
        }

        /* --- lifecycle --- */

        function startTicker() {
            stopTicker();
            minuteTimer = setTimeout(function () {
                if (root.is(':visible') && state.activeScreen === 'channels') {
                    var item = currentItems()[previewIndex];
                    if (item) updatePreview(item, previewVideoEnabled());
                }
                startTicker();
            }, 60000);
        }

        function stopTicker() {
            if (minuteTimer) { clearTimeout(minuteTimer); minuteTimer = null; }
        }

        this.create = function () {
            if (!document.getElementById(PLUGIN_ID + '_style')) {
                $('<style id="' + PLUGIN_ID + '_style"></style>').text(STYLE).appendTo('head');
            }
            state.refreshView = render;
            state.stopPreview = stopPreview;
            if (!state.channels.length && !state.movies.length && !state.series.length) {
                loadCatalogues().then(render);
                render();
            } else render();
            return root;
        };
        this.start = function () {
            state.restoreController = activateController;
            activateController();
            startTicker();
        };
        this.stop = function () {
            stopPreview();
            stopTicker();
            if (document.body && document.body.classList) document.body.classList.remove('marisava-iptv-fullscreen');
            if (state.restoreController === activateController) state.restoreController = null;
        };
        this.render = function () { return root; };
        this.pause = function () { stopPreview(); };
        this.destroy = function () {
            stopPreview();
            stopTicker();
            if (document.body && document.body.classList) document.body.classList.remove('marisava-iptv-fullscreen');
            if (state.restoreController === activateController) state.restoreController = null;
            if (state.stopPreview === stopPreview) state.stopPreview = null;
            state.refreshView = null;
            root.remove();
        };
        this.empty = function () {};
    }

    /* ---------- registration ---------- */

    var componentRegistered = false;
    var menuRegistered = false;
    var settingsRegistered = false;
    var lastInitError = '';

    function showInitError(message) {
        lastInitError = message || 'Невідома помилка ініціалізації';
        try {
            if (window.Lampa && Lampa.Noty && Lampa.Noty.show) {
                Lampa.Noty.show('IPTV Player: ' + lastInitError);
            }
        } catch (ignore) {}
        try {
            if (window.console && console.error) console.error('[Marisava IPTV]', lastInitError);
        } catch (ignore2) {}
    }

    function rerenderPlugin() {
        if (state.refreshView) {
            try { state.refreshView(); } catch (e) {}
        }
    }

    function initSettings() {
        if (!Lampa.SettingsApi) return;
        Lampa.SettingsApi.addComponent({
            component: PLUGIN_ID,
            name: 'Marisava IPTV',
            icon: '<svg viewBox="0 0 24 24"><path fill="currentColor" d="M3 5h18v14H3z"/></svg>'
        });
        Lampa.SettingsApi.addParam({
            component: PLUGIN_ID,
            param: { name: PLUGIN_ID + '_show_epg', type: 'trigger', default: true },
            field: { name: 'Показувати програму передач (EPG)' },
            onChange: function () {
                if (epgEnabled()) loadEPG(true).then(rerenderPlugin);
                else {
                    state.epg = {};
                    state.epgLoaded = false;
                    scheduleEpgRefresh();
                    rerenderPlugin();
                }
            }
        });
        Lampa.SettingsApi.addParam({
            component: PLUGIN_ID,
            param: { name: PLUGIN_ID + '_preview_video', type: 'trigger', default: true },
            field: { name: 'Відео в попередньому перегляді' },
            onChange: function () {
                if (typeof state.stopPreview === 'function') state.stopPreview();
                rerenderPlugin();
            }
        });
        Lampa.SettingsApi.addParam({
            component: PLUGIN_ID,
            param: { name: PLUGIN_ID + '_preview_delay', type: 'select', values: { '250': '0.25 с', '450': '0.45 с', '800': '0.8 с', '1200': '1.2 с' }, default: '450' },
            field: { name: 'Затримка попереднього перегляду' }
        });
        Lampa.SettingsApi.addParam({
            component: PLUGIN_ID,
            param: { name: PLUGIN_ID + '_card_epg', type: 'trigger', default: true },
            field: { name: 'Поточна передача на картках каналів' },
            onChange: rerenderPlugin
        });
        Lampa.SettingsApi.addParam({
            component: PLUGIN_ID,
            param: { name: PLUGIN_ID + '_page_size', type: 'select', values: { '24': '24', '48': '48', '96': '96' }, default: '48' },
            field: { name: 'Елементів на сторінці' },
            onChange: function () { state.page = 0; rerenderPlugin(); }
        });
        Lampa.SettingsApi.addParam({
            component: PLUGIN_ID,
            param: { name: PLUGIN_ID + '_epg_refresh', type: 'select', values: { '0': 'Вимкнено', '15': '15 хвилин', '30': '30 хвилин', '60': '60 хвилин' }, default: '0' },
            field: { name: 'Автооновлення EPG' },
            onChange: function () { scheduleEpgRefresh(); }
        });
    }

    function init() {
        try {
            if (!window.Lampa || !Lampa.Component || !Lampa.Activity) return false;
            if (typeof Lampa.Component.add !== 'function' || typeof Lampa.Activity.push !== 'function') {
                throw new Error('У цій збірці відсутні Component.add або Activity.push');
            }
            if (typeof window.$ !== 'function' && typeof window.jQuery !== 'function') {
                throw new Error('Не знайдено бібліотеку jQuery Lampa');
            }

            if (!componentRegistered) {
                var existing = typeof Lampa.Component.get === 'function' ?
                    Lampa.Component.get('marisava_iptv_screen') : null;
                if (!existing) Lampa.Component.add('marisava_iptv_screen', Screen);
                componentRegistered = true;
            }

            if (!menuRegistered) {
                var menuList = $('.menu .menu__list').eq(0);
                if (!menuList.length) return false;

                if (!document.getElementById(PLUGIN_ID + '_menu')) {
                    var item = $('<li id="' + PLUGIN_ID + '_menu" class="menu__item selector">' +
                        '<div class="menu__ico"><svg viewBox="0 0 24 24" width="24" height="24"><path fill="currentColor" d="M3 5h18v14H3zM7 2l5 3 5-3 1 2-6 4-6-4z"/></svg></div>' +
                        '<div class="menu__text">IPTV Player</div></li>');
                    item.on('hover:enter click', function () {
                        state.activeScreen = 'home';
                        state.focusKey = 'nav-home';
                        Lampa.Activity.push({
                            url: '', title: 'IPTV Player',
                            component: 'marisava_iptv_screen', page: 1
                        });
                    });
                    menuList.append(item);
                }
                menuRegistered = !!document.getElementById(PLUGIN_ID + '_menu');
            }

            if (!settingsRegistered && Lampa.SettingsApi) {
                try {
                    initSettings();
                    settingsRegistered = true;
                } catch (settingsError) {
                    showInitError('екран додано, але налаштування не зареєстровано: ' +
                        (settingsError && settingsError.message ? settingsError.message : settingsError));
                    settingsRegistered = true;
                }
            }

            return componentRegistered && menuRegistered;
        } catch (error) {
            showInitError(error && error.message ? error.message : error);
            return false;
        }
    }

    // Follow Lampa's documented lifecycle. Avoid setInterval: older embedded
    // WebViews and isolated test contexts may not expose it to plugin scope.
    var listenerAttached = false;
    var initCompleted = false;
    var bootAttempts = 0;

    function scheduleInit() {
        if (initCompleted) return;
        bootAttempts++;
        try {
            if (init()) {
                initCompleted = true;
                return;
            }
        } catch (error) {
            showInitError(error && error.message ? error.message : error);
        }
        if (bootAttempts < 120) {
            setTimeout(scheduleInit, 250);
        } else {
            showInitError(lastInitError ||
                'меню або компоненти Lampa не з’явилися протягом 30 секунд');
        }
    }

    function waitForAppReady() {
        if (window.appready) {
            scheduleInit();
            return;
        }
        if (window.Lampa && Lampa.Listener &&
                typeof Lampa.Listener.follow === 'function') {
            if (listenerAttached) return;
            listenerAttached = true;
            Lampa.Listener.follow('app', function (event) {
                if (event && event.type === 'ready') scheduleInit();
            });
            return;
        }
        if (bootAttempts < 120) {
            bootAttempts++;
            setTimeout(waitForAppReady, 250);
        } else {
            showInitError('не вдалося дочекатися ядра Lampa та події app:ready');
        }
    }

    waitForAppReady();
})();