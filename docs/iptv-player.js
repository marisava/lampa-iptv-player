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
        activeScreen: 'home',
        category: 'Усі',
        search: '',
        page: 0,
        loading: false,
        error: '',
        refreshView: null,
        focusKey: '',
        guideChannelId: '',
        restoreController: null,
        stopPreview: null
    };

    if (window[PLUGIN_ID + '_ready']) return;
    window[PLUGIN_ID + '_ready'] = true;

    function readStore(key, fallback) {
        try {
            var value = Lampa.Storage.get(PLUGIN_ID + '_' + key, fallback);
            return value || fallback;
        } catch (e) { return fallback; }
    }

    function saveStore(key, value) {
        try { Lampa.Storage.set(PLUGIN_ID + '_' + key, value); } catch (e) {}
    }

    function escapeHtml(value) {
        return String(value == null ? '' : value).replace(/[&<>"']/g, function (c) {
            return {'&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;',"'":'&#39;'}[c];
        });
    }

    function parseAttributes(line) {
        var attrs = {};
        var re = /([\w-]+)="([^"]*)"/g;
        var match;
        while ((match = re.exec(line))) attrs[match[1]] = match[2];
        return attrs;
    }

    function parseM3U(text) {
        var lines = String(text || '').replace(/^\uFEFF/, '').split(/\r?\n/);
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

    function loadCatalogues(force) {
        if (state.loading && !force) return Promise.resolve();
        state.loading = true;
        state.error = '';
        state.premium = [];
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
        return Promise.all(jobs.map(function (job) {
            return job.catch(function (error) { return error; });
        })).then(function (results) {
            state.loading = false;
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

    function loadEPG() {
        if (!epgEnabled()) return Promise.resolve();
        return Promise.all([
            requestText(URLS.epg).then(function (content) {
                var payload = JSON.parse(content);
                return payload && payload.channels ? payload.channels : {};
            }).catch(function () { return {}; }),
            requestText(URLS.antenaEpg).then(parseXmltv).catch(function () { return {}; })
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
            var namesToId = {};
            var ambiguousNames = {};
            Object.keys(antennaGuide.namesById || {}).forEach(function (id) {
                (antennaGuide.namesById[id] || []).forEach(function (name) {
                    var key = normalizeEpgName(name);
                    if (!key) return;
                    if (namesToId[key] && namesToId[key] !== id) ambiguousNames[key] = true;
                    else namesToId[key] = id;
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

    function epgEnabled() {
        try { return !Lampa.Storage || Lampa.Storage.field(PLUGIN_ID + '_show_epg') !== false; }
        catch (e) { return true; }
    }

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

    var STYLE = [
        '.miptv{position:relative;top:0;color:#f4f7ff;background:#080d19;width:100%;height:100vh;min-height:100vh;padding:1em 1.5em;overflow:hidden;display:flex;flex-direction:column;box-sizing:border-box;font-family:Arial,sans-serif}',
        '.miptv *{box-sizing:border-box}.miptv__top{display:flex;align-items:center;justify-content:space-between;margin-bottom:.8em;flex:0 0 auto}',
        '.miptv__brand{font-size:1.45em;font-weight:800;letter-spacing:.08em}.miptv__brand span{color:#36c7ed}',
        '.miptv__status{color:#8290a8;font-size:.85em}.miptv__layout{display:grid;grid-template-columns:11em minmax(0,1fr);gap:1.2em;flex:1 1 auto;min-height:0;height:100%;overflow:hidden}',
        '.miptv__nav{display:flex;flex-direction:column;gap:.55em;min-height:0;overflow-y:auto}.miptv__nav button{background:#111b2c;border:1px solid transparent;border-radius:.7em;color:#b9c5d8;padding:.9em;text-align:left;font-size:1em;flex:0 0 auto}',
        '.miptv__nav button.active{background:#12354b;color:#fff;border-color:#29bde6}.miptv button.selector:focus,.miptv button:focus,.miptv .selector.focus{outline:3px solid #43d2f5;outline-offset:3px;border-color:#43d2f5;box-shadow:0 0 0 2px rgba(67,210,245,.22);position:relative;z-index:2}',
        '.miptv__main{min-width:0;min-height:0;height:100%;overflow-y:auto;overflow-x:hidden;overscroll-behavior:contain;padding:0 .3em .8em 0;scrollbar-width:thin}.miptv__hero{background:linear-gradient(110deg,#102c45,#101b31 62%,#17213a);border:1px solid #243b59;border-radius:1.1em;padding:1.8em 2em;margin-bottom:1.5em}',
        '.miptv__eyebrow{color:#45c8ed;text-transform:uppercase;letter-spacing:.15em;font-size:.75em;font-weight:bold}.miptv__hero h2{font-size:2em;margin:.45em 0}.miptv__hero p{color:#aab8cc;margin:0}',
        '.miptv__toolbar{display:flex;gap:.8em;align-items:center;flex-wrap:wrap;margin:1em 0 1.2em}.miptv__toolbar input{background:#111b2c;border:1px solid #2a3b55;border-radius:.6em;color:#fff;padding:.8em 1em;min-width:16em;font-size:1em}.miptv__search-label{color:#45c8ed;font-weight:bold;white-space:nowrap}',
        '.miptv__toolbar button{background:#17243a;color:#dce8f7;border:1px solid #2b405e;border-radius:.6em;padding:.75em 1em}',
        '.miptv__groups{display:flex;gap:.5em;overflow-x:auto;overflow-y:hidden;padding:.3em 0 1em;flex:0 0 auto}.miptv__groups button{white-space:nowrap;background:#111b2c;color:#aebbd0;border:1px solid #27364d;border-radius:2em;padding:.55em .9em;flex:0 0 auto}.miptv__groups button.active{background:#16415a;color:#fff;border-color:#35c5e9}',
        '.miptv__grid{display:grid;grid-template-columns:repeat(auto-fill,minmax(11em,1fr));gap:.8em;max-height:none;overflow:visible;align-content:start;padding:.3em}.miptv__card{background:#111b2b;border:1px solid #22334c;border-radius:.8em;min-height:8.4em;padding:1em;color:#fff;text-align:left;display:flex;flex-direction:column;justify-content:space-between;gap:.7em;overflow:hidden}',
        '.miptv__card:hover{background:#172a42}.miptv__logo{height:3.3em;display:flex;align-items:center;justify-content:center}.miptv__logo img{max-width:80%;max-height:3.2em;object-fit:contain}.miptv__name{font-weight:700;line-height:1.3}.miptv__meta{font-size:.78em;color:#8ea1bc;display:flex;justify-content:space-between;gap:.5em}.miptv__tags{display:flex;gap:.35em;flex-wrap:wrap}.miptv__tag{font-size:.68em;color:#bfefff;background:#15384c;border:1px solid #285b73;border-radius:1em;padding:.2em .5em}',
        '.miptv__empty{padding:1.3em;color:#98a8bf;background:#111b2b;border-radius:.8em;flex:0 0 auto}.miptv__loading{color:#49c9ec;padding:.7em 0;flex:0 0 auto}',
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
        '.miptv__program{background:#111b2b;border:1px solid #263a55;border-radius:.7em;padding:1em;margin:.55em 0}.miptv__program.current{border-color:#35c5e9;background:#123047}.miptv__program-title{font-weight:700;margin-bottom:.45em}.miptv__program-time{font-size:.85em;color:#8ea1bc}.miptv__guide-back{margin:0 0 1em;background:#17243a;color:#fff;border:1px solid #2b405e;border-radius:.6em;padding:.8em 1em}',
        '.miptv__fav{float:right;color:#f4c95d;font-size:1.2em;cursor:pointer}.miptv__recent{white-space:nowrap;max-width:18em;overflow:hidden;text-overflow:ellipsis;background:#111b2c;color:#e7eef9;border:1px solid #27364d;border-radius:.7em;padding:.8em 1em}.miptv__pages{display:flex;align-items:center;justify-content:center;gap:1.2em;padding:1em}.miptv__pages button{background:#17243a;color:#fff;border:1px solid #2b405e;border-radius:.6em;padding:.8em 1em}.miptv__pages button:disabled{opacity:.35}',
        'body.marisava-iptv-fullscreen .head,body.marisava-iptv-fullscreen .wrap__left,body.marisava-iptv-fullscreen .navigation-bar{display:none!important}',
        'body.marisava-iptv-fullscreen .wrap{height:100vh!important;min-height:100vh!important}',
        'body.marisava-iptv-fullscreen .wrap__content{width:100%!important;max-width:none!important;height:100vh!important;min-height:100vh!important;padding-top:0!important;margin:0!important;transform:none!important;flex:1 1 100%!important}',
        'body.marisava-iptv-fullscreen .activitys,body.marisava-iptv-fullscreen .activitys__slides,body.marisava-iptv-fullscreen .activity,body.marisava-iptv-fullscreen .activity__body{width:100%!important;height:100%!important;min-height:100%!important}',
        '.miptv--channels{padding:.65em 1.2em}',
        '.miptv--channels .miptv__top{display:none}',
        '.miptv--channels .miptv__layout{grid-template-columns:10.5em minmax(0,1fr);gap:1em;height:100%;min-height:0}',
        '.miptv--channels .miptv__main{display:flex;flex-direction:column;overflow:hidden;min-height:0;height:100%;padding-right:0}',
        '.miptv--channels .miptv__toolbar{flex:0 0 auto;flex-wrap:nowrap;gap:.65em;margin:0 0 .65em;min-height:3.1em}',
        '.miptv--channels .miptv__toolbar input{flex:1 1 auto;min-width:0;max-width:none;height:3.1em;font-size:1.08em}',
        '.miptv--channels .miptv__preview{grid-template-columns:minmax(19em,1.05fr) minmax(0,.95fr);gap:1em;min-height:15em;height:16em;flex:0 0 16em;margin:0 0 .55em;padding:.8em}',
        '.miptv--channels .miptv__preview-media{height:100%;min-height:0;aspect-ratio:16/9}',
        '.miptv--channels .miptv__preview-media video,.miptv--channels .miptv__preview-media img{width:100%;height:100%;max-height:none;object-fit:contain}',
        '.miptv--channels .miptv__preview-copy{gap:.38em}',
        '.miptv--channels .miptv__groups{flex:0 0 auto;margin:0;padding:.2em 0 .55em;max-height:4.4em}',
        '.miptv--channels .miptv__grid{flex:1 1 auto;min-height:4em;height:auto;max-height:none;overflow-y:auto;overflow-x:hidden}',
        '.miptv--channels .miptv__pages{flex:0 0 auto;padding:.35em 0}',
        '@media(max-width:760px){.miptv{padding:.6em}.miptv__layout{grid-template-columns:1fr}.miptv__nav{flex-direction:row;overflow:auto}.miptv__nav button{white-space:nowrap}.miptv__hero h2{font-size:1.4em}.miptv--channels .miptv__layout{grid-template-columns:1fr}.miptv--channels .miptv__preview{grid-template-columns:1fr;min-height:13em;height:13em;flex-basis:13em}.miptv--channels .miptv__preview-copy{display:none}}'
    ].join('');

    function Screen(object) {
        var root = $('<div class="miptv"></div>');
        var self = this;
        var controllerName = 'marisava_iptv_content';
        var previewTimer = null;
        var previewCurrentUrl = '';
        var previewHls = null;

        function previewProgram(item) {
            var guide = epgEnabled() && item && item.id ? (state.epg[item.id] || []) : [];
            var now = Date.now();
            var current = guide.find(function (program) { return program.start <= now && program.stop > now; });
            var next = current ? guide.find(function (program) { return program.start >= current.stop; }) : guide.find(function (program) { return program.start > now; });
            var percent = current && current.stop > current.start ? Math.max(0, Math.min(100, (now - current.start) / (current.stop - current.start) * 100)) : 0;
            return { current: current, next: next, percent: percent };
        }

        function updatePreview(item, allowVideo) {
            var panel = root.find('.miptv__preview');
            if (!panel.length || !item) return;
            var info = previewProgram(item);
            var logo = panel.find('.miptv__preview-logo');
            if (item.logo) logo.attr('src', item.logo).show(); else logo.hide();
            panel.find('.miptv__preview-title').text(item.title || 'Телеканал');
            panel.find('.miptv__preview-program').text(info.current ? 'ЗАРАЗ · ' + info.current.title : 'Поточна передача недоступна');
            panel.find('.miptv__preview-next').text(info.next ? 'Далі · ' + info.next.title : 'Наступна передача невідома');
            panel.find('.miptv__preview-meta').text(item.group || 'Телеканал');
            panel.find('.miptv__preview-progress span').css('width', info.percent + '%');
            var video = panel.find('video')[0];
            if (!video) return;
            var canNativeHls = video.canPlayType && (video.canPlayType('application/vnd.apple.mpegurl') || video.canPlayType('application/x-mpegURL'));
            var canHlsJs = !!(window.Hls && window.Hls.isSupported && window.Hls.isSupported());
            if (!allowVideo || (!canNativeHls && !canHlsJs) || !item.url || !/^https?:\/\//i.test(item.url)) {
                if (video.getAttribute('src') || previewHls) { try { video.pause(); video.removeAttribute('src'); video.load(); } catch (ignore) {} if (previewHls) { try { previewHls.destroy(); } catch (ignoreHls) {} previewHls = null; } previewCurrentUrl = ''; }
                panel.find('.miptv__preview-placeholder').text((canNativeHls || canHlsJs) ? 'Виберіть канал для перегляду' : 'Відеопопередній перегляд залежить від підтримки HLS пристроєм').show();
                logo.show(); video.hide(); return;
            }
            panel.find('.miptv__preview-placeholder').hide(); video.show(); logo.hide();
            if (previewCurrentUrl !== item.url) {
                try {
                    video.pause();
                    if (previewHls) { previewHls.destroy(); previewHls = null; }
                    video.removeAttribute('src');
                    previewCurrentUrl = item.url;
                    if (canNativeHls) {
                        video.src = item.url;
                        var nativePlay = video.play();
                        if (nativePlay && typeof nativePlay.catch === 'function') nativePlay.catch(function () {
                            panel.find('.miptv__preview-placeholder').text('Пристрій не дозволив запустити мініперегляд').show();
                        });
                    } else {
                        previewHls = new window.Hls({ maxBufferLength: 8, maxMaxBufferLength: 12, enableWorker: false });
                        var activeHls = previewHls;
                        previewHls.on(window.Hls.Events.MANIFEST_PARSED, function () {
                            if (previewHls !== activeHls) return;
                            var hlsPlay = video.play();
                            if (hlsPlay && typeof hlsPlay.catch === 'function') hlsPlay.catch(function () {
                                panel.find('.miptv__preview-placeholder').text('Пристрій не дозволив запустити мініперегляд').show();
                            });
                        });
                        previewHls.on(window.Hls.Events.ERROR, function (event, data) {
                            if (previewHls === activeHls && data && data.fatal) {
                                panel.find('.miptv__preview-placeholder').text('Не вдалося відтворити попередній перегляд цього потоку').show();
                            }
                        });
                        previewHls.loadSource(item.url);
                        previewHls.attachMedia(video);
                    }
                } catch (error) { panel.find('.miptv__preview-placeholder').text('Мініперегляд недоступний для цього потоку').show(); }
            }
        }

        function schedulePreview(index) {
            if (state.activeScreen !== 'channels') return;
            if (previewTimer) clearTimeout(previewTimer);
            previewTimer = setTimeout(function () { var item = currentItems()[index]; if (item) updatePreview(item, true); }, 450);
        }

        function stopPreview() {
            if (previewTimer) clearTimeout(previewTimer);
            previewTimer = null;
            var video = root.find('.miptv__preview video')[0];
            if (video) { try { video.pause(); video.removeAttribute('src'); video.load(); } catch (ignore) {} }
            if (previewHls) { try { previewHls.destroy(); } catch (ignoreHls) {} previewHls = null; }
            previewCurrentUrl = '';
        }

        function render() {
            root.toggleClass('miptv--channels', state.activeScreen === 'channels');
            var nav = [
                ['home', 'Головна'], ['channels', 'ТБ-канали'],
                ['movies', 'Фільми'], ['series', 'Серіали'], ['favorites', 'Обране'], ['history', 'Історія']
            ];
            var isHome = state.activeScreen === 'home';
            var allItems = currentItems();
            // Keep startup light on Smart TVs: render a small batch and add more as the user scrolls.
            var pageSize = 48;
            var pageCount = Math.max(1, Math.ceil(allItems.length / pageSize));
            state.page = Math.max(0, Math.min(state.page, pageCount - 1));
            var items = allItems.slice(0, (state.page + 1) * pageSize);
            var previousMain = root.find('.miptv__main')[0];
            var previousScrollTop = previousMain ? previousMain.scrollTop : 0;
            var groups = uniqueGroups(state.activeScreen === 'movies' ? state.movies :
                state.activeScreen === 'series' ? state.series : state.channels);
            if (['channels', 'guide'].indexOf(state.activeScreen) >= 0 && groups.indexOf('Premium ресурс') < 0) {
                groups.push('Premium ресурс');
            }
            // Antena TV is a parent category; reveal its original source groups only after entering it.
            if (state.category === 'Antena TV') {
                groups = ['Усі', 'Усі категорії'].concat(groups.filter(function (group) { return group.indexOf('Antena TV / ') === 0; }));
            } else {
                groups = groups.filter(function (group) { return group.indexOf('Antena TV / ') !== 0; });
            }
            var html = '<div class="miptv__top"><div class="miptv__brand">MARISA<span>VA</span> IPTV</div>' +
                '<div class="miptv__status">SMART TV PLAYER</div></div><div class="miptv__layout"><aside class="miptv__nav">';
            nav.forEach(function (entry) {
                html += '<button class="selector ' + (state.activeScreen === entry[0] ? 'active' : '') +
                    '" data-screen="' + entry[0] + '" data-focus-id="screen-' + entry[0] + '">' + entry[1] + '</button>';
            });
            html += '</aside><main class="miptv__main">';
            if (isHome) {
                html += '<section class="miptv__hero"><div class="miptv__eyebrow">Вітаємо у вашому IPTV</div>' +
                    '<h2>Усе телебачення в одному місці</h2><p>Канали наживо, фільми, серіали та програма передач.</p></section>';
                html += '<div class="miptv__toolbar"><button class="selector" data-screen="channels">Перейти до телеканалів →</button>' +
                    '<button class="selector" data-screen="movies">Фільми</button><button class="selector" data-screen="series">Серіали</button></div>';
                if (state.history.length) {
                    html += '<h3>Продовжити перегляд</h3><div class="miptv__groups">';
                    state.history.slice(0, 6).forEach(function (entry, index) {
                        html += '<button class="miptv__recent selector" data-history="' + index + '" data-focus-id="home-history-' + index + '">' +
                            escapeHtml(entry.title) + '</button>';
                    });
                    html += '</div>';
                }
                var onAir = epgEnabled() ? state.channels.filter(function (channel) { return (state.epg[channel.id] || []).length; }).slice(0, 5) : [];
                if (onAir.length) {
                    html += '<h3>Зараз в ефірі</h3><div class="miptv__groups">';
                    onAir.forEach(function (channel) {
                        var currentProgram = (state.epg[channel.id] || []).find(function (p) { return p.start <= Date.now() && p.stop > Date.now(); });
                    html += '<button class="miptv__card selector" data-home-channel="' + state.channels.indexOf(channel) + '" data-focus-id="home-channel-' + state.channels.indexOf(channel) + '"><div class="miptv__name">' + escapeHtml(channel.title) +
                            '</div><div class="miptv__meta">' + escapeHtml(currentProgram ? currentProgram.title : 'Програма передач') + '</div></button>';
                    });
                    html += '</div>';
                } else {
                    html += '<div class="miptv__meta">Програма передач завантажується разом із каталогом.</div>';
                }
                if (state.movies.length) {
                    html += '<h3>Фільми</h3><div class="miptv__groups">';
                    state.movies.slice(0, 8).forEach(function (movie, index) {
                        html += '<button class="miptv__recent selector" data-home-vod="movies" data-home-index="' + index + '" data-focus-id="home-movie-' + index + '">' + escapeHtml(movie.title) + '</button>';
                    });
                    html += '</div>';
                }
                if (state.series.length) {
                    html += '<h3>Серіали</h3><div class="miptv__groups">';
                    state.series.slice(0, 8).forEach(function (series, index) {
                        html += '<button class="miptv__recent selector" data-home-vod="series" data-home-index="' + index + '" data-focus-id="home-series-' + index + '">' + escapeHtml(series.title) + '</button>';
                    });
                    html += '</div>';
                }
                if (state.loading) html += '<div class="miptv__loading">Завантаження каталогів…</div>';
                if (state.epgError) html += '<div class="miptv__meta">EPG: ' + escapeHtml(state.epgError) + '</div>';
                html += '<div class="miptv__meta">Телеканали: ' + state.channels.length + ' · Фільми: ' +
                    state.movies.length + ' · Серіали: ' + state.series.length + '</div>';
            } else if (state.activeScreen === 'guide' && state.guideChannelId) {
                var guideChannel = state.channels.find(function (channel) { return channel.id === state.guideChannelId; });
                var programmes = epgEnabled() ? (state.epg[state.guideChannelId] || []) : [];
                html += '<div class="miptv__eyebrow">MARISAVA IPTV / ПРОГРАМА ПЕРЕДАЧ</div>';
                html += '<button class="selector miptv__guide-back" data-guide-back="1" data-focus-id="guide-back">← До списку каналів</button>';
                html += '<h2>' + escapeHtml(guideChannel ? guideChannel.title : 'Програма передач') + '</h2>';
                if (state.epgError) html += '<div class="miptv__empty">Не вдалося завантажити програму: ' + escapeHtml(state.epgError) + '</div>';
                else if (!programmes.length) html += '<div class="miptv__empty">Для цього каналу програма передач відсутня.</div>';
                else {
                    html += '<div class="miptv__grid">';
                    programmes.forEach(function (programme) {
                        var isCurrent = programme.start <= Date.now() && programme.stop > Date.now();
                        var startTime = programme.start ? new Date(programme.start).toLocaleString() : '';
                        var stopTime = programme.stop ? new Date(programme.stop).toLocaleTimeString() : '';
                        html += '<div class="miptv__program' + (isCurrent ? ' current' : '') + '">';
                        html += '<div class="miptv__program-title">' + (isCurrent ? '● ЗАРАЗ · ' : '') + escapeHtml(programme.title || 'Без назви') + '</div>';
                        html += '<div class="miptv__program-time">' + escapeHtml(startTime) +
                            (stopTime ? ' — ' + escapeHtml(stopTime) : '') + '</div></div>';
                    });
                    html += '</div>';
                }
            } else {
                if (state.activeScreen === 'channels') {
                    html += '<div class="miptv__toolbar"><label class="miptv__search-label">Пошук ТБ-каналів</label>' +
                        '<input class="miptv__search selector" data-focus-id="iptv-search" type="search" placeholder="Введіть назву каналу..." value="' +
                        escapeHtml(state.search) + '"><button class="selector" data-action="refresh">Оновити</button></div>';
                    var previewItem = items[0] || allItems[0];
                    var previewInfo = previewProgram(previewItem);
                    var previewLogo = previewItem && previewItem.logo ? '<img class="miptv__preview-logo" src="' + escapeHtml(previewItem.logo) + '" alt="">' : '<img class="miptv__preview-logo" style="display:none" alt="">';
                    html += '<section class="miptv__preview"><div class="miptv__preview-media"><video muted autoplay playsinline preload="none" style="display:none"></video>' + previewLogo + '<div class="miptv__preview-placeholder">Мініперегляд з’явиться після вибору каналу</div></div>' +
                        '<div class="miptv__preview-copy"><div class="miptv__preview-label">Попередній перегляд</div><div class="miptv__preview-title">' + escapeHtml(previewItem ? previewItem.title : 'Оберіть канал') + '</div>' +
                        '<div class="miptv__preview-program">' + escapeHtml(previewInfo.current ? 'ЗАРАЗ · ' + previewInfo.current.title : 'Поточна передача недоступна') + '</div>' +
                        '<div class="miptv__preview-next">' + escapeHtml(previewInfo.next ? 'Далі · ' + previewInfo.next.title : 'Наступна передача невідома') + '</div>' +
                        '<div class="miptv__preview-meta">' + escapeHtml(previewItem ? previewItem.group : 'Телеканал') + '</div>' +
                        '<div class="miptv__preview-progress"><span style="width:' + previewInfo.percent + '%"></span></div><div class="miptv__preview-hint">OK — відкрити канал · Утримуйте OK — додати в обране</div></div></section>';
                    html += '<div class="miptv__groups">';
                    groups.forEach(function (group, groupIndex) {
                        var groupValue = group === 'Усі категорії' ? 'Antena TV' : group;
                        var groupLabel = group === 'Усі категорії' ? 'Усі категорії Antena TV' :
                            group === 'Усі' ? '← До всіх каналів' : group.replace('Antena TV / ', '');
                        html += '<button class="selector ' + (state.category === groupValue ? 'active' : '') +
                            '" data-group="' + escapeHtml(groupValue) + '" data-focus-id="group-' + groupIndex + '">' + escapeHtml(groupLabel) + '</button>';
                    });
                    html += '</div>';
                } else {
                    html += '<div class="miptv__eyebrow">MARISAVA IPTV / КАТАЛОГ</div><h2>' +
                        escapeHtml(nav.filter(function (x) { return x[0] === state.activeScreen; })[0][1]) + '</h2>';
                    html += '<div class="miptv__toolbar"><input class="miptv__search selector" data-focus-id="iptv-search" type="search" placeholder="Пошук..." value="' +
                        escapeHtml(state.search) + '"><button class="selector" data-action="refresh">Оновити</button></div>';
                    if (['guide', 'movies', 'series'].indexOf(state.activeScreen) >= 0) {
                        html += '<div class="miptv__groups">';
                        groups.forEach(function (group, groupIndex) {
                            var groupValue = group === 'Усі категорії' ? 'Antena TV' : group;
                            var groupLabel = group === 'Усі категорії' ? 'Усі категорії Antena TV' :
                                group === 'Усі' ? '← До всіх каналів' : group.replace('Antena TV / ', '');
                            html += '<button class="selector ' + (state.category === groupValue ? 'active' : '') +
                                '" data-group="' + escapeHtml(groupValue) + '" data-focus-id="group-' + groupIndex + '">' + escapeHtml(groupLabel) + '</button>';
                        });
                        html += '</div>';
                    }
                }
                if (state.loading) html += '<div class="miptv__loading">Завантаження каталогів…</div>';
                if (state.error) html += '<div class="miptv__empty">' + escapeHtml(state.error) + '</div>';
                if (!items.length && !state.loading && !state.error) html += '<div class="miptv__empty">Нічого не знайдено.</div>';
                html += '<div class="miptv__grid">';
                items.forEach(function (item, index) {
                    var absoluteIndex = state.page * pageSize + index;
                    var logo = item.logo ? '<img src="' + escapeHtml(item.logo) + '" alt="">' : '<span>▶</span>';
                    var guide = epgEnabled() ? (state.epg[item.id] || []) : [];
                    var current = guide.find(function (p) { return p.start <= Date.now() && p.stop > Date.now(); });
                    var tags = [];
                    if (item.audioLang) tags.push(item.audioLang);
                    if (item.quality) tags.push(item.quality);
                    if (item.source) tags.push(item.source);
                    var tagHtml = tags.length ? '<div class="miptv__tags">' + tags.map(function (tag) {
                        return '<span class="miptv__tag">' + escapeHtml(tag) + '</span>';
                    }).join('') + '</div>' : '';
                    html += '<div class="miptv__card selector" data-item="' + absoluteIndex + '" data-focus-id="item-' + absoluteIndex + '">' +
                        '<span class="miptv__fav" data-fav="' + absoluteIndex + '">' + (isFavorite(item) ? '★' : '☆') + '</span>' +
                        '<div class="miptv__logo">' + logo + '</div><div class="miptv__name">' +
                        escapeHtml(item.title) + '</div>' + tagHtml + '<div class="miptv__meta"><span>' +
                        escapeHtml((item.groups || [item.group || item.type || 'IPTV']).join(' / ')) + '</span>' +
                        (current ? '<span>' + escapeHtml(current.title) + '</span>' : '') +
                        '</div></div>';
                });
                html += '</div>';
                if (pageCount > 1) {
                    html += '<div class="miptv__pages"><button class="selector" data-page="-1" ' +
                        (state.page === 0 ? 'disabled' : '') + '>← Попередня</button><span>Сторінка ' +
                        (state.page + 1) + ' з ' + pageCount + '</span><button class="selector" data-page="1" ' +
                        (state.page >= pageCount - 1 ? 'disabled' : '') + '>Наступна →</button></div>';
                }
            }
            html += '</main></div>';
            stopPreview();
            root.html(html);
            var restoredMain = root.find('.miptv__main')[0];
            if (restoredMain && previousScrollTop) restoredMain.scrollTop = previousScrollTop;
            bind();
            if (Lampa.Controller && Lampa.Controller.collectionSet) {
                Lampa.Controller.collectionSet(root);
                var focusTarget = state.focusKey ? root.find('[data-focus-id="' + state.focusKey + '"]') : false;
                Lampa.Controller.collectionFocus(focusTarget && focusTarget.length ? focusTarget[0] : false, root);
            }
        }

        function moveFocus(direction) {
            if (typeof Navigator === 'undefined' || !Navigator.move) return false;
            // The IPTV view is full-screen: never send focus to Lampa's hidden menu or header.
            if (Navigator.canmove && !Navigator.canmove(direction)) return false;
            Navigator.move(direction);
            return true;
        }

        function switchScreen(screen, focusId) {
            if (!screen || state.activeScreen === screen) return;
            stopPreview();
            state.activeScreen = screen;
            state.focusKey = screen === 'channels' ? 'iptv-search' : (focusId || 'screen-' + screen);
            state.guideChannelId = '';
            state.category = 'Усі';
            state.search = '';
            state.page = 0;
            var needsChannels = (screen === 'channels' || screen === 'guide') && !state.channels.length;
            var needsMovies = screen === 'movies' && !state.movies.length;
            var needsSeries = screen === 'series' && !state.series.length;
            if (needsChannels || needsMovies || needsSeries) loadCatalogues().then(render);
            render();
        }

        function scrollFocusedElement(element) {
            if (!element || !element.getBoundingClientRect) return;
            var parent = element.parentElement;
            while (parent && parent !== root[0]) {
                if (parent.classList && (
                    parent.classList.contains('miptv__main') ||
                    parent.classList.contains('miptv__grid') ||
                    parent.classList.contains('miptv__groups') ||
                    parent.classList.contains('miptv__nav')
                )) {
                    var rect = element.getBoundingClientRect();
                    var box = parent.getBoundingClientRect();
                    if (parent.scrollHeight > parent.clientHeight + 2) {
                        if (rect.top < box.top + 8) parent.scrollTop -= box.top + 8 - rect.top;
                        else if (rect.bottom > box.bottom - 8) parent.scrollTop += rect.bottom - box.bottom + 8;
                    }
                    if (parent.scrollWidth > parent.clientWidth + 2) {
                        if (rect.left < box.left + 8) parent.scrollLeft -= box.left + 8 - rect.left;
                        else if (rect.right > box.right - 8) parent.scrollLeft += rect.right - box.right + 8;
                    }
                }
                parent = parent.parentElement;
            }
        }

        function bind() {
            root.find('[data-screen]').on('hover:focus', function () {
                var screen = $(this).attr('data-screen');
                var focusId = $(this).attr('data-focus-id') || ('screen-' + screen);
                if (screen !== state.activeScreen) switchScreen(screen, focusId);
            }).on('hover:enter', function () {
                switchScreen($(this).attr('data-screen'), $(this).attr('data-focus-id'));
            });
            root.find('.miptv__main').on('scroll', function () {
                if (state.page >= pageCount - 1) return;
                if (this.scrollTop + this.clientHeight >= this.scrollHeight - 420) {
                    state.page++;
                    render();
                }
            });
            root.find('[data-group]').on('hover:enter', function () {
                state.category = $(this).attr('data-group');
                state.focusKey = $(this).attr('data-focus-id') || '';
                state.page = 0; render();
            });
            root.find('[data-guide-back]').on('hover:enter', function () {
                state.guideChannelId = '';
                state.focusKey = 'screen-guide';
                render();
            });
            root.find('.miptv__search').on('hover:enter', function () {
                if (!Lampa.Input || !Lampa.Input.edit) return;
                Lampa.Input.edit({
                    title: 'Пошук',
                    value: state.search,
                    free: true,
                    nosave: true,
                    confirmOnly: true
                }, function (value) {
                    state.search = value || '';
                    state.focusKey = 'iptv-search';
                    state.page = 0;
                    render();
                });
            });
            root.find('.miptv__search').on('hover:focus', function () {
                state.focusKey = 'iptv-search';
            });
            root.find('.miptv__search').on('input', function () {
                state.search = this.value;
                state.page = 0;
                var pos = this.selectionStart;
                render();
                var input = root.find('.miptv__search')[0];
                if (input) { input.focus(); input.setSelectionRange(pos, pos); }
            });
            root.find('[data-action="refresh"]').on('hover:enter', function () {
                loadCatalogues(true).then(render);
            });
            root.find('[data-home-channel]').on('hover:enter', function () {
                var index = Number($(this).attr('data-home-channel'));
                var channel = state.channels[index];
                if (channel) playChannel(channel, index);
            });
            root.find('[data-home-vod]').on('hover:enter', function () {
                var type = $(this).attr('data-home-vod');
                var index = Number($(this).attr('data-home-index'));
                var item = (type === 'series' ? state.series : state.movies)[index];
                if (item) playVod(item, type);
            });
            root.find('[data-history]').on('hover:enter', function () {
                var entry = state.history[Number($(this).attr('data-history'))];
                if (!entry) return;
                if (entry.type === 'channel') {
                    var channel = state.channels.find(function (item) { return item.url === entry.url; });
                    if (channel) playChannel(channel, state.channels.indexOf(channel));
                    else if (Lampa.Player && Lampa.Player.play) Lampa.Player.play({ url: entry.url, title: entry.title });
                } else playVod(entry, entry.type || 'movies');
            });
            root.find('[data-page]').on('hover:enter', function () {
                state.page = Math.max(0, state.page + Number($(this).attr('data-page')));
                render();
            });
            root.find('[data-group]').on('hover:focus', function () {
                // Keep the focused category visible in the horizontally scrolling category strip.
                var item = this;
                var strip = item.parentNode;
                if (!strip || !strip.getBoundingClientRect) return;
                var itemRect = item.getBoundingClientRect();
                var stripRect = strip.getBoundingClientRect();
                if (itemRect.left < stripRect.left) strip.scrollLeft -= (stripRect.left - itemRect.left) + 12;
                else if (itemRect.right > stripRect.right) strip.scrollLeft += (itemRect.right - stripRect.right) + 12;
            });
            root.find('[data-screen]').on('hover:focus', function () {
                state.focusKey = $(this).attr('data-focus-id') || ('screen-' + $(this).attr('data-screen'));
            });
            root.find('.selector').on('hover:focus', function () {
                var focusId = $(this).attr('data-focus-id');
                if (focusId) state.focusKey = focusId;
                if ($(this).is('[data-item]') && state.activeScreen === 'channels') {
                    schedulePreview(Number($(this).attr('data-item')));
                }
                scrollFocusedElement(this);
            });
            root.find('[data-fav]').on('click', function (event) {
                if (event && event.stopPropagation) event.stopPropagation();
                var index = Number($(this).attr('data-fav'));
                var item = currentItems()[index];
                if (!item) return;
                toggleFavorite(item);
                render();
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
                    render();
                } else if (state.activeScreen === 'channels') {
                    var channelIndex = state.channels.indexOf(item);
                    playChannel(item, channelIndex);
                } else if (state.activeScreen === 'favorites') {
                    var favIndex = state.channels.indexOf(item);
                    if (favIndex >= 0) playChannel(item, favIndex);
                    else playVod(item, item.type || 'movies');
                } else if (state.activeScreen === 'history') {
                    if (item.type === 'channel') {
                        var historyChannel = state.channels.find(function (x) { return x.url === item.url; });
                        if (historyChannel) playChannel(historyChannel, state.channels.indexOf(historyChannel));
                        else Lampa.Player.play({ url: item.url, title: item.title });
                    } else Lampa.Player.play({ url: item.url, title: item.title });
                } else {
                    playVod(item, state.activeScreen);
                }
            });
        }

        function activateController() {
            if (!Lampa.Controller) return;
            if (document.body && document.body.classList) document.body.classList.add('marisava-iptv-fullscreen');
            Lampa.Controller.add(controllerName, {
                invisible: true,
                toggle: function () {
                    Lampa.Controller.collectionSet(root);
                    var focusTarget = state.focusKey ? root.find('[data-focus-id="' + state.focusKey + '"]') : false;
                    Lampa.Controller.collectionFocus(focusTarget && focusTarget.length ? focusTarget[0] : false, root);
                },
                left: function () { moveFocus('left'); },
                right: function () { moveFocus('right'); },
                up: function () { moveFocus('up'); },
                down: function () { moveFocus('down'); },
                back: function () {
                    if (state.activeScreen === 'guide' && state.guideChannelId) {
                        state.guideChannelId = '';
                        state.focusKey = 'screen-guide';
                        render();
                    } else Lampa.Activity.backward();
                }
            });
            Lampa.Controller.toggle(controllerName);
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
        };
        this.stop = function () {
            stopPreview();
            if (document.body && document.body.classList) document.body.classList.remove('marisava-iptv-fullscreen');
            if (state.restoreController === activateController) state.restoreController = null;
        };
        this.render = function () { return root; };
        this.destroy = function () {
            stopPreview();
            if (document.body && document.body.classList) document.body.classList.remove('marisava-iptv-fullscreen');
            if (state.restoreController === activateController) state.restoreController = null;
            if (state.stopPreview === stopPreview) state.stopPreview = null;
            state.refreshView = null;
            root.remove();
        };
        this.empty = function () {};
    }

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
                            if (epgEnabled()) loadEPG().then(function () {
                                if (state.refreshView) state.refreshView();
                            });
                            else {
                                state.epg = {};
                                if (state.refreshView) state.refreshView();
                            }
                        }
                    });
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