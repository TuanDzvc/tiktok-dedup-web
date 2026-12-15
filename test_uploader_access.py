import json
import tempfile
import unittest
from pathlib import Path
from unittest.mock import patch

from starlette.requests import Request

import server
from uploader_agent_hub import UploaderAgentHub, build_installer_bat


class UploaderAccessTests(unittest.IsolatedAsyncioTestCase):
    async def test_customer_cannot_read_or_command_another_customers_agent(self):
        customer = {"username": "customer", "role": "member", "uploader_access": True,
                    "uploader_vault_id": "a" * 32}
        other = dict(customer, username="other", uploader_vault_id="b" * 32)
        owner = server._uploader_owner_key(customer)
        other_owner = server._uploader_owner_key(other)
        request = Request({"type": "http", "headers": []})
        with tempfile.TemporaryDirectory() as directory:
            hub = UploaderAgentHub(Path(directory) / "tokens.json")
            first = hub.issue_device_token(owner)
            second = hub.issue_device_token(other_owner)
            hub.touch_and_update_snapshot(owner, first["agent_id"], {"channels": [{"id": "first"}]})
            hub.touch_and_update_snapshot(other_owner, second["agent_id"], {"channels": [{"id": "second"}]})
            with (
                patch.object(server, "_UPLOADER_AGENT_HUB", hub),
                patch.object(server, "_extract_vip_user", return_value=customer),
                patch.object(server, "_load_vip_users_unlocked", return_value={"customer": customer, "other": other}),
            ):
                response = await server.api_uploader_agent_state(request, agent_id=second["agent_id"])
                state = json.loads(response.body)
                self.assertFalse(state["is_host_pc"])
                self.assertEqual(state["snapshot"]["channels"], [{"id": "first"}])
                self.assertEqual([agent["agent_id"] for agent in state["agents"]], [first["agent_id"]])
                response = await hub.dispatch_command(owner, "list", agent_id=second["agent_id"], wait_sec=0)
                self.assertTrue(response["offline"])
                self.assertEqual(server._resolve_uploader_worker(first["token"], second["agent_id"]), "")
                self.assertEqual(server._resolve_uploader_worker(first["token"], first["agent_id"]), owner)
                customer["uploader_access"] = False
                self.assertEqual(server._resolve_uploader_worker(first["token"], first["agent_id"]), "")
                self.assertEqual((await server.api_uploader_agent_state(request)).status_code, 403)

    def test_installer_guards_existing_windows_profile_before_replacing_app(self):
        script = build_installer_bat(
            "https://checktiktok.site", "tfwa_test", agent_id="pc-" + "a" * 32,
            package_sha256="b" * 64, profile_scope="c" * 32,
        )
        self.assertIn('set "TFWA_SCOPE=' + 'c' * 32 + '"', script)
        self.assertIn(r'set "TFWA_APP=%TFWA_BASE%\app"', script)
        self.assertIn(r'set "TFWA_ZIP=%TFWA_STAGE%\agent.zip"', script)
        self.assertIn(r'if exist "%TFWA_BASE%\agent_config.json" goto unverified_profile', script)
        self.assertTrue(all(character.isprintable() for line in script.split('\r\n') for character in line))
        self.assertLess(script.index('[IO.File]::ReadAllText($env:TFWA_OWNER).Trim()'), script.index('move "%TFWA_APP%"'))
        self.assertIn(r'if exist "%APPDATA%\TikFlowUploader\." goto unverified_profile', script)
