import json
import tempfile
import unittest
from pathlib import Path
from unittest.mock import Mock, patch

import requests
import core_dedup as core
from euler_country import EulerCountryClient


def response(country='VN', username='fixture', status=200, headers=None):
    r = Mock(status_code=status, headers=headers or {})
    r.json.return_value = {'code':status, 'user':{'unique_id':username, 'region':country}}
    return r


class EulerTests(unittest.TestCase):
    def test_auth_header_and_identity_no_video_needed(self):
        http = Mock()
        http.get.return_value = response('JP')
        self.assertEqual(EulerCountryClient(http).lookup('fixture', key='fixture-key'), 'JP')
        call = http.get.call_args.kwargs
        self.assertEqual(call['headers']['x-api-key'], 'fixture-key')
        self.assertFalse(call['allow_redirects'])
        self.assertNotIn('params', call)

    def test_rejects_other_user_and_unknown_not_permanent(self):
        http = Mock()
        http.get.side_effect = [response('US', 'other'), response('VN')]
        now = [1000]
        client = EulerCountryClient(http, lambda:now[0])
        self.assertEqual(client.lookup('fixture', key='key'), '')
        self.assertEqual(client.lookup('fixture', key='key'), '')
        self.assertEqual(http.get.call_count, 1)
        now[0] += 61
        self.assertEqual(client.lookup('fixture', key='key'), 'VN')

    def test_429_honours_retry_after_across_users(self):
        http = Mock()
        http.get.side_effect = [response(status=429, headers={'Retry-After':'120'}), response()]
        now = [1000]
        client = EulerCountryClient(http, lambda:now[0])
        self.assertEqual(client.lookup('fixture', key='key'), '')
        now[0] += 70
        self.assertEqual(client.lookup('another', key='key'), '')
        self.assertEqual(http.get.call_count, 1)
        now[0] += 51
        self.assertEqual(client.lookup('fixture', key='key'), 'VN')

    def test_failure_is_bounded_and_no_anonymous_fallback(self):
        http = Mock()
        client = EulerCountryClient(http)
        self.assertEqual(client.lookup('fixture', key=''), '')
        http.get.assert_not_called()
        http.get.side_effect = requests.Timeout()
        self.assertEqual(client.lookup('fixture', key='key'), '')
        self.assertEqual(client.last_status, 'unavailable')

    def test_local_limit_does_not_issue_over_quota_request(self):
        http = Mock()
        client = EulerCountryClient(http, lambda:1000)
        client.calls.extend([999] * 50)
        self.assertEqual(client.lookup('fixture', key='key'), '')
        http.get.assert_not_called()


class ResolverTests(unittest.TestCase):
    def setUp(self):
        tmp = tempfile.TemporaryDirectory()
        self.addCleanup(tmp.cleanup)
        self.path = Path(tmp.name)/'country.json'
        for p in [patch.object(core, 'ACCOUNT_COUNTRY_CACHE_FILE', self.path),
                  patch.object(core, '_ACCOUNT_COUNTRY_CACHE_LOADED', False),
                  patch.object(core, '_ACCOUNT_COUNTRY_CACHE', {'by_handle':{}, 'by_uid':{}}),
                  patch.object(core.euler_country_client, 'lookup', return_value='VN')]:
            obj = p.start()
            self.addCleanup(p.stop)
            if hasattr(obj, 'assert_called'):
                self.euler = obj

    def test_legacy_mx_and_unknown_are_replaced_without_paid_video_api(self):
        self.path.write_text(json.dumps({'by_handle':{'fixture':'MX','empty':'Không rõ'},'by_uid':{'123':'MX'}}))
        self.assertEqual(core._get_cached_account_country('fixture','123'), '')
        self.assertEqual(core.resolve_account_country('fixture','123'), ('VN','euler'))
        self.assertEqual(core.resolve_account_country('fixture','123'), ('VN','euler'))
        self.assertEqual(self.euler.call_count, 2)
        self.euler.assert_called_with('fixture')

    def test_existing_author_beats_video_location_without_euler(self):
        result = core.resolve_account_country('fixture','123',posts=[{'region':'MX','author':{'region':'JP'}}])
        self.assertEqual(result, ('JP','author_profile'))
        self.euler.assert_not_called()

    def test_country_cache_is_disabled_and_never_reused(self):
        core._set_cached_account_country('fixture','123','JP','author_profile')
        self.assertEqual(core._get_cached_account_country('fixture','123'), '')
        self.assertEqual(core.resolve_account_country('fixture','123',profile_country='MX'), ('MX','profile'))

    def test_no_cdn_or_old_synthetic_author_evidence(self):
        for item in [{'cover_url':'https://p16.tiktokcdn.com/tos-useast8/x.jpg'},
                     {'author_region':'US'}, {'region':'MX','locationCreated':'MX'}]:
            self.assertEqual(core.country_evidence([item]), ('',''))

    def test_unknown_never_stored_and_can_refresh(self):
        self.euler.return_value = ''
        self.assertEqual(core.resolve_account_country('fixture','123'), ('',''))
        self.assertEqual(core._get_cached_account_country('fixture','123'), '')
        self.euler.return_value = 'VN'
        self.assertEqual(core.resolve_account_country('fixture','123'), ('VN','euler'))

    def test_profile_avoids_euler_and_paid_video_calls(self):
        self.assertEqual(core.resolve_account_country('fixture','123',profile_country='JP'), ('JP','profile'))
        self.euler.assert_not_called()


if __name__ == '__main__':
    unittest.main()
