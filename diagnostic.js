(function () {
    try {
        window.__marisava_iptv_probe = {
            loaded: true,
            time: new Date().toISOString(),
            lampa: !!window.Lampa,
            appready: !!window.appready,
            error: ''
        };
    } catch (e) {
        return;
    }

    function report(message) {
        try {
            window.__marisava_iptv_probe.message = message;
            if (window.Lampa && Lampa.Noty && typeof Lampa.Noty.show === 'function') {
                Lampa.Noty.show('IPTV DIAGNOSTIC: ' + message);
            }
        } catch (e) {
            window.__marisava_iptv_probe.error = String(e && e.message || e);
        }
    }

    var attempts = 0;
    function boot() {
        attempts++;
        try {
            var L = window.Lampa;
            if (!L) throw new Error('window.Lampa is missing');
            if (window.appready || (L.Listener && typeof L.Listener.follow === 'function')) {
                if (!window.appready && L.Listener && typeof L.Listener.follow === 'function') {
                    if (!window.__marisava_iptv_probe.listenerAdded) {
                        window.__marisava_iptv_probe.listenerAdded = true;
                        L.Listener.follow('app', function (event) {
                            if (event && event.type === 'ready') report('SCRIPT OK; LAMPA READY');
                        });
                    }
                } else {
                    report('SCRIPT OK; APP READY');
                }
                return;
            }
        } catch (e) {
            window.__marisava_iptv_probe.error = String(e && e.message || e);
        }
        if (attempts < 80) window.setTimeout(boot, 500);
        else report('SCRIPT EXECUTED; LAMPA API NOT READY: ' +
            (window.__marisava_iptv_probe.error || 'timeout'));
    }

    boot();
})();