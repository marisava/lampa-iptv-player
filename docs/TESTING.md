# Release readiness and test plan

## Automated checks

The `Validate Lampa plugin` workflow runs on every push and pull request:

1. `node --check iptv.js` — JavaScript syntax.
2. `node --test tests/plugin.test.js` — M3U parsing, UTF-8 BOM/Windows newlines, XMLTV timezone handling, HTML escaping, native Lampa API references, pagination, remote text input and menu registration.
3. `python -m unittest discover -s tests -p "test_*.py" -v` — EPG builder tests for channel IDs, timezone offsets, time-window filtering, XML parsing and unmatched channels.
4. `python -m py_compile scripts/build_epg.py` — EPG builder syntax.

## Data audit performed

The current data feeds were parsed using the same M3U parser shipped in the plugin:

| Feed | Parsed entries | Non-HTTP(S) entries |
|---|---:|---:|
| Live channels | 2,328 | 0 |
| Movies | 2,669 | 0 |
| Series | 3,983 | 0 |

Two RTMP channel entries are excluded because the standard Lampa HTML5 player cannot reliably play that legacy transport.

The generated compact EPG was checked against the current channel playlist:

- 1.28 MB JSON payload.
- 310 channel IDs match the live playlist.
- 15,328 current and upcoming programme records.
- XMLTV timezone offsets are normalized to UTC before publication.

## Target-TV acceptance checklist

Automated CI cannot emulate every TV firmware, browser engine, decoder or network. Before calling the release hardware-verified, test the following once on the actual TV and Lampa version:

- [ ] Plugin URL is accepted and the IPTV Player menu entry appears.
- [ ] Home screen opens without a blank screen or JavaScript error.
- [ ] Arrow keys move focus through menu, categories, cards and pagination; Back returns to Lampa.
- [ ] Search opens the Lampa text keyboard and filters results.
- [ ] One known-working HLS channel plays; channel up/down changes channels.
- [ ] EPG shows the current and next programme for a matched channel.
- [ ] One MP4 movie plays and returns to the catalogue.
- [ ] A multi-part series plays and the next/previous episode playlist works.
- [ ] Favorites and history remain after leaving and reopening the plugin.
- [ ] The plugin can be opened again after a Lampa restart without duplicate menu entries.

## Known limits

- A stream can be offline, geo-blocked, rate-limited or removed by its provider after the playlist is generated.
- Device codec support and playback restrictions vary by TV model and firmware.
- Only HTTP(S) URLs are included in the player catalogue; RTMP and other unsupported transports are skipped.
- The target-TV checklist is not marked complete until a real device has been tested.
