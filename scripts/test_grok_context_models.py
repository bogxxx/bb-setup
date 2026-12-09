#!/usr/bin/env python3
"""Fixture checks for grok-context-models.long_context_entries."""
from __future__ import annotations

import importlib.util
import unittest
from pathlib import Path


def load():
    path = Path(__file__).with_name("grok-context-models.py")
    spec = importlib.util.spec_from_file_location("grok_context_models", path)
    if spec is None or spec.loader is None:
        raise RuntimeError(f"cannot load {path}")
    module = importlib.util.module_from_spec(spec)
    spec.loader.exec_module(module)
    return module


def model(model_id: str, name: str, total=None, windows=None) -> dict:
    meta = {}
    if total is not None:
        meta["totalContextTokens"] = total
    if windows is not None:
        meta["contextWindows"] = windows
    return {"modelId": model_id, "name": name, "_meta": meta}


class ContextEntriesTest(unittest.TestCase):
    @classmethod
    def setUpClass(cls):
        cls.mod = load()

    def entries(self, models):
        return self.mod.long_context_entries(models)

    def test_grok_47_standard_and_500k(self):
        rows = self.entries([model("grok-4.7", "Grok 4.7", 256000, [256000, 500000])])
        self.assertEqual(rows, [
            {"providerId": "acp-grok", "model": "grok-4.7", "displayName": "Grok 4.7 (256K)"},
            {"providerId": "acp-grok", "model": "grok-4.7[context=500k]", "displayName": "Grok 4.7 (500K)"},
        ])

    def test_opus_standard_and_1m(self):
        rows = self.entries([model("claude-opus-5-5", "Claude Opus 5.5", 300000, [300000, 1000000])])
        self.assertEqual(rows, [
            {"providerId": "acp-grok", "model": "claude-opus-5-5", "displayName": "Claude Opus 5.5 (300K)"},
            {"providerId": "acp-grok", "model": "claude-opus-5-5[context=1m]", "displayName": "Claude Opus 5.5 (1M)"},
        ])

    def test_total_only_is_one_bare_row(self):
        rows = self.entries([model("composer-2.5", "Composer 2.5", 200000, [])])
        self.assertEqual(rows, [
            {"providerId": "acp-grok", "model": "composer-2.5", "displayName": "Composer 2.5 (200K)"},
        ])
        self.assertNotIn("[context=", rows[0]["model"])

    def test_no_sizes_emits_nothing(self):
        models = [
            model("none", "None"),
            model("empty", "Empty", 0, []),
            model("bad", "Bad", None, [0, -5]),
            {"modelId": "no-meta", "name": "No meta"},
        ]
        self.assertEqual(self.entries(models), [])

    def test_bare_id_uses_smaller_total(self):
        rows = self.entries([model("grok-4.7", "Grok 4.7", 256000, [500000, 256000])])
        bare = [row for row in rows if row["model"] == "grok-4.7"]
        self.assertEqual(bare, [
            {"providerId": "acp-grok", "model": "grok-4.7", "displayName": "Grok 4.7 (256K)"},
        ])
        self.assertEqual(
            [row["model"] for row in rows],
            ["grok-4.7", "grok-4.7[context=500k]"],
        )

    def test_missing_total_uses_smallest_window(self):
        rows = self.entries([model("m", "M", None, [1000000, 300000])])
        self.assertEqual(rows[0]["model"], "m")
        self.assertEqual(rows[0]["displayName"], "M (300K)")
        self.assertEqual(rows[1]["model"], "m[context=1m]")
        self.assertEqual(rows[1]["displayName"], "M (1M)")

    def test_total_only_histogram_labels(self):
        expected = {
            1000000: "1M",
            272000: "272K",
            200000: "200K",
            256000: "256K",
            1048576: "1049K",
            262000: "262K",
        }
        for tokens, label in expected.items():
            rows = self.entries([model("m", "M", tokens, [])])
            self.assertEqual(len(rows), 1, tokens)
            self.assertEqual(rows[0]["model"], "m")
            self.assertEqual(rows[0]["displayName"], f"M ({label})")
            self.assertNotIn("[context=", rows[0]["model"])
        self.assertNotEqual(
            self.entries([model("wide", "Wide", 1048576, [])])[0]["displayName"],
            "Wide (1M)",
        )

    def test_merge_replaces_rewritten_ids_and_context_rows(self):
        existing = [
            {"providerId": "acp-grok", "model": "grok-4.7", "displayName": "Grok 4.7"},
            {"providerId": "acp-grok", "model": "grok-4.7[context=1m]", "displayName": "old"},
            {"providerId": "acp-grok", "model": "manual-bare", "displayName": "keep"},
            {"providerId": "claude-code", "model": "claude-opus-5-5", "displayName": "Opus"},
        ]
        entries = self.entries([model("grok-4.7", "Grok 4.7", 256000, [256000, 500000])])
        merged = self.mod.merge_custom_models(existing, entries)
        self.assertEqual([item["model"] for item in merged], [
            "manual-bare",
            "claude-opus-5-5",
            "grok-4.7",
            "grok-4.7[context=500k]",
        ])
        self.assertEqual(merged[2]["displayName"], "Grok 4.7 (256K)")
        self.assertEqual(merged[3]["displayName"], "Grok 4.7 (500K)")


if __name__ == "__main__":
    unittest.main()
