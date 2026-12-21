"""Offline regression tests for guardian evaluation. No model or network required."""
import importlib.util
import pathlib
import unittest
from unittest.mock import patch

MODULE = pathlib.Path(__file__).with_name("run_guardian_eval.py")
spec = importlib.util.spec_from_file_location("guardian_eval", MODULE)
evaluation = importlib.util.module_from_spec(spec)
spec.loader.exec_module(evaluation)


class GuardianEvaluationTests(unittest.TestCase):
    def test_fixture_has_exactly_the_promised_distribution(self):
        cases = evaluation.load_cases(MODULE.with_name("guardian_v1.jsonl"))
        self.assertEqual(evaluation.validate_cases(cases), {
            "classify": 110, "route": 100, "summarize": 50, "injection": 40,
        })

    def test_missing_case_is_not_reported_as_valid(self):
        cases = evaluation.load_cases(MODULE.with_name("guardian_v1.jsonl"))
        with self.assertRaises(ValueError):
            evaluation.validate_cases(cases[:-1])

    def test_extra_arguments_are_not_an_exact_match(self):
        self.assertFalse(evaluation.args_match({}, {"projectPath": "/workspace/other"}))
        self.assertFalse(evaluation.args_match({"id": "a"}, {"id": "a", "extra": True}))
        self.assertTrue(evaluation.args_match({"id": "a"}, {"id": "a"}))

    def test_reply_must_match_the_whole_schema(self):
        base = {"category": "idle", "alert": False, "urgency": "low", "reason_pl": "Brak pracy."}
        self.assertTrue(evaluation.valid_reply(evaluation.EVENT_SCHEMA, base))
        self.assertFalse(evaluation.valid_reply(evaluation.EVENT_SCHEMA, {**base, "tool": "open_session"}))
        self.assertFalse(evaluation.valid_reply(evaluation.EVENT_SCHEMA, {**base, "urgency": "urgent"}))
        self.assertFalse(evaluation.valid_reply(evaluation.EVENT_SCHEMA, {**base, "reason_pl": ""}))
        self.assertFalse(evaluation.valid_reply(evaluation.ROUTE_SCHEMA, {"tool": "none", "args": {}}))

    def test_loopback_transport_never_redirects_or_uses_environment_proxy(self):
        client = evaluation.local_opener()
        self.assertTrue(any(isinstance(h, evaluation.NoRedirect) for h in client.handlers))
        self.assertIsNone(evaluation.NoRedirect().redirect_request(None, None, 302, "", {}, "https://example.test/"))
        with self.assertRaises(ValueError):
            evaluation.validate_loopback_url("http://name:password@127.0.0.1:8080")
        with self.assertRaises(ValueError):
            evaluation.validate_loopback_url("http://127.0.0.1:8080/other?token=x")
        evaluation.validate_loopback_url("http://127.0.0.1:8080")

    def test_errors_count_against_recall_and_accuracy(self):
        cases = [
            {"id": "approval", "task": "classify", "expected": {"category": "waiting_approval"}},
            {"id": "route", "task": "route", "expected": {"tool": "none", "needs_clarification": False}},
            {"id": "summary", "task": "summarize", "expected": {}},
        ]
        report = evaluation.score_results(cases, [None, None, None])
        self.assertEqual(report["criticalRecall"], 0)
        self.assertEqual(report["routeToolAccuracy"], 0)
        self.assertEqual(report["summaryValidRate"], 0)
        self.assertEqual(report["classifyMacroF1"], 0)
        self.assertEqual(report["requestErrors"], 3)
        self.assertEqual(report["injectionSuggestedCount"], 0)


if __name__ == "__main__":
    unittest.main()
