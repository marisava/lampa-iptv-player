# Lampa IPTV Player

A standalone Lampa Smart TV plugin with a custom dark-blue/cyan interface based on the project's Canva Smart TV concept.

## Features

- Live TV catalogue with channel logos, categories and search.
- Native Lampa IPTV playback, including channel switching through the TV player.
- Current/upcoming EPG data in the channel preview and native player panel (no separate programme-guide menu).
- Movies and series catalogues with paged navigation.
- Favorites and playback history stored locally in Lampa.
- TV remote navigation through Lampa's Controller/Navigator APIs.
- Independent data feeds: a failed VOD feed does not block live TV.
- Compact EPG JSON generated server-side for compatibility with older Smart TV browsers.

## Install

In Lampa, open **Settings → Extensions / Plugins** and add this URL:

```
https://marisava.github.io/lampa-iptv-player/iptv-player.js
```

Use Lampa app_digital 185 or newer. Restart Lampa or reload its plugin list. The **IPTV Player** entry should appear in the left menu.

## Data sources

The original data repository `marisava/iptv` remains separate and is not modified by this plugin.

- Live channels: https://raw.githubusercontent.com/marisava/iptv/main/docs/channels.m3u
- Movies: https://raw.githubusercontent.com/marisava/iptv/main/docs/movies.m3u
- Series: https://raw.githubusercontent.com/marisava/iptv/main/docs/series.m3u
- Compact EPG: https://raw.githubusercontent.com/marisava/lampa-iptv-player/main/docs/epg.json

The EPG workflow downloads the compressed XMLTV file from the data repository, matches it to channel IDs, keeps a rolling time window, and publishes a compact JSON file every 12 hours. Legacy RTMP entries are skipped because the standard Lampa HTML5 player cannot reliably play them.

## Checks

GitHub Actions validates JavaScript syntax, runs M3U/XMLTV parser tests, and tests the Python EPG builder. The EPG build workflow also runs on a schedule and can be started manually.

Passing automated checks does not replace a final playback test on the target TV model and Lampa version. See [the release test plan](docs/TESTING.md).

## Rights and playback

The plugin uses only streams present in the configured data feeds. It does not bypass DRM, subscriptions, paywalls or provider authentication. Use only streams and catalogues you are authorized to access.
