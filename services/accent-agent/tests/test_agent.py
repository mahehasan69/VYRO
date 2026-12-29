import unittest

from agent import scenario_from_metadata


class ScenarioMetadataTests(unittest.TestCase):
    def test_valid_scenario_and_duration(self):
        self.assertEqual(
            scenario_from_metadata('{"scenario":"interview","duration_seconds":900}'),
            ("interview", 900),
        )

    def test_unknown_scenario_falls_back(self):
        self.assertEqual(
            scenario_from_metadata('{"scenario":"made-up","duration_seconds":600}'),
            ("everyday", 600),
        )

    def test_non_string_scenario_falls_back_without_crashing(self):
        for value in ("[]", "{}", '{"scenario":[]}', '{"scenario":{}}', '{"scenario":12}'):
            with self.subTest(value=value):
                self.assertEqual(scenario_from_metadata(value), ("everyday", 600))

    def test_invalid_json_falls_back(self):
        self.assertEqual(scenario_from_metadata("{not-json"), ("everyday", 600))

    def test_invalid_duration_falls_back(self):
        for duration in (true_value(), 0, 301, "600", None):
            with self.subTest(duration=duration):
                import json
                metadata = json.dumps({"scenario": "story", "duration_seconds": duration})
                self.assertEqual(scenario_from_metadata(metadata), ("story", 600))


def true_value():
    return True


if __name__ == "__main__":
    unittest.main()
