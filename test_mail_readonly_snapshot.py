import unittest
from unittest.mock import Mock

from mail_readonly_snapshot import MailReadonlySnapshot


class ReadonlySnapshotTests(unittest.TestCase):
    def test_recovers_three_rows_without_exposing_worker_secrets_or_mutating_store(self):
        state = {'folders':{'Default':[{'row_id':str(i),'email':'fixture@example.test','active_running':True} for i in range(3)]},
                 'current_folder':'Default', 'client_workers':{'private':{'hash':'never-return'}},
                 'client_jobs':{'private':{'token':'never-return'}}}
        loader = Mock(return_value=state)
        service = MailReadonlySnapshot(loader)
        snap = service.snapshot()
        self.assertEqual(len(snap['rows']), 3)
        self.assertTrue(snap['read_only'])
        self.assertEqual(snap['workers'], [])
        self.assertFalse(snap['job']['running'])
        self.assertNotIn('client_jobs', snap)
        self.assertNotIn('client_workers', snap)
        self.assertTrue(state['folders']['Default'][0]['active_running'])
        snap['rows'][0]['email'] = 'changed'
        self.assertNotEqual(service.snapshot()['rows'][0]['email'], 'changed')
        loader.assert_called_once()

    def test_missing_store_is_not_reported_as_empty_mail_list(self):
        service = MailReadonlySnapshot(lambda:None)
        with self.assertRaises(ValueError):
            service.snapshot()

    def test_cache_expires_and_recovers_latest_saved_data(self):
        now = [100]
        loader = Mock(side_effect=[{'folders':{'Default':[]}}, {'folders':{'Default':[{'row_id':'new'}]}}])
        service = MailReadonlySnapshot(loader, lambda:now[0])
        self.assertEqual(service.snapshot()['rows'], [])
        now[0] += 21
        self.assertEqual(len(service.snapshot()['rows']), 1)


if __name__ == '__main__':
    unittest.main()
