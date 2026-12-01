"""Read saved Mail rows during a Render outage, with no queue or persistence writes."""
import copy
import threading
import time


class MailReadonlySnapshot:
    def __init__(self, loader, clock=time.time):
        self.loader, self.clock = loader, clock
        self.lock = threading.Lock()
        self.data = None
        self.loaded_at = 0

    def snapshot(self, folder=''):
        with self.lock:
            now = self.clock()
            if self.data is None or now - self.loaded_at >= 20:
                data = self.loader()
                if not isinstance(data, dict) or not isinstance(data.get('folders'), dict):
                    raise ValueError('Saved Mail snapshot unavailable')
                self.data = copy.deepcopy(data)
                self.loaded_at = now
            data = self.data
            folders = data['folders']
            if not folders:
                raise ValueError('Saved Mail folders unavailable')
            current = folder if folder in folders else data.get('current_folder')
            if current not in folders:
                current = next(iter(folders))
            rows = [dict(row, active_running=False) for row in folders[current] if isinstance(row, dict)]
            return {'success':True, 'read_only':True, 'connection_warning':
                'Render đang lỗi kết nối. Đang hiển thị Mail đã lưu; tạm thời chỉ xem. Hệ thống sẽ tự kết nối lại.',
                'folders':list(folders), 'current_folder':current,
                'rows':rows, 'settings':dict(data.get('settings') or {}),
                'job':{'running':False,'done':0,'total':0,'ok_count':0,'err_count':0},
                'workers':[], 'logs':[], 'execution_mode':'client_worker', 'snapshot_at':self.loaded_at}
