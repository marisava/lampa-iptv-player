# Lampa IPTV Player

A standalone IPTV plugin for Lampa Smart TV, using the visual direction of the project's Canva Smart TV concept.

## Features in progress

- Live TV catalogue with groups, search and favorites
- Movies and series VOD catalogues
- Native Lampa IPTV playback integration
- XMLTV EPG support (gzip)
- TV-friendly focus navigation and responsive layout
- Playlist data loaded from the separate `marisava/iptv` repository

## Data sources

The plugin reads generated public playlists from:

- `https://raw.githubusercontent.com/marisava/iptv/main/docs/channels.m3u`
- `https://raw.githubusercontent.com/marisava/iptv/main/docs/movies.m3u`
- `https://raw.githubusercontent.com/marisava/iptv/main/docs/series.m3u`
- `https://raw.githubusercontent.com/marisava/iptv/main/docs/epg.xml.gz`

The data repository remains separate and is not modified by this project.

## Install (development)

Host `iptv.js` at a public HTTPS URL and add that URL to Lampa's plugin list.

## Project structure

- `iptv.js` — self-contained Lampa plugin (no build step required)
- `README.md` — project overview and installation notes

## Rights and playback

The plugin only displays streams present in the configured playlists. Users are responsible for using sources they are authorized to access. It does not bypass DRM, paywalls, subscriptions or provider authentication.
