import sys
import unittest
import json
import queue
import tempfile
import threading
import time
from concurrent.futures import ThreadPoolExecutor
from pathlib import Path
from unittest.mock import Mock, patch

sys.path.insert(0, str(Path(__file__).parent / 'independent_reader'))
import service


class EmptyChannelResponseTests(unittest.TestCase):
    def read(self, body, count=0, private=False):
        response=Mock(status_code=200)
        response.json.return_value=body
        profile={'username':'fixture','secUid':'synthetic','videoCount':count,'privateAccount':private}
        state={'cookies':[{'name':'sessionid','domain':'tiktokv.us'}]}
        with patch.object(service,'resolve',return_value=profile), patch.object(service.reader,'mobile',return_value=response):
            return service.fetch_raw('fixture',state_override=state)

    def test_private_zero_video_null_list_is_success(self):
        result=self.read({'status_code':0,'aweme_list':None},private=True)
        self.assertEqual(result['data']['aweme_list'],[])
        self.assertFalse(result['data']['has_more'])

    def test_zero_video_omitted_list_is_success(self):
        result=self.read({'status_code':0,'status_msg':'No more videos'})
        self.assertEqual(result['data']['aweme_list'],[])

    def test_missing_list_for_nonempty_profile_is_target_specific(self):
        with self.assertRaises(service.ReadFailure) as raised:
            self.read({'status_code':0,'aweme_list':None},count=5)
        self.assertEqual(raised.exception.code,'target_unavailable')

    def test_failed_api_is_not_normalized_to_empty(self):
        with self.assertRaises(service.ReadFailure):
            self.read({'status_code':8,'aweme_list':None})

    def test_malformed_list_is_not_normalized_to_empty(self):
        with self.assertRaises(service.ReadFailure) as raised:
            self.read({'status_code':0,'aweme_list':{}})
        self.assertEqual(raised.exception.code,'incomplete_data')

    def test_warm_profile_does_not_wait_for_an_unrelated_browser_lookup(self):
        with tempfile.TemporaryDirectory() as folder:
            cache=Path(folder)/'profiles.json'
            profile={'username':'fixture','secUid':'synthetic','followers':1}
            cache.write_text(json.dumps({'fixture':{'cachedAt':time.time(),'profile':profile}}),encoding='utf-8')
            locked=threading.Event();release=threading.Event()
            def hold_browser():
                with service.LOCK:
                    locked.set();release.wait(3)
            with ThreadPoolExecutor(max_workers=2) as pool, patch.object(service,'PUBLIC_CACHE',cache):
                holder=pool.submit(hold_browser);locked.wait(1)
                try:
                    result=pool.submit(service.resolve,'fixture').result(timeout=1)
                    self.assertEqual(result,profile)
                finally:release.set();holder.result(timeout=2)

    def test_independent_mobile_reads_can_overlap(self):
        barrier=threading.Barrier(2)
        def mobile(*args,**kwargs):
            barrier.wait(timeout=2)
            response=Mock(status_code=200)
            response.json.return_value={'status_code':0,'aweme_list':[]}
            return response
        profile={'username':'fixture','secUid':'synthetic','videoCount':0}
        state={'cookies':[{'name':'sessionid','domain':'tiktokv.us'}]}
        with patch.object(service,'resolve',return_value=profile),patch.object(service.reader,'mobile',side_effect=mobile),ThreadPoolExecutor(max_workers=2) as pool:
            futures=[pool.submit(service.fetch_raw,'fixture',state_override=state) for _ in range(2)]
            self.assertTrue(all(f.result(timeout=3)['data']['aweme_list']==[] for f in futures))

    def test_mobile_transport_reuses_connection_without_response_cookies(self):
        transport=queue.LifoQueue(1);transport.put(None)
        session=Mock();session.get.return_value=Mock(status_code=200)
        with patch.object(service.reader,'_MOBILE_HTTP_POOL',transport),patch.object(service.reader.requests,'Session',return_value=session) as factory:
            for _ in range(2):service.reader.mobile_get('https://api.tiktokv.us/test',{'Cookie':'fixture-cookie'})
        factory.assert_called_once_with(use_thread_local_curl=False)
        self.assertEqual(session.get.call_count,2)
        self.assertEqual(session.cookies.clear.call_count,2)
        self.assertTrue(all(call.kwargs['discard_cookies'] for call in session.get.call_args_list))

    def test_failed_mobile_connection_is_removed_from_pool(self):
        transport=queue.LifoQueue(1);transport.put(None)
        session=Mock();session.get.side_effect=RuntimeError('offline')
        with patch.object(service.reader,'_MOBILE_HTTP_POOL',transport),patch.object(service.reader.requests,'Session',return_value=session):
            with self.assertRaises(RuntimeError):service.reader.mobile_get('https://api.tiktokv.us/test',{})
        session.close.assert_called_once()
        self.assertIsNone(transport.get_nowait())


if __name__=='__main__':unittest.main()
