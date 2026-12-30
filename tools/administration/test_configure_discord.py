import copy
import unittest
from configure_discord import configure, CHANNEL, GUILD


class ConfigureDiscordTest(unittest.TestCase):
    def fixture(self):
        source = {
            "agents": {"entries": {"zeus": {"model": {"primary": "openai/gpt-6-luna", "fallbacks": []},
                                          "thinkingDefault": "medium", "tools": {"allow": ["worldspeaker_identity"]}},
                                  "main": {"name": "unchanged"}}},
            "channels": {"discord": {"token": "fixture-only", "guilds": {GUILD: {"channels": {
                "other": {"requireMention": True}}}}}},
            "bindings": [{"agentId": "main", "match": {"channel": "discord", "accountId": "*"}}]
        }
        card = {"id": "zeus", "name": "Zeus",
                **dict.fromkeys(["identity", "voice", "judgment", "memory", "discretion"], "Character guidance")}
        return source, card

    def test_targeted_change_and_idempotence(self):
        source, card = self.fixture()
        before = copy.deepcopy(source)
        result = configure(source, card)
        self.assertEqual(source, before)
        self.assertEqual(result["agents"], source["agents"])
        self.assertEqual(result["bindings"][1:], source["bindings"])
        self.assertEqual(result["channels"]["discord"]["token"], "fixture-only")
        self.assertEqual(result["channels"]["discord"]["guilds"][GUILD]["channels"]["other"], {"requireMention": True})
        target = result["channels"]["discord"]["guilds"][GUILD]["channels"][CHANNEL]
        self.assertFalse(target["requireMention"])
        self.assertTrue(target["enabled"])
        self.assertIn("not installed", target["systemPrompt"])
        self.assertEqual(configure(result, card), result)

    def test_conflicting_channel_is_not_overwritten(self):
        source, card = self.fixture()
        source["channels"]["discord"]["guilds"][GUILD]["channels"][CHANNEL] = {"systemPrompt": "User work"}
        with self.assertRaises(ValueError):
            configure(source, card)

    def test_conflicting_binding_is_not_overwritten(self):
        source, card = self.fixture()
        source["bindings"].insert(0, {"agentId": "other", "match": {"channel": "discord", "peer": {"id": CHANNEL}}})
        with self.assertRaises(ValueError):
            configure(source, card)

    def test_changed_model_is_not_silently_accepted(self):
        source, card = self.fixture()
        source["agents"]["entries"]["zeus"]["model"]["fallbacks"] = ["different"]
        with self.assertRaises(ValueError):
            configure(source, card)


if __name__ == "__main__":
    unittest.main()
