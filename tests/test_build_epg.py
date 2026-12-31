import gzip
import importlib.util
import io
import unittest
from datetime import datetime, timezone
from pathlib import Path

SCRIPT = Path(__file__).resolve().parents[1] / "scripts" / "build_epg.py"
SPEC = importlib.util.spec_from_file_location("build_epg", SCRIPT)
build_epg = importlib.util.module_from_spec(SPEC)
assert SPEC and SPEC.loader
SPEC.loader.exec_module(build_epg)


class EpgBuilderTests(unittest.TestCase):
    def test_channel_ids_reads_tvg_id_attributes(self):
        playlist = '''#EXTM3U
#EXTINF:-1 tvg-id="one" group-title="News;Ukraine",Channel One
https://example.test/one.m3u8
#EXTINF:-1 tvg-id="two",Channel Two
https://example.test/two.m3u8
'''
        self.assertEqual(build_epg.channel_ids(playlist), {"one", "two"})

    def test_xmltv_time_respects_timezone(self):
        plus_three = build_epg.xmltv_time("20261231120000 +0300")
        utc = build_epg.xmltv_time("20261231090000 +0000")
        self.assertEqual(plus_three, utc)
        self.assertIsNone(build_epg.xmltv_time("not-a-date"))

    def test_parse_guide_filters_ids_and_time_window(self):
        now = datetime(2026, 12, 31, 12, 0, tzinfo=timezone.utc)
        xml = b'''<?xml version="1.0" encoding="UTF-8"?>
<tv>
  <channel id="one"><display-name>One</display-name></channel>
  <programme start="20261231110000 +0000" stop="20261231130000 +0000" channel="one">
    <title>Current &amp; News</title>
  </programme>
  <programme start="20261231130000 +0000" stop="20261231140000 +0000" channel="one">
    <title><![CDATA[Next Programme]]></title>
  </programme>
  <programme start="20261231040000 +0000" stop="20261231050000 +0000" channel="one">
    <title>Too Old</title>
  </programme>
  <programme start="20261231110000 +0000" stop="20261231130000 +0000" channel="other">
    <title>Unmatched Channel</title>
  </programme>
</tv>'''
        compressed = gzip.compress(xml)
        result = build_epg.parse_guide(compressed, {"one"}, now)
        self.assertEqual(len(result["one"]), 2)
        self.assertEqual(result["one"][0]["title"], "Current & News")
        self.assertEqual(result["one"][1]["title"], "Next Programme")
        self.assertNotIn("other", result)

    def test_parse_guide_handles_empty_or_unmatched_data(self):
        now = datetime(2026, 12, 31, 12, 0, tzinfo=timezone.utc)
        xml = b'<tv><programme channel="unknown"><title>Ignored</title></programme></tv>'
        self.assertEqual(build_epg.parse_guide(gzip.compress(xml), {"one"}, now), {})


if __name__ == "__main__":
    unittest.main()
