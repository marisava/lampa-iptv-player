#!/usr/bin/env python3
"""Build a compact, TV-friendly XMLTV JSON guide from the IPTV data repository."""

from __future__ import annotations

import gzip
import io
import json
import re
import urllib.request
import xml.etree.ElementTree as ET
from datetime import datetime, timedelta, timezone
from pathlib import Path

ROOT = Path(__file__).resolve().parents[1]
OUTPUT = ROOT / "docs" / "epg.json"
CHANNELS_URL = "https://raw.githubusercontent.com/marisava/iptv/main/docs/channels.m3u"
EPG_URL = "https://raw.githubusercontent.com/marisava/iptv/main/docs/epg.xml.gz"
ATTR_RE = re.compile(r'([\w-]+)="([^"]*)"')
DATE_RE = re.compile(r"^(\d{14})(?:\s*([+-]\d{4}))?")

def download(url: str) -> bytes:
    request = urllib.request.Request(url, headers={"User-Agent": "Marisava-Lampa-IPTV/1.0"})
    with urllib.request.urlopen(request, timeout=120) as response:
        return response.read()

def channel_ids(m3u: str) -> set[str]:
    ids: set[str] = set()
    for line in m3u.splitlines():
        if line.startswith("#EXTINF:"):
            attrs = dict(ATTR_RE.findall(line.split(",", 1)[0]))
            value = attrs.get("tvg-id", "").strip()
            if value:
                ids.add(value)
    return ids

def xmltv_time(value: str) -> datetime | None:
    match = DATE_RE.match(value or "")
    if not match:
        return None
    raw, zone = match.groups()
    try:
        if zone:
            return datetime.strptime(raw + zone, "%Y%m%d%H%M%S%z").astimezone(timezone.utc)
        return datetime.strptime(raw, "%Y%m%d%H%M%S").replace(tzinfo=timezone.utc)
    except ValueError:
        return None

def parse_guide(compressed: bytes, ids: set[str], now: datetime) -> dict[str, list[dict[str, object]]]:
    lower = now - timedelta(hours=6)
    upper = now + timedelta(hours=36)
    guide: dict[str, list[dict[str, object]]] = {}
    root = None
    seen = 0

    with gzip.GzipFile(fileobj=io.BytesIO(compressed), mode="rb") as stream:
        for event, element in ET.iterparse(stream, events=("start", "end")):
            if event == "start":
                if root is None:
                    root = element
                continue
            if element.tag == "programme":
                seen += 1
                channel = element.attrib.get("channel", "")
                if channel in ids:
                    start = xmltv_time(element.attrib.get("start", ""))
                    stop = xmltv_time(element.attrib.get("stop", ""))
                    if start and stop and stop > lower and start < upper:
                        title_node = element.find("title")
                        title = "".join(title_node.itertext()).strip() if title_node is not None else ""
                        if title:
                            guide.setdefault(channel, []).append({
                                "title": title,
                                "start": int(start.timestamp() * 1000),
                                "stop": int(stop.timestamp() * 1000),
                            })
                element.clear()
                if root is not None and seen % 10000 == 0:
                    root.clear()
            elif element.tag == "channel":
                element.clear()

    for programmes in guide.values():
        programmes.sort(key=lambda item: int(item["start"]))
    return guide

def main() -> None:
    print("Downloading live channel IDs...")
    ids = channel_ids(download(CHANNELS_URL).decode("utf-8-sig", errors="replace"))
    if not ids:
        raise RuntimeError("No tvg-id values found in the channel playlist")
    print(f"Found {len(ids)} channel IDs")

    print("Downloading compressed XMLTV guide...")
    compressed = download(EPG_URL)
    now = datetime.now(timezone.utc)
    guide = parse_guide(compressed, ids, now)

    OUTPUT.parent.mkdir(parents=True, exist_ok=True)
    payload = {
        "generated_at_utc": now.isoformat(),
        "window_hours": {"past": 6, "future": 36},
        "matched_channels": len(guide),
        "programmes": sum(len(items) for items in guide.values()),
        "channels": guide,
    }
    temp = OUTPUT.with_suffix(".json.tmp")
    temp.write_text(json.dumps(payload, ensure_ascii=False, separators=(",", ":")), encoding="utf-8")
    temp.replace(OUTPUT)
    print(f"Wrote {payload['programmes']:,} programmes for {len(guide)} channels to {OUTPUT}")

if __name__ == "__main__":
    main()
