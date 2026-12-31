(function () {
    'use strict';

    if (!window.Lampa || !Lampa.Utils || typeof Lampa.Utils.putScriptAsync !== 'function') {
        if (window.console && console.error) console.error('Marisava IPTV: Lampa script loader is unavailable');
        return;
    }

    Lampa.Utils.putScriptAsync([
        'https://marisava.github.io/lampa-iptv-player/iptv-player.js'
    ], function () {});
})();
