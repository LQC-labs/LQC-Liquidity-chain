import unittest

from collect_window import collect_window, increment

ANCHOR = "0x" + "00" * 32
PLAN = dict(chain=97, first=11, last=20, anchor=ANCHOR, anchorTime=100,
            maxRequests=13, maxCu=280, maxUsd=0)


def block_hash(height):
    return ANCHOR if height == 10 else f"0x{height:064x}"


def fixture(method, params):
    if method == "eth_chainId":
        return "0x61"
    if method == "eth_getLogs":
        return []
    height = int(params[0], 16)
    return dict(number=hex(height), hash=block_hash(height), parentHash=block_hash(height - 1),
                timestamp=hex(height + 90))


class TestCollection(unittest.TestCase):
    def test_two_adapters_preserve_identity_and_identical_collection(self):
        results = [collect_window(fixture, PLAN, source_id=source, source_version="1", clock=lambda: 200)
                   for source in ("fixture-a", "fixture-b")]
        self.assertNotEqual(results[0]["sourceId"], results[1]["sourceId"])
        self.assertEqual(results[0]["journal"], results[1]["journal"])
        self.assertEqual(results[0]["journal"][-1], dict(event="complete", attempts=13))

    def test_discontinuity_halts_without_retry(self):
        calls = []

        def read(method, params):
            calls.append(method)
            result = fixture(method, params)
            if len(calls) == 3:
                result["parentHash"] = block_hash(99)
            return result

        with self.assertRaisesRegex(increment.c4.Stop, "Header discontinuity"):
            collect_window(read, PLAN, source_id="fixture", source_version="1", clock=lambda: 200)
        self.assertEqual(len(calls), 3)
