# Lampa IPTV Player

A standalone IPTV plugin for Lampa Smart TV. The interface is implemented in code using the project's **IPTV Smart TV — головний екран (концепт)** Canva design as the visual reference.

## Current implementation

- Adds an **IPTV Player** entry to the Lampa sidebar.
- Loads live TV, movie and series M3U catalogues from the separate data repository.
- Parses M3U metadata (channel name, logo, group and EPG ID).
- Provides TV-oriented catalogue navigation, categories and search.
- Supports favorites and playback history using Lampa Storage.
- Uses Lampa's native IPTV player API for live channels and native video player for VOD.
- Reads the compressed XMLTV EPG incrementally when the device supports the browser gzip streaming APIs.

## Data repository

The player reads the generated public files from `marisava/iptv`:

| Data | URL |
|---|---|
| Live channels | https://raw.githubusercontent.com/marisava/iptv/main/docs/channels.m3u |
| Movies | https://raw.githubusercontent.com/marisava/iptv/main/docs/movies.m3u |
| Series | https://raw.githubusercontent.com/marisava/iptv/main/docs/series.m3u |
| EPG | https://raw.githubusercontent.com/marisava/iptv/main/docs/epg.xml.gz |

The data repository is kept separate and is not modified by this player.

## Install in Lampa

Use this plugin URL in Lampa's plugin installation screen:

```
https://raw.githubusercontent.com/marisava/lampa-iptv-player/main/iptv.js
```

## Development

The plugin is a single JavaScript file and does not require a build step. GitHub Actions checks JavaScript syntax on every push and pull request.

## Rights and playback

The player does not bypass DRM, subscriptions, paywalls or provider authentication. Use only streams and catalogues you are authorized to access.
