"""Synthetic provider/session transitions. Never consumes paid API or real sessions."""
import json
import sys
import tempfile
import threading
import time
import unittest
from pathlib import Path
from unittest.mock import Mock, patch

import dedup_provider

sys.path.insert(0,str(Path(__file__).parent/'independent_reader'))
from session_manager import SessionManager


def setUpModule():
    global _country_patches
    _country_patches = [patch.object(dedup_provider.core_dedup, '_get_cached_account_country', return_value=''),
                        patch.object(dedup_provider.core_dedup, '_set_cached_account_country'),
                        patch.object(dedup_provider.core_dedup, '_fetch_account_country_free_borrowed', return_value=''),
                        patch.object(dedup_provider.core_dedup.euler_country_client, 'lookup', return_value=''),
                        patch.object(dedup_provider.core_dedup, '_fetch_tikhub_account_country', return_value='')]
    for item in _country_patches:
        item.start()


def tearDownModule():
    for item in reversed(_country_patches):
        item.stop()


def native_payload():
    return {'success':True,'profile':{'username':'fixture','secUid':'synthetic','videoCount':1},
        'data':{'status_code':0,'aweme_list':[{'aweme_id':'123','group_id':'456','create_time':0,
            'is_nff_or_nr':True,'status':{'review_result':{'review_status':0}},'statistics':{'play_count':5}}],'has_more':False,'max_cursor':0}}


class Response:
    def __init__(self,data,status=200):self.data=data;self.status_code=status
    def json(self):return self.data
    def raise_for_status(self):
        if self.status_code>=400:raise RuntimeError('HTTP error')


class ProviderTests(unittest.TestCase):
    def setUp(self):
        self.temp=tempfile.TemporaryDirectory();self.root=Path(self.temp.name)
        self.router=dedup_provider.ReaderRouter(self.root/'settings.json',clock=lambda:1000)
        self.legacy=Mock(return_value={'success':True,'list':[]})
        self.origin_cache={}
        self.cache_patch=patch.object(dedup_provider.core_dedup,'_load_origin_meta_cache',return_value=self.origin_cache)
        self.cache_patch.start();self.addCleanup(self.cache_patch.stop)
        self.save_patch=patch.object(dedup_provider.core_dedup,'_save_origin_meta_cache')
        self.save_patch.start();self.addCleanup(self.save_patch.stop)
    def tearDown(self):self.temp.cleanup()

    def test_native_success_never_calls_paid_fallback(self):
        self.router._bridge=Mock(return_value=Response(native_payload()))
        result=self.router.check(self.legacy,'fixture')
        self.legacy.assert_not_called()
        self.assertEqual(result['_internal_cost']['api_calls'],0)
        self.assertTrue(result['list'][0]['is_dup'])
        self.assertTrue(result['list'][0]['is_fyp_restricted'])
        self.assertEqual(result['reader_provider']['source'],'independent')

    def test_short_page_returns_immediately_without_filling_to_requested_count(self):
        payload=native_payload()
        payload['data'].update(aweme_list=[{'aweme_id':str(100+i),'group_id':str(100+i),'video':{},'statistics':{}} for i in range(17)],has_more=True,max_cursor=900)
        self.router._bridge=Mock(return_value=Response(payload))
        result=self.router.check(self.legacy,'fixture',max_videos=18)
        self.assertEqual(len(result['list']),17)
        self.assertTrue(result['hasMore'])
        self.assertEqual(result['maxCursor'],900)
        self.router._bridge.assert_called_once_with('/internal/channel',{'query':'fixture','count':18,'cursor':0})
        self.legacy.assert_not_called()

    def test_manual_next_page_keeps_cursor_without_automatic_fill(self):
        payload=native_payload()
        payload['data'].update(aweme_list=[{'aweme_id':str(100+i),'group_id':str(100+i),'video':{},'statistics':{}} for i in range(4)],has_more=True,max_cursor=800)
        self.router._bridge=Mock(return_value=Response(payload))
        result=self.router.check(self.legacy,'fixture',max_videos=18,max_cursor=900)
        self.assertEqual(len(result['list']),4)
        self.assertEqual(result['maxCursor'],800)
        self.router._bridge.assert_called_once_with('/internal/channel',{'query':'fixture','count':18,'cursor':900})

    def test_reader_resolves_missing_country_before_returning_result(self):
        payload = native_payload()
        with patch.object(dedup_provider.core_dedup.euler_country_client, 'lookup', return_value='JP') as lookup:
            result = dedup_provider.format_native(payload)
        lookup.assert_called_once_with('fixture')
        self.assertEqual(result['channel']['region'], 'JP')
        self.assertEqual(result['channel']['country_source'], 'euler')
        self.assertIn('JP', result['user_info']['country'])

    def test_reader_country_always_queries_live_even_if_cache_populated(self):
        with patch.object(dedup_provider.core_dedup.euler_country_client, 'lookup', return_value='US') as lookup:
            result = dedup_provider.format_native(native_payload())
        lookup.assert_called_once_with('fixture')
        self.assertEqual(result['channel']['region'], 'US')
        self.assertEqual(result['channel']['country_source'], 'euler')

    def test_origin_metadata_cache_does_not_cache_status_or_counters(self):
        payload = native_payload()
        payload['data'].update(max_cursor=123, has_more=1)
        payload['data']['aweme_list'][0]['video'] = {'duration':120000,'play_addr':{'data_size':50,'url_list':['https://private.example']}}
        self.router._bridge=Mock(return_value=Response(payload))
        first=self.router._origin_page('@fixture',999)
        first['aweme_list'][0]['video']['duration']=1
        second=self.router._origin_page('fixture',999)
        self.assertEqual(self.router._bridge.call_count,1)
        post=second['aweme_list'][0]
        self.assertEqual(post['video']['duration'],120000)
        self.assertNotIn('status',post)
        self.assertNotIn('statistics',post)
        self.assertNotIn('url_list',post['video']['play_addr'])
        self.router.clock=lambda:1901
        self.router._origin_page('fixture',999)
        self.assertEqual(self.router._bridge.call_count,2)

    def test_failed_origin_page_is_not_cached(self):
        self.router._bridge=Mock(return_value=Response({'success':False},503))
        self.assertEqual(self.router._origin_page('fixture',123),{})
        self.assertEqual(self.router._origin_page('fixture',123),{})
        self.assertEqual(self.router._bridge.call_count,2)

    def test_description_enrichment_and_original_lookup_overlap(self):
        descriptions_started=threading.Event();origins_started=threading.Event()
        def descriptions(*args,**kwargs):
            descriptions_started.set()
            self.assertTrue(origins_started.wait(2))
        def origins(*args,**kwargs):
            origins_started.set()
            self.assertTrue(descriptions_started.wait(2))
            return {}
        self.router._bridge=Mock(return_value=Response(native_payload()))
        with patch.object(dedup_provider,'_enrich_missing_descriptions',side_effect=descriptions),patch.object(self.router,'_find_older_origins',side_effect=origins):
            result=self.router.check(self.legacy,'fixture')
        self.assertTrue(result['success'])
        self.legacy.assert_not_called()

    def test_older_origin_lookup_preserves_same_channel_metadata(self):
        posts=[{'aweme_id':'500','group_id':'400'}]
        self.router._origin_page=Mock(return_value={'aweme_list':[{'aweme_id':'400','video':{'duration':120000}}],'max_cursor':50,'has_more':True})
        result=self.router._find_older_origins('fixture',posts,posts,100,True)
        self.assertEqual(result['400']['video']['duration'],120000)
        self.router._origin_page.assert_called_once()

    def test_verified_external_origin_skips_channel_page_search(self):
        self.origin_cache['400']={'author_uid':'99','dur_s':120,'ts':time.time(),'unavailable':False}
        posts=[{'aweme_id':'500','group_id':'400','author':{'uid':'11'}}]
        self.router._origin_page=Mock()
        result=self.router._find_older_origins('fixture',posts,posts,100,True)
        self.assertNotIn('400',result)
        self.router._origin_page.assert_not_called()

    def test_verified_own_origin_reuses_duration_without_new_network(self):
        self.origin_cache['400']={'author_uid':'11','dur_s':120,'data_size':500,'ts':time.time(),'unavailable':False}
        posts=[{'aweme_id':'500','group_id':'400','author':{'uid':'11'}}]
        self.router._origin_page=Mock()
        result=self.router._find_older_origins('fixture',posts,posts,100,True)
        self.assertEqual(result['400']['video']['duration'],120000)
        self.assertEqual(result['400']['video']['play_addr']['data_size'],500)
        self.router._origin_page.assert_not_called()

    def test_stale_or_unavailable_reference_still_searches_channel(self):
        for meta in [{'author_uid':'99','dur_s':120,'ts':time.time()-604801},
                     {'author_uid':'99','dur_s':120,'ts':time.time(),'unavailable':True}]:
            self.origin_cache['400']=meta
            posts=[{'aweme_id':'500','group_id':'400','author':{'uid':'11'}}]
            self.router._origin_page=Mock(return_value={})
            self.router._find_older_origins('fixture',posts,posts,100,True)
            self.router._origin_page.assert_called_once()

    def test_metadata_remembered_without_moderation_or_credentials(self):
        dedup_provider._remember_origin_metadata([{'aweme_id':'500','author':{'uid':'11','unique_id':'fixture'},
            'video':{'duration':120000,'play_addr':{'data_size':300}},'status':{'review_status':7},'cookie':'secret'}])
        record=self.origin_cache['500']
        self.assertEqual(record['author_uid'],'11')
        self.assertEqual(record['dur_s'],120)
        self.assertNotIn('status',record)
        self.assertNotIn('cookie',record)

    def test_failure_falls_back_once_and_is_reported(self):
        self.router._bridge=Mock(return_value=Response({'success':False,'code':'reader_unavailable'},503))
        result=self.router.check(self.legacy,'fixture',max_cursor=99)
        self.legacy.assert_called_once_with('fixture',max_cursor=99)
        self.assertTrue(result['reader_provider']['fallback'])
        self.assertEqual(self.router.fallback_count,1)

    def test_profile_timeout_rejects_fallback_with_missing_group_ids(self):
        self.router._bridge = Mock(return_value=Response({
            'success': False, 'code': 'profile_unavailable', 'error': 'Profile timed out',
        }, 400))
        self.legacy.return_value = {
            'success': True,
            'list': [{'group_id': ''}, {'group_id': '0'}, {'group_id': '1234567890123456789'}],
            'stats_summary': {'clean_count': 3},
        }
        result = self.router.check(self.legacy, '@fixture', allow_paid_groupid=True)
        self.assertFalse(result['success'])
        self.assertTrue(result['retryable'])
        self.assertEqual(result['error_code'], 'dedup_incomplete')
        self.assertIn('2/3', result['error'])
        self.assertNotIn('list', result)
        self.assertNotIn('stats_summary', result)
        self.assertFalse(self.router.events[-1]['api_ok'])

        locked_result = self.router.check(self.legacy, '@fixture', allow_paid_groupid=False)
        self.assertTrue(locked_result['success'])
        self.legacy.return_value['list'] = [{'group_id': '1234567890123456789'}]
        complete_result = self.router.check(self.legacy, '@fixture', allow_paid_groupid=True)
        self.assertTrue(complete_result['success'])

    def test_invalid_native_group_id_uses_complete_fallback(self):
        payload = native_payload()
        payload['data']['aweme_list'][0]['group_id'] = ''
        self.router._bridge = Mock(return_value=Response(payload))
        self.legacy.return_value = {'success': True, 'list': [{'group_id': '1234567890123456789'}]}
        result = self.router.check(self.legacy, '@fixture', allow_paid_groupid=True)
        self.assertTrue(result['success'])
        self.assertEqual(result['reader_provider']['reason'], 'incomplete_data')
        self.assertEqual(self.router.blocked_until, 0)

    def test_every_fallback_logs_channel_reason_detail_and_api_result(self):
        self.router._bridge=Mock(return_value=Response({'success':False,'code':'profile_unavailable',
            'error':'Không đọc được hồ sơ công khai; có thể cần xác minh trình duyệt.'},400))
        self.router.check(self.legacy,'@chan.one')
        self.router.check(self.legacy,'https://www.tiktok.com/@chan.two')
        fb=[e for e in self.router.events if e['source']=='api_fallback']
        self.assertEqual(len(fb),2)
        self.assertEqual(fb[0]['query'],'@chan.one')
        self.assertEqual(fb[1]['query'],'https://www.tiktok.com/@chan.two')
        self.assertEqual(fb[0]['reason'],'profile_unavailable')
        self.assertIn('xác minh trình duyệt',fb[0]['detail'])
        self.assertTrue(fb[0]['api_ok'])
        self.assertNotIn('detail',self.router.check(self.legacy,'@chan.three')['reader_provider'])

    def test_connection_failure_detail_and_failed_api_logged(self):
        self.router._bridge=Mock(side_effect=RuntimeError('offline'))
        self.legacy.return_value={'success':False,'error':'x'}
        self.router.check(self.legacy,'fixture')
        ev=self.router.events[-1]
        self.assertEqual(ev['reason'],'reader_unavailable')
        self.assertIn('Không kết nối được reader',ev['detail'])
        self.assertFalse(ev['api_ok'])

    def test_missing_channel_is_not_reader_failure_and_does_not_spend_paid_api(self):
        self.router._bridge=Mock(return_value=Response({'success':False,'code':'profile_not_found',
            'error':'Kênh không tồn tại hoặc không khả dụng. Đây không phải lỗi reader.'},404))
        for name in ['@missing.one', '@missing.two']:
            result=self.router.check(self.legacy,name)
            self.assertFalse(result['success'])
            self.assertEqual(result['error_code'],'profile_not_found')
            self.assertFalse(result['reader_provider']['fallback'])
        self.legacy.assert_not_called()
        self.assertEqual(self.router.fallback_count,0)
        self.assertEqual(self.router.blocked_until,0)
        self.assertEqual([e['query'] for e in self.router.events],['@missing.one','@missing.two'])
        self.assertTrue(all(e['source']=='target_unavailable' for e in self.router.events))

    def test_geo_filter_falls_back_without_opening_reader_circuit(self):
        self.router._bridge=Mock(return_value=Response({'success':False, 'code':'geo_restricted',
            'error':'TikTok copyright_geo_filter; hồ sơ vẫn đọc được.'},503))
        result=self.router.check(self.legacy,'fixture')
        self.legacy.assert_called_once()
        self.assertEqual(result['reader_provider']['reason'],'geo_restricted')
        self.assertEqual(self.router.blocked_until,0)
        self.assertIn('copyright_geo_filter',self.router.events[-1]['detail'])

    def test_skipped_checks_do_not_extend_cooldown_and_retry_after_original_deadline(self):
        now=[1000]
        self.router.clock=lambda:now[0]
        self.router._bridge=Mock(side_effect=RuntimeError('offline'))
        self.router.check(self.legacy,'fixture')
        self.assertEqual(self.router.blocked_until,1030)
        self.router.engine_status=Mock(return_value={'state':'unavailable','last_checked':1000})
        for moment in [1005,1015,1029]:
            now[0]=moment
            self.router.check(self.legacy,'next_user')
            self.assertEqual(self.router.blocked_until,1030)
            self.assertEqual(self.router.last_error_at,1000)
        self.assertEqual(self.router._bridge.call_count,1)
        self.router._bridge=Mock(return_value=Response(native_payload()))
        now[0]=1031
        result=self.router.check(self.legacy,'fixture')
        self.assertFalse(result['reader_provider']['fallback'])
        self.assertEqual(self.router.blocked_until,0)
        self.router._bridge.assert_called_once()

    def test_reader_success_logged_only_on_change(self):
        self.router._bridge=Mock(return_value=Response(native_payload()))
        self.router.check(self.legacy,'a');self.router.check(self.legacy,'b')
        self.assertEqual(len([e for e in self.router.events if e['source']=='independent']),1)

    def test_reader_and_fallback_are_always_enabled(self):
        self.router.settings_file.write_text(json.dumps({'enabled':False,'fallback_enabled':False}))
        self.assertEqual(self.router.settings(),{'enabled':True,'fallback_enabled':True})
        self.assertEqual(self.router.save_settings({'enabled':False,'fallback_enabled':False}),{'enabled':True,'fallback_enabled':True})
        self.router._bridge=Mock(side_effect=RuntimeError('offline'))
        self.assertTrue(self.router.check(self.legacy,'fixture')['reader_provider']['fallback'])
        self.legacy.assert_called_once()

    def test_healthy_refreshed_session_closes_circuit(self):
        self.router.blocked_until=1030;self.router.last_error_at=999
        self.router._bridge=Mock(side_effect=[Response({'state':'healthy','last_checked':1000}),Response(native_payload())])
        result=self.router.check(self.legacy,'fixture')
        self.assertEqual(result['reader_provider']['source'],'independent')
        self.legacy.assert_not_called()

    def test_failed_legacy_result_still_marks_fallback(self):
        self.router._bridge=Mock(side_effect=RuntimeError('offline'))
        self.legacy.return_value={'success':False,'error':'synthetic failure'}
        self.assertTrue(self.router.check(self.legacy,'fixture')['reader_provider']['fallback'])

    def test_video_link_uses_independent_reader_single_video_first(self):
        payload = native_payload()
        payload['single_video'] = True
        payload['target_video_id'] = '1234567890123456789'
        payload['data']['aweme_list'][0]['aweme_id'] = '1234567890123456789'
        payload['data']['aweme_list'][0]['group_id'] = '1234567890123456789'
        self.router._bridge=Mock(return_value=Response(payload))
        query='https://www.tiktok.com/@fixture/video/1234567890123456789'
        result=self.router.check(self.legacy,query)
        self.router._bridge.assert_called_once_with('/internal/video', {'query': query})
        self.legacy.assert_not_called()
        self.assertTrue(result['single_video_mode'])
        self.assertEqual(result['target_video_id'], '1234567890123456789')
        self.assertEqual(len(result['list']), 1)
        self.assertEqual(result['reader_provider']['mode'], 'single_video')
        self.assertFalse(result['hasMore'])

    def test_video_link_falls_back_to_legacy_when_reader_offline(self):
        self.router._bridge=Mock(side_effect=RuntimeError('offline'))
        query='https://www.tiktok.com/@fixture/video/1234567890123456789'
        result=self.router.check(self.legacy,query)
        self.legacy.assert_called_once_with(query)
        self.assertTrue(result['reader_provider']['fallback'])

    def test_reader_fetch_video_raw_strips_viewer_author_region(self):
        import service
        detail_resp = Mock(status_code=200)
        detail_resp.json.return_value = {
            'status_code': 0,
            'aweme_detail': {
                'aweme_id': '7689871439616412942',
                'group_id': '7689871439616412942',
                'author': {'uid': '111', 'unique_id': 'justinbq21', 'region': 'VN', 'account_region': 'VN'},
                'video': {'duration': 15000},
                'statistics': {'play_count': 100},
            },
        }
        state = {'cookies': [{'name': 'sessionid', 'domain': 'tiktokv.us', 'value': 'synthetic'}]}
        with patch.object(service, 'resolve', return_value={'username': 'justinbq21', 'secUid': 'MS4wLjAB_test', 'videoCount': 344}), \
             patch.object(service.reader, 'mobile', return_value=detail_resp):
            raw = service.fetch_video_raw('https://www.tiktok.com/@justinbq21/video/7689871439616412942', state_override=state)
        self.assertTrue(raw['single_video'])
        self.assertEqual(raw['target_video_id'], '7689871439616412942')
        au = raw['data']['aweme_list'][0]['author']
        self.assertNotIn('region', au)
        self.assertNotIn('account_region', au)

    def test_thumbnail_prefers_original_signed_jpeg_over_heic(self):
        payload=native_payload()
        heic='https://images.example/cover.heic?signature=heic-value'
        jpeg='https://images.example/cover.jpeg?signature=jpeg-value'
        payload['data']['aweme_list'][0]['video']={'cover':{'url_list':[heic,jpeg]}}
        self.assertEqual(dedup_provider.format_native(payload)['list'][0]['cover_url'],jpeg)

    def test_thumbnail_checks_other_cover_fields(self):
        payload=native_payload()
        jpeg='https://images.example/original.jpeg?signature=unchanged'
        payload['data']['aweme_list'][0]['video']={'cover':{'uri':'present-but-no-urls'},'origin_cover':{'url_list':[jpeg]}}
        self.assertEqual(dedup_provider.format_native(payload)['list'][0]['cover_url'],jpeg)

    def test_comparison_uses_original_cover_when_table_cover_is_available(self):
        payload = native_payload()
        table_cover = 'https://images.example/table-cover.jpeg'
        original_cover = 'https://images.example/portrait-cover.jpeg'
        payload['data']['aweme_list'][0]['video'] = {
            'cover': {'url_list': [table_cover]},
            'origin_cover': {'url_list': [original_cover]},
        }
        row = dedup_provider.format_native(payload)['list'][0]
        self.assertEqual(row['cover_url'], table_cover)
        self.assertEqual(row['comparison_cover_url'], original_cover)


class ModerationTests(unittest.TestCase):
    def row(self, **fields):
        payload = native_payload()
        payload['data']['aweme_list'][0].update(fields)
        return dedup_provider.format_native(payload)['list'][0]

    def test_real_nff_signal_keeps_legacy_explanation_without_inventing_category(self):
        row = self.row(content_model={'standard_biz': {'penalty_context': {'ec_global_verdict': 3}}})
        self.assertTrue(row['is_fyp_restricted'])
        self.assertIn('Cần cookie chính chủ', row['penalty_details'])
        self.assertNotIn('Mã 13', row['penalty_details'])
        self.assertFalse(row['is_copyright'])

    def test_exact_reason_codes_use_existing_legacy_formatter(self):
        row = self.row(reason_codes=['121'])
        self.assertIn('Nội dung không phải nguyên tác', row['penalty_details'])
        self.assertIn('Mã 121', row['penalty_details'])

    def test_reason_title_and_failed_appeal_are_preserved(self):
        row = self.row(reason_codes=['13'], appeal_status=4,
                       penalty_reason_info_list=[{'code': '13', 'title': 'Unoriginal content'}])
        self.assertIn('Mã 13', row['penalty_details'])
        self.assertIn('Kháng xịt', row['penalty_details'])

    def test_copyright_status_is_not_replaced_by_generic_nff(self):
        row_copy = self.row(is_copyright=True)
        self.assertTrue(row_copy['is_copyright'])
        self.assertIn('Vi phạm bản quyền', row_copy['penalty_details'])
        row_141 = self.row(status_code=141)
        self.assertFalse(row_141['is_copyright'])
        self.assertTrue(row_141['is_takedown'])
        self.assertTrue(row_141['is_fyp_restricted'])
        self.assertNotIn('Cần cookie chính chủ', row_141['penalty_details'])

    def test_private_and_reviewing_alone_are_not_fyp_ban(self):
        row = self.row(is_nff_or_nr=False, status={'self_see': True, 'in_reviewing': True},
                       content_model={'standard_biz': {'penalty_context': {'status': 140}}})
        self.assertFalse(row['is_fyp_restricted'])
        self.assertIn('Đang xét duyệt', row['penalty_details'])

    def test_owner_cookie_uses_native_detail_enrichment_only_when_provided(self):
        with patch.object(dedup_provider.core_dedup, 'sync_items_penalty_data_native') as enrich:
            dedup_provider.format_native(native_payload())
            enrich.assert_not_called()
            dedup_provider.format_native(native_payload(), cookie_str='synthetic-owner-cookie')
            enrich.assert_called_once()

    def test_unavailable_owner_detail_does_not_fail_a_good_read(self):
        with patch.object(dedup_provider.core_dedup, 'sync_items_penalty_data_native', side_effect=RuntimeError):
            result = dedup_provider.format_native(native_payload(), cookie_str='synthetic-owner-cookie')
        self.assertTrue(result['success'])
        self.assertIn('Cần cookie chính chủ', result['list'][0]['penalty_details'])

    def test_tool_self_cookie_syncs_crp_punishment_for_long_videos(self):
        payload = {
            'success': True,
            'profile': {'username': 'owned_ch', 'secUid': 'synthetic', 'videoCount': 1},
            'data': {
                'status_code': 0,
                'aweme_list': [{
                    'aweme_id': '999000111',
                    'group_id': '999000111',
                    'create_time': 1000,
                    'video': {'duration': 141000},
                    'status': {'review_result': {'review_status': 0}},
                    'statistics': {'play_count': 300},
                }],
                'has_more': False,
                'max_cursor': 0,
            },
        }

        def fake_crp(items, cookie_str, ua='', proxy='', region='US'):
            self.assertEqual(cookie_str, 'tool-ck')
            items[0]['is_crp_punished'] = True
            items[0]['is_dup'] = True
            items[0]['crp_appeal_status'] = 4
            items[0]['crp_penalty_details'] = 'Bị đánh gậy Không nguyên tác · Loại khỏi Quỹ BKT (Creator Rewards · Kháng xịt)'

        with patch.object(dedup_provider, '_resolve_tool_account_auth', return_value=(True, 'tool-ck', 'ua', '')), \
             patch.object(dedup_provider.core_dedup, 'sync_items_crp_punishment_data', side_effect=fake_crp) as crp_mock:
            result = dedup_provider.format_native(payload, allow_tool_self_cookies=True)
        crp_mock.assert_called_once()
        row = result['list'][0]
        self.assertTrue(row['is_crp_punished'])
        self.assertTrue(row['is_dup'])
        self.assertEqual(row['appeal_status'], 4)
        self.assertEqual(row['appeal_label'], 'Kháng xịt')
        self.assertEqual(result['stats_summary']['duplicate_count'], 1)
        self.assertEqual(result['stats_summary']['clean_count'], 0)
        self.assertTrue(result['user_info']['is_self'])

    def test_crp_sync_error_does_not_fail_native_read(self):
        payload = native_payload()
        payload['data']['aweme_list'][0]['video'] = {'duration': 120000}
        with patch.object(dedup_provider.core_dedup, 'sync_items_crp_punishment_data', side_effect=RuntimeError('boom')):
            result = dedup_provider.format_native(payload, cookie_str='synthetic-owner-cookie')
        self.assertTrue(result['success'])
        self.assertFalse(result['list'][0]['is_crp_punished'])

    def test_status_141_non_copyright_violation_is_not_labeled_copyright(self):
        post = {
            'aweme_id': '7711003736763600142',
            'status_code': 141,
            'penalty_reason_info_list': [{'title': 'Violent and hateful organizations and individuals', 'code': ''}],
        }
        mod = dedup_provider._native_moderation(post)
        self.assertFalse(mod['is_copyright'])
        self.assertTrue(mod['is_takedown'])
        self.assertTrue(mod['is_fyp_restricted'])
        self.assertIn('Tổ chức và cá nhân bạo lực, thù ghét', mod['penalty_details'])
        self.assertNotIn('bản quyền', mod['penalty_details'].lower())

    def test_studio_status_141_distinguishes_community_violation_from_copyright(self):
        import studio_engine
        raw_items = [
            {
                'item_id': '7711003736763600142',
                'desc': '#alberteinstein #einsteinfamily',
                'post_time': 1795383180,
                'status': {'video_status': 141, 'is_private': True},
            },
            {
                'item_id': '7711003736763600999',
                'desc': 'music claim test',
                'post_time': 1795383180,
                'status': {'video_status': 141, 'is_private': True},
            },
        ]

        def fake_pen(items, *_args):
            items[0]['has_penalty'] = True
            items[0]['is_fyp_restricted'] = True
            items[0]['penalty_details'] = 'Tổ chức và cá nhân bạo lực, thù ghét (Không đủ điều kiện FYP)'
            items[1]['has_penalty'] = True
            items[1]['is_fyp_restricted'] = True
            items[1]['penalty_details'] = 'Vi phạm bản quyền âm thanh (Mã 141)'

        resp = Mock(status_code=200)
        resp.json.return_value = {'code': 0, 'status_code': 0, 'item_list': raw_items, 'has_more': False, 'cursor': 0}
        with patch.object(studio_engine.requests, 'post', return_value=resp), \
             patch.object(dedup_provider.core_dedup, 'sync_items_penalty_data', side_effect=fake_pen), \
             patch.object(dedup_provider.core_dedup, 'sync_items_crp_punishment_data'):
            res = studio_engine.get_studio_post_list('sessionid=synthetic')
        self.assertTrue(res['success'])
        by_id = {x['item_id']: x for x in res['items']}
        v1 = by_id['7711003736763600142']
        self.assertFalse(v1['is_copyright'])
        self.assertTrue(v1['is_takedown'])
        self.assertEqual(v1['visibility_label'], 'Khóa Vi phạm (Ẩn)')
        self.assertIn('Tổ chức và cá nhân bạo lực, thù ghét', v1['penalty_details'])
        v2 = by_id['7711003736763600999']
        self.assertTrue(v2['is_copyright'])
        self.assertEqual(v2['visibility_label'], 'Khóa Bản quyền (Ẩn)')


class SessionTests(unittest.TestCase):
    def setUp(self):
        self.temp=tempfile.TemporaryDirectory();self.root=Path(self.temp.name)
        self.file=self.root/'state.json'
        self.old={'device_id':'111','iid':'222','cookies':[{'name':'sessionid','domain':'tiktokv.us','value':'synthetic-old'}]}
        self.new={**self.old,'cookies':[{'name':'sessionid','domain':'tiktokv.us','value':'synthetic-new'}]}
        self.file.write_text(json.dumps(self.old))
    def tearDown(self):self.temp.cleanup()
    def manager(self,probe,candidate):
        return SessionManager(self.file,probe=probe,candidate_reader=candidate,status_file=self.root/'status.json')

    def test_new_valid_session_is_automatically_swapped(self):
        probe=Mock();manager=self.manager(probe,lambda _:self.new)
        manager.refresh()
        self.assertEqual(json.loads(self.file.read_text()),self.new)
        self.assertEqual(manager.view()['state'],'healthy')
        probe.assert_called_once_with(self.new)

    def test_unusable_candidate_preserves_good_session(self):
        manager=self.manager(Mock(side_effect=ValueError('bad candidate')),lambda _:self.new)
        manager._update(state='healthy')
        manager.refresh()
        self.assertEqual(json.loads(self.file.read_text()),self.old)
        self.assertEqual(manager.view()['state'],'healthy')
        self.assertEqual(manager.view()['mumu_state'],'candidate_unusable')

    def test_mumu_offline_does_not_invalidate_saved_session(self):
        manager=self.manager(Mock(),Mock(side_effect=RuntimeError('device offline')))
        manager._update(state='healthy');manager.refresh()
        self.assertEqual(manager.view()['state'],'healthy')
        self.assertEqual(json.loads(self.file.read_text()),self.old)

    def test_unusable_current_session_is_detected(self):
        manager=self.manager(Mock(side_effect=ValueError('no data')),lambda _:self.new)
        self.assertFalse(manager.check_current())
        self.assertEqual(manager.view()['state'],'unavailable')

    def test_target_error_is_not_mislabeled_session_expired(self):
        manager=self.manager(Mock(),lambda _:self.new)
        for code in ['target_unavailable','geo_restricted','profile_not_found']:
            manager._update(state='healthy');manager.read_failure(code)
            self.assertEqual(manager.view()['state'],'healthy')


    def test_same_channel_different_duration_series_not_marked_dup(self):
        payload={'success':True,'profile':{'username':'lawyer','secUid':'synthetic','videoCount':3},
            'data':{'status_code':0,'aweme_list':[
                {'aweme_id':'300','group_id':'200','create_time':30,'video':{'duration':261851,'play_addr':{'data_size':22694720}},'status':{'review_result':{'review_status':0}},'statistics':{'play_count':5}},
                {'aweme_id':'200','group_id':'200','create_time':20,'video':{'duration':221844,'play_addr':{'data_size':19051173}},'status':{'review_result':{'review_status':0}},'statistics':{'play_count':5}},
                {'aweme_id':'100','group_id':'100','create_time':10,'video':{'duration':180000,'play_addr':{'data_size':15000000}},'status':{'review_result':{'review_status':0}},'statistics':{'play_count':5}},
                {'aweme_id':'101','group_id':'100','create_time':11,'video':{'duration':180100,'play_addr':{'data_size':15050000}},'status':{'review_result':{'review_status':0}},'statistics':{'play_count':5}},
            ],'has_more':False,'max_cursor':0}}
        res=dedup_provider.format_native(payload)
        by_id={r['aweme_id']:r for r in res['list']}
        self.assertFalse(by_id['300']['is_dup'])
        self.assertFalse(by_id['300']['is_same_channel_dup'])
        self.assertTrue(by_id['101']['is_dup'])
        self.assertTrue(by_id['101']['is_same_channel_dup'])

    def test_extra_by_id_detects_older_same_channel_origin(self):
        payload={'success':True,'profile':{'username':'paint','secUid':'synthetic','videoCount':3},
            'data':{'status_code':0,'aweme_list':[
                {'aweme_id':'501','group_id':'400','create_time':30,'video':{'duration':153019,'play_addr':{'data_size':15397557}},'status':{'review_result':{'review_status':0}},'statistics':{'play_count':5}},
                {'aweme_id':'502','group_id':'401','create_time':29,'video':{'duration':150000,'play_addr':{'data_size':15000000}},'status':{'review_result':{'review_status':0}},'statistics':{'play_count':5}},
            ],'has_more':False,'max_cursor':0}}
        extra={
            '400':{'aweme_id':'400','group_id':'400','video':{'duration':228200,'play_addr':{'data_size':18745351}}},
            '401':{'aweme_id':'401','group_id':'401','video':{'duration':150050,'play_addr':{'data_size':15010000}}},
        }
        res=dedup_provider.format_native(payload, extra_by_id=extra)
        by_id={r['aweme_id']:r for r in res['list']}
        self.assertFalse(by_id['501']['is_dup'])
        self.assertTrue(by_id['502']['is_dup'])
        self.assertTrue(by_id['502']['is_same_channel_dup'])
        self.assertEqual(by_id['502']['origin_url'], 'https://www.tiktok.com/@paint/video/401')


if __name__=='__main__':unittest.main()
