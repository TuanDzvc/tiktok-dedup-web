"""Reader service using only our Python signer and the user's own TikTok state."""
import hashlib
import json
import re
import subprocess
import threading
import time
from urllib.parse import urlsplit

import reader

STATE_FILE=reader.ROOT/'.private/android-official-official47.json'
PUBLIC_CACHE=reader.ROOT/'.private/public-profiles.json'
LOCK=threading.RLock()
MOBILE_SLOTS=threading.BoundedSemaphore(4)


def username_from_input(value):
    value=str(value).strip()
    if value.startswith(('https://','http://')):
        url=urlsplit(value)
        if url.hostname not in {'tiktok.com','www.tiktok.com','m.tiktok.com'} or not url.path.startswith('/@'):
            raise ValueError('Dán username hoặc link kênh dạng tiktok.com/@username.')
        value=url.path.split('/')[1][1:]
    value=value.lstrip('@')
    if not re.fullmatch(r'[A-Za-z0-9._]{1,64}',value):
        raise ValueError('Username không hợp lệ.')
    return value


def video_target_from_input(value):
    text=str(value or '').strip()
    if not text:
        raise ValueError('Chưa nhập link hoặc ID video.')
    if re.search(r'https?://(?:vt|vm)\.tiktok\.com/|tiktok\.com/t/',text,re.I):
        m_url=re.search(r'https?://\S+',text)
        short_url=m_url.group(0) if m_url else text
        try:
            resp=reader.requests.get(short_url,headers={'User-Agent':'Mozilla/5.0'},allow_redirects=True,timeout=8)
            if getattr(resp,'url','') and 'tiktok.com' in str(resp.url):
                text=str(resp.url)
        except Exception as exc:
            raise ValueError('Không giải mã được link rút gọn TikTok.') from exc
    m_full=re.search(r'tiktok\.com/@([^/?#]+)/(?:video|photo)/(\d{15,22})',text,re.I)
    if m_full:
        return m_full.group(1).strip().lstrip('@'),m_full.group(2)
    m_vid=re.search(r'/(?:video|photo|v)/(\d{15,22})',text,re.I)
    if m_vid:
        return '',m_vid.group(1)
    if re.fullmatch(r'\d{15,22}',text):
        return '',text
    raise ValueError('Link hoặc ID video TikTok không hợp lệ.')


def _mobile_host_for_state(state):
    cookies=state.get('cookies',[])
    domains={c['domain'] for c in cookies if c['name']=='sessionid'}
    if 'tiktokv.us' in domains:return 'api16-normal-useast5.tiktokv.us'
    if 'tiktokv.eu' in domains:return 'api16-core-no1a.tiktokv.eu'
    if 'tiktokv.com' in domains:return 'api16-normal-c-alisg.tiktokv.com'
    raise ReadFailure('Chưa có phiên đọc phù hợp. Nạp lại phiên TikTok chính thức trên MuMu.','session_missing')


class ProfileLookupFailure(ValueError):
    def __init__(self, message, code='profile_unavailable'):
        super().__init__(message)
        self.code = code if code == 'profile_not_found' else 'profile_unavailable'


def resolve(value):
    username=username_from_input(value)
    # Warm identities do not wait behind another channel's browser/profile lookup.
    try:
        cache=json.loads(PUBLIC_CACHE.read_text('utf-8'))
        entry=cache.get(username.lower(),{})
        if entry.get('cachedAt',0)>time.time()-600 and entry.get('profile') and 'followers' in entry['profile']:
            return entry['profile']
    except (OSError,ValueError,TypeError):
        pass
    with LOCK:
        return _resolve_locked(username)


def _resolve_locked(value):
    username=username_from_input(value)
    cache=json.loads(PUBLIC_CACHE.read_text('utf-8')) if PUBLIC_CACHE.exists() else {}
    entry=cache.get(username.lower(),{})
    if entry.get('cachedAt',0)>time.time()-600 and entry.get('profile') and 'followers' in entry['profile']:
        return entry['profile']
    proc=subprocess.run(['node',str(reader.ROOT/'resolve_public.cjs'),username],
        cwd=reader.ROOT,capture_output=True,text=True,encoding='utf-8',timeout=55,
        creationflags=getattr(subprocess,'CREATE_NO_WINDOW',0))
    try: result=json.loads(proc.stdout)
    except ValueError:raise ValueError('Bộ đọc hồ sơ chưa chạy được; kiểm tra Chrome và Node.js.') from None
    if proc.returncode or not result.get('secUid'):
        raise ProfileLookupFailure(result.get('error','Không tìm được kênh.'), result.get('code'))
    cache[username.lower()]={'cachedAt':time.time(),'profile':result}
    tmp=PUBLIC_CACHE.with_suffix('.tmp')
    tmp.write_text(json.dumps(cache,ensure_ascii=False,indent=2),'utf-8')
    tmp.replace(PUBLIC_CACHE)
    return result


class ReadFailure(ValueError):
    def __init__(self,message,code='reader_unavailable'):
        super().__init__(message);self.code=code


def fetch_raw(value,count=18,cursor=0,state_override=None):
    profile=resolve(value)
    # Network reads have independent signed request state; bound concurrency without
    # making a scan wait for unrelated avatar/profile browser operations.
    with MOBILE_SLOTS:
        state=state_override if state_override is not None else json.loads(STATE_FILE.read_text('utf-8'))
        host=_mobile_host_for_state(state)
        count=max(1,min(int(count),30));cursor=max(0,int(cursor))
        response=reader.mobile(state,host,'/aweme/v1/aweme/post/',{
            'sec_user_id':profile['secUid'],'count':count,'max_cursor':cursor,'source':0,
            'sort_type':0,'user_avatar_shrink':'144_144','video_cover_shrink':'372_495','sov_client_enable':1})
        try:data=response.json()
        except ValueError:raise ReadFailure(f'TikTok không trả dữ liệu (HTTP {response.status_code}). Chưa thể kết luận trùng.') from None
        if response.status_code!=200 or data.get('status_code')!=0:
            raise ReadFailure(f"TikTok từ chối lượt đọc (HTTP {response.status_code}, mã {data.get('status_code')}).")
        if data.get('aweme_list') is None:
            if profile.get('videoCount') == 0:
                # TikTok uses null or omits the list for channels with no public posts.
                data['aweme_list'] = []
                data['has_more'] = False
                data['max_cursor'] = 0
            else:
                raise ReadFailure('TikTok không trả danh sách video cho kênh này; chưa thể kết luận kênh không có video.', 'target_unavailable')
        if not isinstance(data.get('aweme_list'),list):
            raise ReadFailure('TikTok trả danh sách video sai định dạng; chưa thể kết luận kết quả.', 'incomplete_data')
        if any(not isinstance(p,dict) or p.get('group_id') is None for p in data['aweme_list']):
            raise ReadFailure('Dữ liệu thiếu group_id; chưa thể kết luận trùng.','incomplete_data')
        if not data['aweme_list'] and not cursor and profile.get('videoCount',0):
            filters = data.get('filter_reasons') or {}
            reasons = list(filters.values()) if isinstance(filters, dict) else filters if isinstance(filters, list) else []
            if reasons and all(reason == 'copyright_geo_filter' for reason in reasons):
                raise ReadFailure(
                    f'TikTok lọc {len(reasons)} video do giới hạn bản quyền theo khu vực (copyright_geo_filter). '
                    'Hồ sơ kênh vẫn đọc được; đây không phải lỗi reader hay hết phiên.', 'geo_restricted')
            raise ReadFailure('TikTok không trả video công khai; có thể kênh riêng tư hoặc lượt đọc bị giới hạn.','target_unavailable')
        return {'profile':profile,'data':data}


def fetch_video_raw(value,state_override=None):
    username_hint,video_id=video_target_from_input(value)
    with MOBILE_SLOTS:
        state=state_override if state_override is not None else json.loads(STATE_FILE.read_text('utf-8'))
        host=_mobile_host_for_state(state)
        response=reader.mobile(state,host,'/aweme/v1/aweme/detail/',{'aweme_id':video_id})
        try:data=response.json()
        except ValueError:raise ReadFailure(f'TikTok không trả dữ liệu cho video {video_id} (HTTP {response.status_code}).') from None
        if response.status_code!=200 or data.get('status_code')!=0:
            raise ReadFailure(f"TikTok từ chối đọc video {video_id} (HTTP {response.status_code}, mã {data.get('status_code')}).")
        aw=data.get('aweme_detail')
        if not isinstance(aw,dict) or not (aw.get('aweme_id') or aw.get('id')):
            raise ReadFailure('Video không tồn tại, đang để riêng tư hoặc không khả dụng trên TikTok.','target_unavailable')
        if aw.get('group_id') is None:
            raise ReadFailure('Dữ liệu video thiếu group_id; chưa thể kết luận trùng.','incomplete_data')
        aid=str(aw.get('aweme_id') or aw.get('id') or video_id)
        gid=str(aw.get('group_id') or '')
        extra_by_id={}
        if gid and gid not in ('0','None','null') and gid!=aid:
            try:
                orig_resp=reader.mobile(state,host,'/aweme/v1/aweme/detail/',{'aweme_id':gid})
                if orig_resp.status_code==200:
                    orig_data=orig_resp.json()
                    orig_aw=orig_data.get('aweme_detail') if isinstance(orig_data,dict) else None
                    if isinstance(orig_aw,dict) and (orig_aw.get('aweme_id') or orig_aw.get('id')):
                        extra_by_id[gid]=orig_aw
            except Exception:
                pass
    author=aw.get('author') if isinstance(aw.get('author'),dict) else {}
    author_uname=str(author.get('unique_id') or username_hint or '').lstrip('@').strip()
    # Viewer params in reader.py default to VN, so single-video author.region is not account country.
    author.pop('region',None)
    author.pop('account_region',None)
    profile=None
    if author_uname:
        try:
            profile=resolve(author_uname)
        except Exception:
            profile=None
    if not isinstance(profile,dict) or not profile.get('secUid'):
        av=((author.get('avatar_larger') or author.get('avatar_medium') or author.get('avatar_thumb') or {}).get('url_list') or [''])[0]
        profile={
            'username':author_uname or str(author.get('uid') or 'tiktok'),
            'uid':str(author.get('uid') or author.get('id') or ''),
            'secUid':str(author.get('sec_uid') or ''),
            'nickname':str(author.get('nickname') or author_uname or ''),
            'avatar':av,
            'followers':int(author.get('follower_count') or 0),
            'videoCount':int(author.get('aweme_count') or 0),
        }
    return {
        'profile':profile,
        'data':{'aweme_list':[aw],'has_more':False,'max_cursor':0},
        'extra_by_id':extra_by_id,
        'single_video':True,
        'target_video_id':aid,
    }


def load(value,count=18,cursor=0):
        raw=fetch_raw(value,count,cursor)
        profile=raw['profile'];data=raw['data'];posts=data['aweme_list'];rows=[]
        for post in posts:
            aweme=str(post.get('aweme_id',''));group=post.get('group_id')
            status=post.get('status') or {}
            reasons=[label for key,label in [('is_prohibited','Cấm đăng'),('in_reviewing','Đang xét duyệt'),('self_see','Chỉ mình tôi')]
                if status.get(key)]
            if post.get('content_model',{}).get('standard_biz',{}).get('penalty_context',{}).get('display_penalty_type'):reasons.append('Án phạt')
            if post.get('is_nff_or_nr') is True:reasons.append('Không lên FYP')
            rows.append({'awemeId':aweme,'groupId':str(group) if group is not None else None,
                'isDup':bool(group) and str(group)!=aweme if group is not None else None,
                'desc':post.get('desc',''),'createdAt':post.get('create_time',0),
                'views':(post.get('statistics') or {}).get('play_count',0),'restriction':', '.join(reasons),
                'url':'https://www.tiktok.com/@'+profile['username']+'/video/'+aweme})
        return {'success':True,'profile':profile,'list':rows,'count':len(rows),
            'duplicates':sum(row['isDup'] is True for row in rows),
            'unknown':sum(row['isDup'] is None for row in rows),
            'restricted':sum(bool(row['restriction']) for row in rows),
            'hasMore':bool(data.get('has_more')),'maxCursor':str(data.get('max_cursor',0)),
            'postIdsHash':hashlib.sha256(','.join(row['awemeId'] for row in rows).encode()).hexdigest(),
            'signer':'Python source','session':'User official TikTok on MuMu','managerUsed':False}
